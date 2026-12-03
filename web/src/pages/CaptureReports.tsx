import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Checkbox, Empty, Input, Select, Spin } from 'antd';
import { EditOutlined, ReloadOutlined, RightOutlined, SwapOutlined } from '@ant-design/icons';
import { Link, useSearchParams } from 'react-router-dom';
import type { CapturePaths, CaptureReport } from '../../shared/capture-report';
import CaptureDiffFlame from '../components/CaptureDiffFlame';
import { FrameComparisonHighlights, MetricDifferences, StackDifferences, type Difference } from '../components/CaptureDifferences';
import { mergeCaptureStacks } from '../components/capture-diff-tree';
import './CaptureReports.css';

const api = '/cpu/api/capture-reports';
const url = (r: CaptureReport, file: string) => api+'/'+r.id+'/'+file;
const num = (v: number | null | undefined, digits=2) => v == null ? '—' : v.toLocaleString('zh-CN',{maximumFractionDigits:digits});
const diffUrl = (a: string,b: string) => '/capture-reports/diff?base='+a+'&current='+b;
function routeLabel(r:CaptureReport){
  const route=r.route;
  if(!route)return '';
  const point=(v:unknown)=>Array.isArray(v)?'('+v.join(', ')+')':'';
  const origin=point(route.origin)||point(route.center), destination=point(route.destination);
  return [origin+(destination?' ⇄ '+destination:''),typeof route.height==='number'?'高度 '+route.height:'',
    route.panCycles?route.panCycles+' 个往返':'',route.zoomCycles?route.zoomCycles+' 次缩放':''].filter(Boolean).join(' · ');
}
const labels: [string,string,string,Difference['preference']][] = [
  ['fps','平均帧率','FPS','higher'], ['mean','平均帧耗时','ms','lower'], ['p95','P95','ms','lower'], ['p99','P99','ms','lower'],
  ['over','超预算率','%','lower'], ['jank','Jank 率','%','lower'], ['bigJank','Big Jank 率','%','lower'], ['peak','最慢帧','ms','lower'],
  ['drawCalls','Draw Calls','次/帧','context'], ['triangles','三角形','个/帧','context'], ['gc','GC 分配','B/帧','lower'],
  ['frames','有效帧','帧','context'], ['seconds','采集时长','秒','context'],
];

async function json<T>(address: string, signal: AbortSignal): Promise<T> {
  const res=await fetch(address,{signal});
  if(!res.ok) throw Error('读取采集报告失败（HTTP '+res.status+'）');
  return res.json();
}

function useLibrary() {
  const [items,setItems]=useState<CaptureReport[]>();
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const abort=new AbortController();
    setError('');
    json<{items:CaptureReport[]}>(api,abort.signal).then(r=>setItems(r.items)).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
    return ()=>abort.abort();
  },[revision]);
  function renamed(id: string, title: string) {
    setItems(previous => previous?.map(r => r.id === id ? {...r, title} : r));
    setRevision(v => v+1);
  }
  return {items,error,reload:()=>setRevision(v=>v+1),renamed};
}

const summaryMetricColumns = [
  [['fps', '平均帧率', 'FPS'], ['mean', '平均帧耗时', 'ms']],
  [['p95', 'P95 帧耗时', 'ms'], ['peak', '最慢帧', 'ms']],
  [['jank', 'Jank 率', '%'], ['frames', '有效帧数', '帧']],
  [['bigJank', 'Big Jank 率', '%'], ['seconds', '采集时长', 's']],
];

function CaptureRecord({report, role, disabled, toggle, onRenamed}: {
  report: CaptureReport; role?: string; disabled: boolean; toggle: () => void; onRenamed: (id: string, title: string) => void;
}) {
  const href = url(report, 'report.html');
  const [draft,setDraft] = useState<string | null>(null);
  const [saving,setSaving] = useState(false);
  const [saveError,setSaveError] = useState('');
  async function save() {
    const title = draft?.trim();
    if (!title || saving) return;
    if (title === report.title) { setDraft(null); return; }
    setSaving(true);
    setSaveError('');
    try {
      const response = await fetch(api+'/'+report.id, {
        method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({title})
      });
      if (!response.ok) throw Error((await response.json().catch(()=>null))?.error || '保存失败，请重试');
      const result = await response.json();
      onRenamed(report.id, result.title);
      setDraft(null);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '保存失败，请重试');
    } finally { setSaving(false); }
  }
  return <li className={'capture-record' + (role ? ' checked' : '')}>
    <header>
      <div className="capture-record-title">
        {draft === null ? <div className="capture-title-line"><h2><a href={href}>{report.title}</a></h2>
          <Button type="text" size="small" icon={<EditOutlined/>} onClick={()=>{setDraft(report.title);setSaveError('');}}>重命名</Button>
        </div> : <form className="capture-title-editor" onSubmit={e=>{e.preventDefault();void save();}}>
          <Input autoFocus aria-label="报告名称" maxLength={120} value={draft} disabled={saving}
            onFocus={e=>e.target.select()} onChange={e=>setDraft(e.target.value)}
            onKeyDown={e=>{if(e.nativeEvent.isComposing || e.nativeEvent.keyCode===229) return;
              if(e.key==='Escape'){e.preventDefault();setDraft(null);}
            }}/>
          <Button size="small" autoInsertSpace={false} type="primary" htmlType="submit" loading={saving} disabled={!draft.trim()}>保存</Button>
          <Button size="small" autoInsertSpace={false} disabled={saving} onClick={()=>setDraft(null)}>取消</Button>
          {saveError && <span role="alert">{saveError}</span>}
        </form>}
        <p><time>{report.date}</time><span>{report.variant} · 第 {report.round} 轮</span></p>
      </div>
      <div className="capture-record-actions">
        <Checkbox checked={!!role} disabled={disabled} onChange={toggle}
          aria-label={'选择 ' + report.title + ' ' + report.variant}>{role || '选作对比'}</Checkbox>
        <a className="capture-open" href={href}>查看报告 <RightOutlined /></a>
      </div>
    </header>
    <div className="capture-record-data">
      <a className="capture-cover" href={href} aria-label={'打开' + report.title + ' · ' + report.variant}>
        <img src={url(report,'cover.jpg')} alt={report.title + '采集现场'} loading="lazy" />
      </a>
      <div className="capture-kpis">{summaryMetricColumns.map(column =>
        <dl key={column[0][0]}>{column.map(([key, label, unit]) =>
          <div key={key} className={key === 'fps' || key === 'mean' ? 'capture-kpi-primary' : undefined}><dt>{label}</dt><dd>{num(report.metrics[key])}
          {report.metrics[key] != null && <small>{unit}</small>}</dd></div>
        )}</dl>
      )}</div>
    </div>
    <footer><span>设备 {report.device}</span><span>包版本 {report.build}</span><span>目标 {report.targetFps} FPS</span></footer>
  </li>;
}

export function CaptureLibrary(){
  const {items,error,reload,renamed}=useLibrary();
  const [params,setParams]=useSearchParams();
  const selected=(params.get('pick')||'').split(',').filter((id,i,ids)=>id&&ids.indexOf(id)===i&&items?.some(r=>r.id===id)).slice(0,2);
  function choose(ids:string[]){
    setParams(prev=>{const p=new URLSearchParams(prev);if(ids.length)p.set('pick',ids.join(','));else p.delete('pick');return p;},{replace:true,preventScrollReset:true});
  }
  return <section className="workspace-page capture-library"><div className="capture-heading">
    <div><h1>数据采集报告</h1>{items && <span className="capture-count">{items.length} 份</span>}</div>
    <div><Button onClick={reload} icon={<ReloadOutlined />}>刷新</Button>{selected.length===2?
      <Link className="capture-primary" to={diffUrl(selected[0],selected[1])}><SwapOutlined /> 对比两份报告</Link>
      :<Button disabled icon={<SwapOutlined />}>对比两份报告</Button>}</div></div>
    <p className="capture-sub">{selected.length?'基线 · '+items?.find(r=>r.id===selected[0])?.title+' / '+items?.find(r=>r.id===selected[0])?.variant:'勾选第一份作为基线，再选一份进行对比。'}
      {selected.length===2?'　对照 · '+items?.find(r=>r.id===selected[1])?.title+' / '+items?.find(r=>r.id===selected[1])?.variant:''}</p>
    {error?<Alert type="error" message={error}/>:!items?<Spin/>:!items.length?<Empty description="尚无已收录的采集报告"/>:
    <ul className="capture-list">{items.map(r=>{const i=selected.indexOf(r.id);return <CaptureRecord key={r.id} report={r} role={['基线 A','对照 B'][i]} disabled={i<0&&selected.length===2}
      onRenamed={renamed} toggle={()=>choose(i>=0?selected.filter(id=>id!==r.id):[...selected,r.id])}/>;})}</ul>}
  </section>;
}

function Comparison({a,b}:{a:CaptureReport;b:CaptureReport}){
  const [thread,setThread]=useState('Main Thread'),[measure,setMeasure]=useState(2),[query,setQuery]=useState('');
  const [paths,setPaths]=useState<CapturePaths[]>(),[error,setError]=useState('');
  useEffect(()=>{
    const abort=new AbortController();setPaths(undefined);setError('');
    Promise.all([a,b].map(r=>json<CapturePaths>(url(r,'paths.json'),abort.signal))).then(setPaths).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
    return ()=>abort.abort();
  },[a,b]);
  const stacks=useMemo(()=>paths ? mergeCaptureStacks(paths[0],paths[1],thread) : undefined,[paths,thread]);
  const ma=a.modules[thread]??{},mb=b.modules[thread]??{};
  const modules:Difference[]=[...new Set([...Object.keys(ma),...Object.keys(mb)])].map(name=>({
    name,a:ma[name]??null,b:mb[name]??null,unit:'ms/帧',preference:name==='Wait / Idle'?'context':'lower',
  }));
  const differing=[a.scene!==b.scene&&'场景',a.device!==b.device&&'设备',a.targetFps!==b.targetFps&&'目标帧率',JSON.stringify(a.route)!==JSON.stringify(b.route)&&'采集路线或动作'].filter(Boolean);
  return <>
    <div className="capture-pair">{[a,b].map((r,i)=><div className="surface" key={r.id}><img src={url(r,'cover.jpg')} alt={r.title+'现场'}/><div>
      <small>{i?'对照 B':'基线 A'} · {r.date} · 第 {r.round} 轮</small><h3>{r.title} · {r.variant}</h3><p>{r.device} · {r.build} · {r.targetFps} FPS<br/>{routeLabel(r)}</p><a href={url(r,'report.html')}>打开单份报告 ↗</a></div></div>)}</div>
    {!!differing.length&&<Alert type="warning" showIcon message={'采集条件有差异：'+differing.join('、')+'。差值同时包含这些条件的影响。'}/>}
    <section className="surface capture-performance"><div className="frame-comparison-heading"><h2>整段表现</h2><span>对照 B 相对基线 A</span></div>
      <FrameComparisonHighlights a={a.metrics} b={b.metrics}/>
      <MetricDifferences rows={labels.map(([k,name,unit,preference])=>({
      name,unit,preference,a:a.metrics[k]??null,b:b.metrics[k]??null,integer:k==='drawCalls'||k==='triangles',
    }))}/></section>
    <section className="surface"><div className="capture-heading"><h2>差分火焰图</h2>
      <label>统计线程　<Select aria-label="对比线程" value={thread} onChange={setThread} options={Object.keys({...a.modules,...b.modules}).map(value=>({value}))}/></label></div>
      <p>按住左键拖动可上下左右平移。滚轮以光标为中心横向缩放，Alt + 滚轮上下浏览。单击色块可聚焦调用并保留读数。Total 包含子调用和等待，Self 为自身耗时。</p>
      {error?<Alert type="error" message={error}/>:stacks?<CaptureDiffFlame key={thread} root={stacks.root}/>:<Spin/>}
    </section>
    <section className="surface"><div className="capture-heading"><h2>模块与调用路径</h2><span>{thread}</span></div>
      <h3>模块 Self · ms/帧</h3><MetricDifferences rows={modules} modules/>
      <div className="capture-heading capture-path-head"><h3>调用路径</h3><div><Input.Search aria-label="查找调用路径" placeholder="查找 marker 或父路径" onChange={e=>setQuery(e.target.value)}/>
        <Select aria-label="调用耗时口径" value={measure} onChange={setMeasure} options={[{value:2,label:'Total'},{value:1,label:'Self'}]}/></div></div>
      <p>展开 marker 查看子调用。同级默认按差值绝对值排序，搜索会展开匹配项的父路径。数值为 ms/帧，Total 包含子调用，Self 只含自身。</p>
      {error?<Alert type="error" message={error}/>:stacks?<StackDifferences key={thread} root={stacks.root} measure={measure} query={query}/>:<Spin/>}</section>
  </>;
}

export function CaptureDiff(){
  const {items,error,reload}=useLibrary(),[params]=useSearchParams();
  const a=items?.find(r=>r.id===params.get('base')),b=items?.find(r=>r.id===params.get('current'));
  return <div className="workspace-page capture-diff"><Link to={a&&b?'/capture-reports?pick='+a.id+','+b.id:'/capture-reports'}>← 数据采集报告</Link>
    <div className="capture-heading"><h1>采集报告对比</h1>{a&&b&&<Link className="capture-primary" to={diffUrl(b.id,a.id)}>交换基线与对照</Link>}</div>
    {error?<Alert type="error" message={error} action={<Button onClick={reload}>重试</Button>}/>:!items?<Spin/>:
      !a||!b||a===b?<Empty description="请选择两份不同的采集报告"/>:<Comparison key={a.id+b.id} a={a} b={b}/>}</div>;
}
