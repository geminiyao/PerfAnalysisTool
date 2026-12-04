import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Empty, Input, Select, Spin } from 'antd';
import { DatabaseOutlined, EditOutlined, ReloadOutlined, RightOutlined, SwapOutlined } from '@ant-design/icons';
import { Link, Navigate, Outlet, useMatch, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import type { CapturePaths, CaptureReport } from '../../shared/capture-report';
import CaptureDiffFlame from '../components/CaptureDiffFlame';
import { FrameComparisonHighlights, MetricDifferences, StackDifferences, type Difference } from '../components/CaptureDifferences';
import { mergeCaptureStacks } from '../components/capture-diff-tree';
import './CaptureReports.css';
import frequencyPanel from '../../shared/cpu-frequency-panel.js?raw';

const api = '/cpu/api/capture-reports';
const url = (r: CaptureReport, file: string) => api+'/'+r.id+'/'+file;
const num = (v: number | null | undefined, digits=2) => v == null ? '—' : v.toLocaleString('zh-CN',{maximumFractionDigits:digits});
const diffUrl = (a: string,b: string) => '/capture-reports/diff?base='+a+'&current='+b;
const libraryPath = '/capture-reports';
const captureDateFormat = {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', hourCycle:'h23',
} as const;
const captureClock = new Intl.DateTimeFormat('zh-CN', {...captureDateFormat, second:'2-digit'});
const captureMinute = new Intl.DateTimeFormat('zh-CN', captureDateFormat);

function CaptureTime({report}: {report: CaptureReport}) {
  const started = Date.parse(report.capturedAt ?? '');
  const screenshot = Date.parse(report.preCaptureScreenshotAt ?? '');
  let label = report.date;
  let dateTime = report.date;
  let title = '此次采集仅记录了日期';
  if (report.capturedAt && Number.isFinite(started)) {
    label = captureClock.format(started).replaceAll('/','-');
    dateTime = report.capturedAt;
    title = '采集开始时间（北京时间）';
  } else if (report.preCaptureScreenshotAt && Number.isFinite(screenshot)) {
    label = '约 ' + captureMinute.format(screenshot).replaceAll('/','-');
    dateTime = report.preCaptureScreenshotAt;
    title = '根据本次录制开始前的现场截图估算（北京时间，按分钟显示）';
  }
  return <time className="capture-time" dateTime={dateTime} title={title}>采集时间 {label}</time>;
}
const withPicks = (path: string, ids: string[]) => ids.length ? path+'?pick='+ids.join(',') : path;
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

type CaptureContext = ReturnType<typeof useLibrary> & { selected: string[] };

export function CaptureWorkspace() {
  const library = useLibrary();
  const [params] = useSearchParams();
  const child = useMatch(libraryPath+'/:entry')?.params.entry;
  const comparing = child === 'diff';
  const active = library.items?.find(report => report.id === child);
  const requested = params.has('base') || params.has('current')
    ? [params.get('base'), params.get('current')] : (params.get('pick') || '').split(',');
  const selected = [...new Set(requested.filter((v): v is string => !!v && /^[a-f0-9]{24}$/.test(v)
    && (!library.items || library.items.some(r=>r.id===v))))].slice(0,2);
  const canCompare = !!library.items && selected.length === 2;
  return <div className="capture-workspace">
    <header className="capture-workbar">
      {child ? <nav className="capture-breadcrumb" aria-label="报告导航">
        <Link to={withPicks(libraryPath,selected)}>报告仓库</Link><RightOutlined aria-hidden="true"/>
        <h1 aria-current="page">{comparing?'对比结果':'报告详情'}</h1>
      </nav> : <div className="capture-library-title"><h1><DatabaseOutlined/>报告仓库</h1>
        {library.items && <span className="capture-count">{library.items.length} 份</span>}</div>}
      <div className="capture-workbar-actions">
        {!child && <Button onClick={library.reload} icon={<ReloadOutlined/>}>刷新</Button>}
        {comparing ? canCompare && <Link className="capture-primary" to={diffUrl(selected[1],selected[0])}><SwapOutlined/>交换基线与对照</Link>
          : canCompare ? <Link className="capture-primary" to={diffUrl(selected[0],selected[1])}><SwapOutlined/>{child?'查看对比结果':'对比两份报告'}</Link>
          : active ? <Link className="capture-open" to={withPicks(libraryPath,selected.length ? selected : [active.id])}><SwapOutlined/>选择对照报告</Link>
          : !child && <Button disabled icon={<SwapOutlined/>}>对比两份报告</Button>}
      </div>
    </header>
    <Outlet context={{...library,selected} satisfies CaptureContext}/>
  </div>;
}

const summaryMetricColumns = [
  [['fps', '平均帧率', 'FPS'], ['mean', '平均帧耗时', 'ms']],
  [['p95', 'P95 帧耗时', 'ms'], ['peak', '最慢帧', 'ms']],
  [['jank', 'Jank 率', '%'], ['frames', '有效帧数', '帧']],
  [['bigJank', 'Big Jank 率', '%'], ['seconds', '采集时长', 's']],
];

function CaptureRecord({report, href, role, disabled, toggle, onRenamed}: {
  report: CaptureReport; href: string; role?: string; disabled: boolean; toggle: () => void; onRenamed: (id: string, title: string) => void;
}) {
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
        {draft === null ? <div className="capture-title-line"><h2><Link to={href}>{report.title}</Link></h2>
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
        <p><CaptureTime report={report}/><span>{report.variant} · 第 {report.round} 轮</span></p>
      </div>
      <div className="capture-record-actions">
        <Checkbox checked={!!role} disabled={disabled} onChange={toggle}
          aria-label={'选择 ' + report.title + ' ' + report.variant}>{role || '选作对比'}</Checkbox>
        <Link className="capture-open" to={href}>查看报告 <RightOutlined /></Link>
      </div>
    </header>
    <div className="capture-record-data">
      <Link className="capture-cover" to={href} aria-label={'打开' + report.title + ' · ' + report.variant}>
        <img src={url(report,'cover.jpg')} alt={report.title + '采集现场'} loading="lazy" />
      </Link>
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
  const {items,error,reload,renamed,selected}=useOutletContext<CaptureContext>();
  const [,setParams]=useSearchParams();
  function choose(ids:string[]){
    setParams(ids.length ? {pick:ids.join(',')} : {},{replace:true,preventScrollReset:true});
  }
  return <section className="workspace-page capture-library" aria-label="报告列表">
    {!!items?.length && <p className="capture-sub">{selected.length?'基线 A · '+items.find(r=>r.id===selected[0])?.title+' / '+items.find(r=>r.id===selected[0])?.variant:'依次勾选基线 A 和对照 B，即可对比两份报告。'}
      {selected.length===2?'　对照 B · '+items.find(r=>r.id===selected[1])?.title+' / '+items.find(r=>r.id===selected[1])?.variant:''}</p>}
    {error?<Alert type="error" message={error} action={<Button onClick={reload}>重试</Button>}/>:!items?<Spin/>:!items.length?<Empty description="尚无已收录的采集报告"/>:
    <ul className="capture-list">{items.map(r=>{const i=selected.indexOf(r.id);return <CaptureRecord key={r.id} report={r} href={withPicks(libraryPath+'/'+r.id,selected)} role={['基线 A','对照 B'][i]} disabled={i<0&&selected.length===2}
      onRenamed={renamed} toggle={()=>choose(i>=0?selected.filter(id=>id!==r.id):[...selected,r.id])}/>;})}</ul>}
  </section>;
}

function UnityReportFrame({report, hidden, onFrequency}: {report: CaptureReport; hidden: boolean; onFrequency: (id: string) => void}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [state,setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt,setAttempt] = useState(0);
  useEffect(() => {
    const ready = (event: MessageEvent) => {
      if (event.origin === location.origin && event.source === frame.current?.contentWindow && event.data === 'capture-report-ready') setState('ready');
    };
    window.addEventListener('message',ready);
    return () => window.removeEventListener('message',ready);
  }, []);
  return <div className="capture-frame-stage" hidden={hidden}>
    <iframe key={attempt} ref={frame} title={report.title} className="capture-report-frame" style={{visibility:state==='ready'?'visible':'hidden'}}
      src={url(report,'report.html')+'?embed=1'} onLoad={e=>{
        const doc=e.currentTarget.contentDocument;
        if (!doc?.querySelector('main')) { setState('error'); return; }
        if (report.hasCpuFrequency && !doc.getElementById('capture-frequency-panel')) {
          const panel=doc.createElement('script');
          panel.id='capture-frequency-panel';
          panel.dataset.hash=report.rawHash;
          panel.dataset.capture=report.captureId;
          panel.textContent=frequencyPanel;
          doc.body.append(panel);
        }
        if (!report.hasCpuFrequency && /^[a-f0-9]{64}$/.test(report.rawHash) &&
            doc.querySelector('a[href="evidence/cpu-frequency-'+report.rawHash+'.html"]')) onFrequency(report.id);
        // A server still serving the original portable HTML needs the workspace
        // stylesheet before its iframe is revealed.
        if (doc.querySelector('link[href="/cpu/capture-report-frame.css"]')) {
          setState('ready');
        } else {
          const style=doc.createElement('link');
          style.rel='stylesheet';style.href='/cpu/capture-report-frame.css';
          style.onload=()=>setState('ready');style.onerror=()=>setState('error');
          doc.head.append(style);
        }
      }}/>
    {state!=='ready' && <div className="capture-frame-preview" role="status">
      <h2>{report.title}</h2>
      <strong>{num(report.metrics.fps,1)} FPS</strong><span>平均帧耗时 {num(report.metrics.mean)} ms</span>
      {state==='loading' ? <p>正在打开报告…</p> : <p>报告未能加载。 <Button size="small" onClick={()=>{setState('loading');setAttempt(n=>n+1);}}>重试</Button></p>}
    </div>}
  </div>;
}

export function CaptureReader() {
  const {id} = useParams();
  const navigate = useNavigate();
  const [params,setParams] = useSearchParams();
  const [portableFrequencyId,setPortableFrequencyId] = useState<string>();
  const {items, error, reload, selected} = useOutletContext<CaptureContext>();
  const active = items?.find(report => report.id === id);
  useEffect(() => {
    if (!active) return;
    const previous = document.title;
    document.title = active.title+' · CPU Perf';
    return () => { document.title = previous; };
  }, [active]);
  const detailTo = (reportId: string) => withPicks(libraryPath+'/'+reportId,selected);
  if (error) return <Alert type="error" message={error} action={<Button onClick={reload}>重试</Button>}/>;
  if (!items) return <Spin/>;
  if (!active) return <Empty description="这份报告已移除或不存在"><Link to={withPicks(libraryPath,selected)}>返回报告仓库</Link></Empty>;
  const hasFrequency = active.hasCpuFrequency || portableFrequencyId === active.id;
  const frequencyOpen = hasFrequency && params.get('view') === 'frequency';
  function switchView(frequency: boolean) {
    const next = new URLSearchParams(params);
    if (frequency) next.set('view','frequency'); else next.delete('view');
    setParams(next,{preventScrollReset:true});
  }
  return <div className="capture-reader">
    <aside className="capture-archive" aria-label="报告归档">
      <h2>报告归档 <small>{items.length} 份</small></h2>
      <nav aria-label="切换报告">{items.map(report =>
        <Link key={report.id} to={detailTo(report.id)} aria-current={report.id===id?'page':undefined}>
          <strong>{report.title}</strong>
          <CaptureTime report={report}/>
          <img src={url(report,'cover.jpg')} alt="" loading="lazy"/>
          <span><small>{report.variant} · 第 {report.round} 轮</small><b>{num(report.metrics.fps,1)} FPS</b></span>
        </Link>)}</nav>
    </aside>
    <label className="capture-archive-picker">切换报告
      <select value={id} onChange={e=>navigate(detailTo(e.target.value))}>
        {items.map(r=><option key={r.id} value={r.id}>{r.title} · {r.variant} · 第 {r.round} 轮</option>)}
      </select>
    </label>
    <div className="capture-reader-main">
    {hasFrequency && <nav className="capture-source-picker" aria-label="报告视图">
      <button aria-pressed={!frequencyOpen} onClick={()=>switchView(false)}>Unity Profiler</button>
      <button aria-pressed={!!frequencyOpen} onClick={()=>switchView(true)}>CPU 频率</button>
    </nav>}
    {frequencyOpen && <iframe key={active.id+'-frequency'} title="逐核 CPU 频率" className="capture-report-frame"
      sandbox="allow-scripts" src={url(active,'evidence/cpu-frequency-'+active.rawHash+'.html')}/>}
    <UnityReportFrame key={active.id} report={active} hidden={frequencyOpen} onFrequency={setPortableFrequencyId}/></div>
  </div>;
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
      <small><CaptureTime report={r}/> · {i?'对照 B':'基线 A'} · 第 {r.round} 轮</small><h3>{r.title} · {r.variant}</h3><p>{r.device} · {r.build} · {r.targetFps} FPS<br/>{routeLabel(r)}</p><Link to={withPicks(libraryPath+'/'+r.id,[a.id,b.id])}>查看单份报告 →</Link></div></div>)}</div>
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
  const {items,error,reload,selected}=useOutletContext<CaptureContext>(),[params]=useSearchParams();
  const library = withPicks(libraryPath,selected);
  if (!params.get('base') || !params.get('current')) return <Navigate replace to={library}/>;
  if (error) return <Alert type="error" message={error} action={<Button onClick={reload}>重试</Button>}/>;
  if (!items) return <Spin/>;
  const a=items.find(r=>r.id===params.get('base')),b=items.find(r=>r.id===params.get('current'));
  if (!a || !b || a===b) return <Navigate replace to={library}/>;
  return <div className="workspace-page capture-diff"><Comparison key={a.id+b.id} a={a} b={b}/></div>;
}
