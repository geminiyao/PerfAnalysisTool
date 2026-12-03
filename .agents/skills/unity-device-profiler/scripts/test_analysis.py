"""Offline regression for pdata accounting, frame evidence, and Poco framing."""
import contextlib,io,json,socket,struct,tempfile,threading,unittest
from pathlib import Path
from types import SimpleNamespace
import analyze_pdata as a
import poco_rpc


def fixture(path):
    names=['PlayerLoop','Target','Leaf','UP_PHASE|sample|steady']
    rows=[[(0,10,1),(1,8,2),(1,3,3),(2,1,4),(3,0,2)],[(0,10,1)],[(0,10,1)],[(0,10,1)]]
    data=bytearray(struct.pack('<iii',7,42,len(rows)))
    for i,markers in enumerate(rows):
        data.extend(struct.pack('<dfiii',i*10,10,1,0,len(markers)))
        for m in markers:data.extend(struct.pack('<ifi',*m))
    for strings in [names,['1:Main Thread']]:
        data.extend(struct.pack('<i',len(strings)))
        for text in strings:
            b=text.encode();assert len(b)<128;data.extend(bytes([len(b)]));data.extend(b)
    path.write_bytes(data)
    path.with_suffix('.counters.json').write_text(json.dumps({'counters':['gcAllocatedInFrame'],'frames':[{'frameIndex':42,'values':[None]},{'frameIndex':43,'values':[2048]}]}))


class DataTests(unittest.TestCase):
    def test_tree_and_truncation(self):
        with tempfile.TemporaryDirectory(prefix='unity_skill_test_') as tmp:
            p=Path(tmp)/'sample.pdata';fixture(p);d=a.Pdata(p)
            _,items,parents,own,best=next(d.walk(d.frames[0]))
            self.assertEqual(parents,[-1,0,1,2,0]);self.assertEqual(own,[2,5,2,1,0])
            self.assertEqual(best[0],1);self.assertEqual(d.offset,42)
            self.assertEqual([n['name'] for n in d.chain(items,parents,3)],['PlayerLoop','Target','Target','Leaf'])
            p.write_bytes(p.read_bytes()[:-2])
            with self.assertRaises(ValueError):a.Pdata(p)

    def test_statistics(self):
        s=a.stats([8,3]);self.assertEqual((s['p50'],s['p95'],s['p99']),(3,8,8))
        s=a.stats([8],3);self.assertEqual((s['n'],s['p50'],s['meanMs'],s['sdMs']),(4,0,2,4))
        self.assertIsNone(a.stats([])['p50']);self.assertIsNone(a.stats([1])['sdMs'])

    def test_end_to_end_nested_outer_zero_frames_and_proof(self):
        with tempfile.TemporaryDirectory(prefix='unity_skill_test_') as tmp:
            p=Path(tmp)/'sample.pdata';fixture(p);out=Path(tmp)/'out'
            args=SimpleNamespace(out=str(out),input=[str(p)],manifest=None,marker=['^Target$','NOT_PRESENT'],auto_top=0,resources=False,exclude_first=0,exclude_last=0,marker_budget_ms=5,evidence_limit=3,spike_frames=1,target_fps=60,findings=None)
            with contextlib.redirect_stdout(io.StringIO()):a.analyze(args)
            d=json.loads((out/'analysis.json').read_text('utf-8'));r=next(r for r in d['rows'] if r['marker']=='Target')
            self.assertEqual(r['call']['totalMs'],11);self.assertEqual(r['perFrame']['totalMs'],8)
            self.assertEqual(r['perFrame']['n'],4);self.assertEqual(r['perFrame']['p50'],0)
            self.assertEqual(r['attributedSelfMs'],7);self.assertEqual(r['overBudgetCalls'],1)
            self.assertEqual((r['peak']['frame'],r['peak']['profilerFrameIndex'],r['peak']['frameOffset']),(43,42,0))
            self.assertFalse(d['captures']['sample']['rawExists']);self.assertEqual(d['summary']['validation']['unmatchedMarkerPatterns'],['NOT_PRESENT'])
            c,_=a.counters(p);self.assertIsNone(c[42]['gcAllocatedInFrame']);self.assertEqual(c[43]['gcAllocatedInFrame'],2048)
            self.assertEqual(r['phaseCalls']['steady']['n'],2);self.assertEqual(r['phaseFrames']['steady']['n'],4)
            self.assertEqual(r['phaseFrames']['steady']['totalMs'],8);self.assertTrue((out/'report-static.zip').exists())
            notes=Path(tmp)/'findings.txt';notes.write_text('Evidence </script> preserved',encoding='utf-8');a.render(d,out,notes)
            saved=json.loads((out/'analysis.json').read_text('utf-8'));self.assertEqual(saved['findings'],'Evidence </script> preserved')
            a.render(saved,out);self.assertIn('Evidence \\u003c/script> preserved',(out/'report.html').read_text('utf-8'))


class RpcTests(unittest.TestCase):
    def run_mock(self,response,truncated=False):
        server=socket.socket();server.bind(('127.0.0.1',0));server.listen(1);port=server.getsockname()[1];requests=[]
        def worker():
            try:
                conn,_=server.accept()
                with conn:
                    def read(n):
                        b=b''
                        while len(b)<n:b+=conn.recv(n-len(b))
                        return b
                    n=struct.unpack('<I',read(4))[0];requests.append(json.loads(read(n)))
                    b=json.dumps(response).encode();frame=struct.pack('<I',len(b))+b
                    for i in range(0,len(frame)-(2 if truncated else 0),3):conn.sendall(frame[i:min(i+3,len(frame)-(2 if truncated else 0))])
            finally:server.close()
        t=threading.Thread(target=worker,daemon=True);t.start()
        try:return poco_rpc.execute('return 42',port,3),requests
        finally:t.join(3)

    def test_fragmented_response(self):
        value,requests=self.run_mock({'id':1,'result':['42']})
        self.assertEqual(value,'42');self.assertEqual(len(requests),1);self.assertEqual(requests[0]['method'],'ExecuteLua')

    def test_errors_not_retried(self):
        with self.assertRaisesRegex(RuntimeError,'failed'):self.run_mock({'id':1,'error':'failed'})
        with self.assertRaises(ConnectionError):self.run_mock({'id':1,'result':['42']},True)
        with self.assertRaises(ValueError):self.run_mock({'id':2,'result':['42']})


if __name__=='__main__':unittest.main(verbosity=2)
