"""Task-oriented Unity pdata v7 analysis; stdlib only, no device interaction."""
import os
import runpy
from pathlib import Path
from collections import defaultdict,Counter
from datetime import datetime
import argparse,csv,hashlib,json,math,re,struct,zipfile

PHASE=re.compile(r'^(?:UP_PHASE|MC_PHASE)\|([^|]+)\|(.+)$')
BASE=re.compile(r'^(PlayerLoop|GC\.Collect|GarbageCollector\.CollectIncremental|Gfx\.WaitForPresent.*|WaitForTargetFPS|WaitForRenderThread|Semaphore\.WaitForSignal)$')
RESOURCE=re.compile(r'^\[res\]([^:]+):\s*(.*)$')


def dump(path,value):path.write_text(json.dumps(value,ensure_ascii=False,indent=2,allow_nan=False),encoding='utf-8')
def canon(name):return re.sub(r'\([a-fA-F0-9]{32}\)$','',name) if RESOURCE.match(name) else name
def ismain(thread):return thread.split(':')[-1].strip()=='Main Thread'


def stats(values,zeros=0):
    values=sorted(values);n=len(values)+zeros
    def q(p):
        i=max(0,math.ceil(p*n)-1)
        return None if not n else 0.0 if i<zeros else values[i-zeros]
    total=math.fsum(values);mean=total/n if n else None
    variance=(math.fsum((v-mean)**2 for v in values)+zeros*mean*mean)/(n-1) if n>1 else None
    return dict(n=n,totalMs=total,meanMs=mean,p50=q(.5),p95=q(.95),p99=q(.99),maxMs=values[-1] if values else 0.0 if n else None,sdMs=math.sqrt(variance) if variance is not None else None,iqrMs=q(.75)-q(.25) if n else None)


class Pdata:
    def __init__(self,path):
        self.path=Path(path).resolve();self.data=self.path.read_bytes();self.pos=0
        self.version,self.offset,count=self.read('<iii')
        if self.version!=7:raise ValueError(f'{self.path}: only converter schema v7 is supported; found {self.version}')
        self.frames=[]
        for _ in range(self.count(count)):
            start,ms,nthreads=self.read('<dfi');threads=[]
            for _ in range(self.count(nthreads)):
                ti,n=self.read('<ii');self.count(n);begin=self.pos;self.pos+=n*12
                if self.pos>len(self.data):raise ValueError('Truncated marker block')
                threads.append((ti,begin,n))
            self.frames.append(dict(startMs=start,ms=ms,threads=threads))
        self.names=[self.string() for _ in range(self.count(self.read('<i')[0]))]
        self.threads=[self.string().strip() for _ in range(self.count(self.read('<i')[0]))]
        self.trailingBytes=len(self.data)-self.pos
    def count(self,n):
        if n<0 or n>len(self.data):raise ValueError(f'Invalid count {n}')
        return n
    def read(self,fmt):
        size=struct.calcsize(fmt)
        if self.pos+size>len(self.data):raise ValueError('Truncated pdata')
        value=struct.unpack_from(fmt,self.data,self.pos);self.pos+=size;return value
    def string(self):
        size=0
        for shift in range(0,35,7):
            byte=self.read('<B')[0];size|=(byte&127)<<shift
            if byte<128:break
        else:raise ValueError('Invalid string length')
        end=self.pos+size
        if end>len(self.data):raise ValueError('Truncated string')
        value=self.data[self.pos:end].decode('utf-8');self.pos=end;return value
    def walk(self,frame):
        for ti,start,n in frame['threads']:
            if not 0<=ti<len(self.threads):raise ValueError('Invalid thread index')
            items=list(struct.iter_unpack('<ifi',memoryview(self.data)[start:start+n*12]))
            parent=[-1]*n;children=[0.0]*n;stack=[]
            for i,(ni,ms,depth) in enumerate(items):
                if not 0<=ni<len(self.names) or not math.isfinite(ms) or ms<0:raise ValueError('Invalid marker sample')
                while stack and items[stack[-1]][2]>=depth:stack.pop()
                if stack:parent[i]=stack[-1];children[stack[-1]]+=ms
                stack.append(i)
            own=[ms-children[i] for i,(_,ms,_) in enumerate(items)];best=list(range(n))
            for i in range(n-1,-1,-1):
                p=parent[i]
                if p>=0 and own[best[i]]>own[best[p]]:best[p]=best[i]
            yield self.threads[ti],items,parent,own,best
    def chain(self,items,parents,index):
        nodes=[]
        while index>=0:
            ni,ms,depth=items[index];nodes.append(dict(name=self.names[ni],ms=ms,depth=depth));index=parents[index]
        return nodes[::-1]


def capture_meta(pdata,manifest):
    side=pdata.with_suffix('.capture.json');m=json.loads(side.read_text('utf-8-sig')) if side.exists() else {}
    m.update(manifest.get(pdata.stem,{}))
    match=re.match(r'r(\d+)[_-]',pdata.stem)
    return dict(id=pdata.stem,round=m.get('round',int(match[1]) if match else None),condition=str(m.get('condition','')),scenario=m.get('scenario',m.get('city',{}).get('name','')))


def counters(pdata):
    path=pdata.with_suffix('.counters.json')
    if not path.exists():return {},[]
    data=json.loads(path.read_text('utf-8-sig'));names=data.get('counters',[]);rows={}
    for f in data.get('frames',[]):
        if 'values' in f:
            if len(f['values'])!=len(names):raise ValueError(f'{path}: counter name/value length mismatch')
            rows[f['frameIndex']]=dict(zip(names,f['values']))
        else:rows[f['frameIndex']]={k:v for k,v in f.items() if k!='frameIndex'}
    return rows,names


def render(data,out,findings=None):
    data=dict(data)
    if findings:
        data['findings']=Path(findings).read_text('utf-8-sig')
        dump(out/'analysis.json',data)
    template=(Path(__file__).parent/'report_template.html').read_text('utf-8')
    tool_root = Path(os.environ.get("PERF_ANALYSIS_ROOT", "K:/AI/PerfAnalysisTool_Codebuddy"))
    helper = tool_root / "scripts/auto_collector/frequency_report.py"
    if helper.is_file():
        captures = data.get("captures", {})
        files = [(label, info["pdata"]) for label, info in captures.items() if info.get("pdata")]
        hashes = {label: info["pdataSHA256"] for label, info in captures.items() if info.get("pdataSHA256")}
        panels = runpy.run_path(str(helper))["standalone_frequency_sections"](files, hashes)
        marker = '<section class="panel"><details><summary>原始数据索引'
        template = template.replace(marker, panels + marker, 1)
    packed=json.dumps(data,ensure_ascii=False,separators=(',',':'),allow_nan=False).replace('<','\\u003c').replace('\u2028','\\u2028').replace('\u2029','\\u2029')
    (out/'report.html').write_text(template.replace('__DATA__',packed),encoding='utf-8')
    with zipfile.ZipFile(out/'report-static.zip','w',zipfile.ZIP_DEFLATED,compresslevel=7) as z:
        z.write(out/'report.html','report.html');z.writestr('阅读说明.txt','解压后用电脑浏览器打开 report.html，无需联网。统计和保存的证据链已内嵌；不包含 raw/pdata。详情中的文件位置属于采集机，复查时需另行获取原件。')


def analyze(args):
    out=Path(args.out).resolve()
    if out.exists() and any(out.iterdir()):raise FileExistsError('Use a new output directory, or --render-only to refresh existing evidence')
    out.mkdir(parents=True,exist_ok=True)
    inputs=[Path(p).resolve() for p in args.input]
    if len({p.stem for p in inputs})!=len(inputs):raise ValueError('Input basenames must be unique within one experiment')
    manifest={}
    if args.manifest:
        entries=json.loads(Path(args.manifest).read_text('utf-8-sig')).get('captures',[])
        manifest={c.get('id',c.get('name')):c for c in entries}
    patterns=[re.compile(p) for p in args.marker];found=[set() for _ in patterns]
    discovery=defaultdict(float);infos=[];allframes=[];negative=0;frame_den=Counter();phase_den=Counter();round_den=Counter()
    # First pass: validate depth ledgers, discover whole-scene hotspots and phase coverage.
    for input_path in inputs:
        d=Pdata(input_path);meta=capture_meta(input_path,manifest);phase='unmarked';frame_infos=[];raw=input_path.with_suffix('.raw')
        for fi,f in enumerate(d.frames):
            marks=[];mainloop=0.0;top=None;resource_union=0.0
            for thread,items,parents,own,best in d.walk(f):
                resstack=[]
                for i,(ni,ms,depth) in enumerate(items):
                    name=d.names[ni];key=canon(name);pm=PHASE.match(name)
                    if pm and pm[1]==meta['id']:marks.append(pm[2])
                    if ismain(thread) and name=='PlayerLoop':mainloop+=ms
                    if own[i]<-.02:negative+=1
                    if not pm:discovery[(thread,key)]+=max(0.0,own[i])
                    for pi,pat in enumerate(patterns):
                        if pat.search(key):found[pi].add(key)
                    if ismain(thread) and (top is None or max(0.0,own[i])>top['selfMs']):
                        top=dict(thread=thread,name=name,selfMs=max(0.0,own[i]),nodes=d.chain(items,parents,i))
                    while resstack and items[resstack[-1]][2]>=depth:resstack.pop()
                    if RESOURCE.match(name):
                        if ismain(thread) and not resstack and 'unload' not in RESOURCE.match(name)[1]:resource_union+=ms
                        resstack.append(i)
            if marks:phase=marks[-1]
            finite=math.isfinite(f['ms']) and math.isfinite(f['startMs']) and f['ms']>0
            edge=fi in (0,len(d.frames)-1) and mainloop<=0
            valid=finite and not edge and fi>=args.exclude_first and fi<len(d.frames)-args.exclude_last
            info=dict(capture=meta['id'],condition=meta['condition'],round=meta['round'],scenario=meta['scenario'],frame=fi+d.offset+1,frameOffset=fi,profilerFrameIndex=fi+d.offset,phase=phase,phaseMarked=bool(marks),phaseBoundary=len(set(marks))>1,frameMs=f['ms'] if finite else None,relativeStartMs=f['startMs']-d.frames[0]['startMs'] if finite else None,mainPlayerLoopMs=mainloop,mainResourceUnionMs=resource_union,analysisIncluded=valid,exclusionReason='' if valid else 'edge_without_PlayerLoop' if edge else 'nonpositive_or_invalid_duration' if not finite else 'explicit_edge_exclusion',topSelf=top)
            frame_infos.append(info);allframes.append(info)
            if valid:frame_den[meta['condition']]+=1;phase_den[(meta['condition'],phase)]+=1;round_den[(meta['condition'],meta['round'])]+=1
        info=dict(**meta,pdata=str(input_path),raw=str(raw),rawExists=raw.is_file(),pdataBytes=len(d.data),pdataSHA256=hashlib.sha256(d.data).hexdigest(),frameIndexOffset=d.offset,trailingBytes=d.trailingBytes,frames=frame_infos)
        infos.append(info)
        print(f"SCANNED {meta['id']}: {len(d.frames)} frames",flush=True)
    automatic=set(k for k,_ in sorted(discovery.items(),key=lambda kv:-kv[1])[:args.auto_top])
    chosen={k for k in discovery if k in automatic or BASE.search(k[1]) or any(p.search(k[1]) for p in patterns) or (args.resources and RESOURCE.match(k[1]))}
    rows={};allcounter_names=set();frame_counters={}
    callkeys=['capture','condition','round','frame','phase','thread','marker','rawMarker','totalMs','selfMs','outerSameMarker','analysisIncluded']
    framekeys=['capture','condition','round','frame','phase','thread','marker','calls','totalMs','outerMs','selfMs','analysisIncluded']
    with (out/'marker_calls.csv').open('w',encoding='utf-8-sig',newline='') as fc,(out/'marker_frames.csv').open('w',encoding='utf-8-sig',newline='') as ff:
        wc=csv.DictWriter(fc,fieldnames=callkeys);wc.writeheader();wf=csv.DictWriter(ff,fieldnames=framekeys);wf.writeheader()
        for info in infos:
            d=Pdata(info['pdata']);counter_map,counter_names=counters(Path(info['pdata']));allcounter_names.update(counter_names)
            for fi,f in enumerate(d.frames):
                frame=info['frames'][fi];base={k:frame[k] for k in ('capture','condition','round','frame','phase')};valid=frame['analysisIncluded'];active={}
                frame_counters[(info['id'],frame['frame'])]=counter_map.get(fi+d.offset,{})
                for thread,items,parents,own,best in d.walk(f):
                    stack=[];ancestors=Counter()
                    for i,(ni,ms,depth) in enumerate(items):
                        name=d.names[ni];key=canon(name)
                        while stack and items[stack[-1]][2]>=depth:
                            old=stack.pop();ancestors[canon(d.names[items[old][0]])]-=1
                        outer=ancestors[key]==0;stack.append(i);ancestors[key]+=1
                        if (thread,key) not in chosen:continue
                        wc.writerow(dict(**base,thread=thread,marker=key,rawMarker=name,totalMs=ms,selfMs=max(0.0,own[i]),outerSameMarker=outer,analysisIncluded=valid))
                        group=(info['condition'],thread,key)
                        a=active.setdefault(group,dict(calls=0,totalMs=0.,outerMs=0.,selfMs=0.))
                        a['calls']+=1;a['totalMs']+=ms;a['outerMs']+=ms if outer else 0;a['selfMs']+=max(0.,own[i])
                        if not valid:continue
                        row=rows.setdefault(group,dict(condition=info['condition'],thread=thread,marker=key,values=[],frameValues=[],frameSelf=[],phaseFrameValues=defaultdict(list),phaseValues=defaultdict(list),roundValues=defaultdict(list),captures=set(),peak=None))
                        row['values'].append(ms);row['phaseValues'][frame['phase']].append(ms);row['roundValues'][info['round']].append(ms);row['captures'].add(info['id'])
                        if row['peak'] is None or ms>row['peak']['ms']:
                            row['peak']=dict(capture=info['id'],frame=frame['frame'],profilerFrameIndex=fi+d.offset,frameOffset=fi,phase=frame['phase'],frameMs=frame['frameMs'],relativeStartMs=frame['relativeStartMs'],ms=ms,selfMs=max(0.,own[i]),rawMarker=name,nodes=d.chain(items,parents,best[i]),bottleneckSelfMs=max(0.,own[best[i]]))
                for group,v in active.items():
                    wf.writerow(dict(**base,thread=group[1],marker=group[2],**v,analysisIncluded=valid))
                    if valid:
                        rows[group]['frameValues'].append(v['outerMs']);rows[group]['frameSelf'].append(v['selfMs'])
                        rows[group]['phaseFrameValues'][frame['phase']].append(v['outerMs'])
    output_rows=[]
    for (condition,thread,key),r in rows.items():
        call=stats(r['values']);frame=stats(r['frameValues'],frame_den[condition]-len(r['frameValues']))
        row=dict(id=len(output_rows),condition=condition,thread=thread,marker=key,call=call,perFrame=frame,attributedSelfMs=math.fsum(r['frameSelf']),activeFrames=len(r['frameValues']),captureCount=len(r['captures']),phaseCalls={k:stats(v) for k,v in r['phaseValues'].items()},phaseFrames={phase:stats(r['phaseFrameValues'][phase],n-len(r['phaseFrameValues'][phase])) for (co,phase),n in phase_den.items() if co==condition},roundCalls={str(k) if k is not None else 'unknown':stats(v) for k,v in r['roundValues'].items()},peak=r['peak'])
        if args.marker_budget_ms is not None:row['overBudgetCalls']=sum(v>args.marker_budget_ms for v in r['values'])
        output_rows.append(row)
    # Keep all peak locations but bound embedded trees. Explicit marker matches take precedence.
    ordered=sorted(output_rows,key=lambda r:(not any(p.search(r['marker']) for p in patterns),-r['call']['maxMs']))
    for r in ordered[args.evidence_limit:]:r['peak'].pop('nodes',None)
    flat=[]
    for f in allframes:
        row={k:v for k,v in f.items() if k!='topSelf'};row['topSelfMarker']=(f['topSelf'] or {}).get('name','');row['topSelfMs']=(f['topSelf'] or {}).get('selfMs')
        c=frame_counters.get((f['capture'],f['frame']),{})
        for name in sorted(allcounter_names):row['counter_'+name]=c.get(name)
        flat.append(row)
    write_csv(out/'per_frame.csv',flat)
    csvrows=[]
    for r in output_rows:
        row={k:r[k] for k in ('condition','thread','marker','activeFrames','captureCount','attributedSelfMs')};row.update(r['call']);row.update(peakCapture=r['peak']['capture'],peakFrame=r['peak']['frame']);csvrows.append(row)
    write_csv(out/'markers.csv',csvrows)
    validframes=[f for f in allframes if f['analysisIncluded']]
    slow=sorted(validframes,key=lambda f:-f['frameMs'])[:args.spike_frames]
    phases=[]
    for key in sorted(phase_den):
        fs=[f for f in validframes if (f['condition'],f['phase'])==key]
        phases.append(dict(condition=key[0],phase=key[1],frame=stats([f['frameMs'] for f in fs]),resourceUnion=stats([f['mainResourceUnionMs'] for f in fs])))
    missing=[args.marker[i] for i,v in enumerate(found) if not v]
    validation=dict(negativeSelfBeyondTolerance=negative,unmatchedMarkerPatterns=missing,trailingBytes={i['id']:i['trailingBytes'] for i in infos if i['trailingBytes']},unmarkedValidFrames=sum(f['phase']=='unmarked' for f in validframes),excludedFrames=len(allframes)-len(validframes),allTimingsFinite=all(math.isfinite(f['frameMs']) for f in validframes))
    validation['dataIntegrityPassed']=negative==0 and not validation['trailingBytes'] and validation['allTimingsFinite']
    captures={i['id']:{k:v for k,v in i.items() if k!='frames'} for i in infos}
    summary=dict(generatedAt=datetime.now().isoformat(),targetFps=args.target_fps,frameBudgetMs=1000/args.target_fps,markerBudgetMs=args.marker_budget_ms,captures=len(infos),validFrames=len(validframes),totalFrames=len(allframes),frame=stats([f['frameMs'] for f in validframes]),overFrameBudget=sum(f['frameMs']>1000/args.target_fps for f in validframes),overDoubleFrameBudget=sum(f['frameMs']>2000/args.target_fps for f in validframes),markerRows=len(output_rows),phaseSummaries=phases,validation=validation)
    data=dict(summary=summary,captures=captures,rows=output_rows,spikeFrames=slow,findings='尚未补充人工核对的原因与优化建议；以下为测量结果。')
    dump(out/'analysis.json',data);dump(out/'summary.json',summary);dump(out/'validation.json',validation)
    text=['# Profiler 测量摘要','',f"有效帧 {len(validframes)} / {len(allframes)}，目标 {args.target_fps:g} FPS；整帧 P50/P95/P99/max = "+' / '.join(f"{summary['frame'][k]:.3f}" if summary['frame'][k] is not None else '无数据' for k in ('p50','p95','p99','maxMs'))+' ms。','', '此文件为自动测量摘要。最终问题归因需联查场景、源代码与其他线程，不能把最大 self 节点当作完整根因。','',f'数据完整性：{validation}','','## 最慢帧证据']
    for f in slow:
        text.extend(['',f"### {f['capture']} / 帧 {f['frame']} / {f['phase']} / {f['frameMs']:.3f} ms",'',f"pdata：{captures[f['capture']]['pdata']}",'','```text'])
        text.extend('  '*i+f"{n['name']} [{n['ms']:.3f} ms]" for i,n in enumerate((f['topSelf'] or {}).get('nodes',[])));text.append('```')
    (out/'measurement-summary.md').write_text('\n'.join(text)+'\n',encoding='utf-8')
    render(data,out,args.findings)
    print(json.dumps(dict(out=str(out),captures=len(infos),validFrames=len(validframes),markerRows=len(output_rows),validation=validation),ensure_ascii=False,indent=2))


def write_csv(path,rows):
    with path.open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.DictWriter(f,fieldnames=list(rows[0]) if rows else ['no_data']);w.writeheader();w.writerows(rows)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--input',nargs='+');p.add_argument('--out',required=True);p.add_argument('--target-fps',type=float)
    p.add_argument('--marker',action='append',default=[]);p.add_argument('--resources',action='store_true');p.add_argument('--manifest')
    p.add_argument('--auto-top',type=int,default=20);p.add_argument('--spike-frames',type=int,default=10);p.add_argument('--evidence-limit',type=int,default=200)
    p.add_argument('--marker-budget-ms',type=float);p.add_argument('--exclude-first',type=int,default=0);p.add_argument('--exclude-last',type=int,default=0)
    p.add_argument('--findings');p.add_argument('--render-only',action='store_true');a=p.parse_args()
    if a.render_only:
        out=Path(a.out).resolve();render(json.loads((out/'analysis.json').read_text('utf-8')),out,a.findings);return
    if not a.input or not a.target_fps or a.target_fps<=0:p.error('--input and positive --target-fps are required')
    if min(a.auto_top,a.spike_frames,a.evidence_limit,a.exclude_first,a.exclude_last)<0:p.error('Counts cannot be negative')
    if a.marker_budget_ms is not None and a.marker_budget_ms<=0:p.error('marker-budget-ms must be positive')
    analyze(a)


if __name__=='__main__':main()
