'use strict';
const D=JSON.parse(document.getElementById('model').textContent);
const el=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(v,n=2)=>Number.isFinite(v)?v.toLocaleString('en-US',{minimumFractionDigits:n,maximumFractionDigits:n}):'—';
const percent=(x,n)=>fmt(100*x/n,1)+'%';
const variant={pilot:'现场试采',legacy:'Legacy',flat:'Flat'};
const cnThread=['主线程','渲染线程'];
const sceneBy=id=>D.scenes.find(s=>s.id===id);
const runBy=(scene,mode)=>D.runs.find(r=>r.scene===scene&&r.variant===mode);
const recordLabel=r=>D.imported?captureLabel(r):r.requireRenderCounters?r.date+' 压测':variant[r.variant];
const opts=(pairs,current)=>pairs.map(([k,v])=>`<option value="${esc(k)}" ${String(k)===String(current)?'selected':''}>${esc(v)}</option>`).join('');
const table=(headers,rows)=>`<div class="scroll"><table><thead><tr>${headers.map(h=>'<th>'+h+'</th>').join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const row=cells=>'<tr>'+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>';
const metricPaths={
  clock:'M12 7v5l3 2 M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
  frames:'M4 4h13v12H4z M8 20h13V8',
  layers:'M3 8l9-5 9 5-9 5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  pulse:'M2 13h5l3-8 4 14 3-8h5',
  peak:'M2 18l6-8 4 4 5-11 5 15',
  budget:'M3 17a9 9 0 1 1 18 0 M12 15l5-6'
};
function card(label,value,unit,scope,icon,tone=''){
  return `<div class="panel metricCard ${tone}"><div class="metricHead"><span>${esc(label)}</span><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${metricPaths[icon]}"/></svg></div><strong>${esc(value)}<small>${esc(unit)}</small></strong><p>${esc(scope)}</p></div>`;
}
function fpsCard(count,elapsedMs){
  return card('平均帧率',count>0&&elapsedMs>0?fmt(1000*count/elapsedMs,1):'—','FPS',
    count>0?'折算帧均耗时 '+fmt(elapsedMs/count,2)+' ms':'无有效帧','budget','primaryMetric');
}
const action=(id,label,extra='')=>`<button class="link" data-open="${esc(id)}" ${extra}>${label}</button>`;
const phaseName=p=>!/^((round|cycle)-\d+-(out|back)|still)$/.test(p)?({out:'去程',back:'回程'}[p]||p):p==='still'?'静止':((p.startsWith('cycle')?'缩放':'滑屏')+' '+p.split('-')[1]+' · '+(p.startsWith('cycle')?(p.endsWith('out')?'拉远':'拉近'):(p.endsWith('out')?'去程':'回程')));
let page='home',homeMode='flat',abBase='legacy',diffScene='pan',diffThread=0;
const recentCaptures=D.runs.filter(r=>r.requireRenderCounters);
let historyHome=false;
let run=recentCaptures.find(r=>r.scene==='pan-normal')||runBy('pan','flat')||D.runs[0],thread=0,lo=0,hi=run.frames.length-1,chosen=0,mod=null,search='',serial=0;
let aggNow=null,treeOpen=new Set(),keyTree='',chartView=null,markerLimit=20;
const framesCache=new Map();
function delta(a,b,unit='',n=2){const d=b-a;return `<span class="num ${d>0?'bad':d<0?'good':''}">${d>0?'+':''}${fmt(d,n)}${unit}</span>`;}
function nav(view){
  if(page==='detail')releaseTimeline();
  page=view;serial++;for(const name of ['home','detail','diff','sources'])el(name).hidden=name!==view;
  document.querySelectorAll('#nav button').forEach(b=>{b.classList.toggle('on',b.dataset.view===view);b.setAttribute('aria-current',b.dataset.view===view?'page':'false');});
  if(view==='home')home();if(view==='detail')detail();if(view==='diff')diff();if(view==='sources')sources();
  window.scrollTo(0,0);
}
function openRun(id,frame=null,module=null,t=0){
  run=D.runs.find(x=>x.id===id);thread=t;lo=0;hi=run.frames.length-1;mod=module;search='';
  chosen=run.frames.findIndex(f=>f[0]===(frame??run.stats.peak));if(chosen<0)chosen=0;
  nav('detail');
}
function captureOverview(){
  const total=recentCaptures.reduce((n,r)=>n+r.stats.n,0);
  const slowest=recentCaptures.reduce((a,b)=>a.stats.p95>=b.stats.p95?a:b);
  const name=r=>sceneBy(r.scene).name;
  const median=series=>{
    const v=[...series].sort((a,b)=>a-b),m=Math.floor(v.length/2);
    return v.length%2?v[m]:(v[m-1]+v[m])/2;
  };
  const rows=recentCaptures.map(r=>{
    const s=r.stats,j=jankStats(r);
    return row([action(r.id,esc(name(r))+' ↗'),fmt(s.n,0),fmt(s.n*1000/s.sum,2),fmt(s.p95),
      action(r.id,'F'+s.peak+' · '+fmt(s.max),`data-frame="${s.peak}"`),jankCell(r,j),jankCell(r,j,2),
      fmt(median(r.renderCounters.drawCalls),1).replace(/\.0$/,''),fmt(median(r.renderCounters.triangles),1).replace(/\.0$/,'')]);
  });
  const seconds=recentCaptures.reduce((n,r)=>n+r.stats.sum/1000,0);
  el('home').innerHTML=`<div class="pagehead"><div><div class="kicker">帝国远征 · 地图压测</div><h1>地图性能报告</h1><p>${esc(recentCaptures[0].date)} · ${esc(recentCaptures[0].device)} · 包 ${esc(recentCaptures[0].build)} · 目标 ${recentCaptures[0].fps} FPS</p></div><button data-history-home>查看历史采样 →</button></div>
    <div class="panels">${fpsCard(total,seconds*1000)}${card('最高 P95 帧耗时',fmt(slowest.stats.p95),'ms',name(slowest),'pulse')}${card('有效动作帧',fmt(total,0),'帧','有效采样 '+fmt(seconds,2)+' 秒','frames')}${card('超过 50 ms',fmt(recentCaptures.reduce((n,r)=>n+r.stats.over50,0),0),'帧','三个场景合计','peak')}</div>
    <div class="box"><h2>场景摘要</h2>${table(['场景','有效帧','平均 FPS','P95 ms','最慢帧 / ms','Jank 率','Big Jank 率','Draw Calls 中位数','三角形数中位数'],rows)}</div>
    <div class="captureGallery">${recentCaptures.map(r=>`<article class="box"><a href="${esc(r.screenshot)}" target="_blank" rel="noopener"><img src="${esc(r.thumbnail)}" width="420" height="180" alt="${esc(name(r))}录制起点，打开现场原图"></a><h2>${esc(name(r))}</h2><p class="note">${esc(r.motion)}</p>${action(r.id,'查看逐帧曲线与 Timeline →')}</article>`).join('')}</div>`;
}
function home(){
  if(D.frameTiming)return timingHome();
  if(D.imported)return importedHome();
  if(recentCaptures.length&&!historyHome)return captureOverview();
  if(window.mapHistoryHome)return window.mapHistoryHome();
  return importedHome();
}
function sourceLine(r){
  return Object.entries(r.sources).map(([k,s])=>{
    if(k==='unity')return '<span class="badge">Unity CPU Profiler</span>';
    const href=String(s.href??'');
    const extra=s.rawHref?` <a download href="${esc(s.rawHref)}">下载 ${esc(k)} 原始数据</a>`:'';
    return (href && !/^(javascript:|data:)/i.test(href)?`<a href="${esc(href)}" target="_blank" rel="noopener">${esc(s.title??k)}</a> <span class="note">${esc(s.alignment??'同场景对照')}</span>`:`<span class="badge">${esc(s.title??k)}</span>`)+extra;
  }).join(' ');
}
let captureTitle=window.captureThreadText ? window.frameElement?.title || '' : '';
function detail(){
  trackedMarker=null;releaseTimeline(); resetFlame(); clearTimeout(costTimer); slowMs=null; rulerCap=null; markerLimit=20;
  const scene=sceneBy(run.scene), peers=D.runs.filter(x=>x.scene===run.scene);
  const runLabel=D.collectionReport?r=>r.variant+' · 第 '+r.round+' 轮':recordLabel;
  el('detail').innerHTML=`<div class="pagehead"><div><div class="kicker">场景详情 · ${esc(runLabel(run))}</div><h1>${esc(captureTitle||scene.name)}</h1><p>${esc(run.motion??scene.motion)}</p></div><div class="controls"><label for="scene">场景</label><select id="scene">${opts(D.scenes.map(s=>[s.id,s.name]),run.scene)}</select><label for="record">采样</label><select id="record">${opts(peers.map(r=>[r.id,runLabel(r)]),run.id)}</select></div></div>
  <div class="badges">${sourceLine(run)}<span class="badge">${esc(run.date)}</span><span class="badge">包 ${esc(run.build)}</span><span class="badge">目标 ${run.fps} FPS</span></div>
  <div class="box rangeBox"><h2>区间概览</h2><div id="rangeMetrics" class="panels"></div>
  <div class="controls"><label for="phase">阶段</label><select id="phase">${opts([['all','全部动作帧'],...Array.from(new Set(run.frames.map(f=>f[2]))).map(p=>[p,phaseName(p)])],'all')}</select>
  <label for="fromF">起始帧</label><input type="number" id="fromF"><label for="toF">结束帧</label><input type="number" id="toF"><button id="applyRange">应用区间</button><button id="fullRange">完整区间</button></div>
  ${D.imported||run.timing||run.requireRenderCounters||!window.mapSceneAdvice?.[run.scene]?'':`<p class="note">${esc(window.mapSceneAdvice[run.scene])}</p>`}
  ${zoomWalkthrough(run)}</div>
  <div id="frameBox" class="profiler"><div class="profToolbar"><h2>逐帧耗时</h2><span>点击选帧 · 拖选区间 · ← → 切帧</span><span class="jankKey"><i></i>Jank　<i></i>Big Jank</span><label class="slowInput">慢帧标尺 <input id="slowMs" type="number" min="0" step="any" placeholder="全部" aria-label="慢帧标尺阈值，毫秒"> ms</label><button id="clearRuler">清除标尺</button><span id="slowResult"></span><button id="worst">定位区间最慢帧</button></div>
  <div class="profToolbar markerBar" id="markerBar" hidden><strong id="markerName"></strong><span id="markerStats" aria-live="polite"></span><button id="markerPeak">定位 marker 峰值</button><button id="clearMarker">清除 marker</button></div>
  <div class="history"><div class="historyRail"><div class="cpuLegend"><strong>CPU Usage</strong><div id="categoryLegend"></div></div><div class="batchLegend"><strong>Rendering</strong><small><i></i>Batches <b id="batchValue"></b></small></div></div><div class="chartArea"><canvas id="chart" class="chart" aria-label="Unity CPU Usage 分类堆叠图和 Batches 曲线，可用左右方向键选择帧"></canvas><button type="button" id="rulerHandle" role="slider" aria-label="慢帧标尺，向上拖动筛选" aria-orientation="vertical" aria-valuemin="0" title="上下拖动设置帧耗时阈值，方向键微调">↕ 标尺</button></div></div>
  <div class="profToolbar frameNav"><div class="viewTabs" role="tablist" aria-label="调用栈视图"><button role="tab" id="singleTab" aria-controls="timelineHost" aria-selected="true">单帧 Timeline</button><button role="tab" id="rangeTab" aria-controls="rangeStack" aria-selected="false" tabindex="-1">区间帧均调用栈</button></div><div id="frameHead"></div><span id="flameCaption" hidden></span><div class="controls"><button id="prevFrame" aria-label="上一帧">‹</button><label for="framePick">帧号</label><input id="framePick" type="number"><button id="jump">定位</button><button id="nextFrame" aria-label="下一帧">›</button></div></div>
  <div id="timelineHost" role="tabpanel" aria-labelledby="singleTab"></div>
  <div id="rangeStack" role="tabpanel" aria-labelledby="rangeTab" hidden><div class="profToolbar stackTools"><label for="thread">统计线程</label><select id="thread">${opts(cnThread.map((n,i)=>[i,n]),thread)}</select><button id="flameUp">上一级</button><button id="flameReset">全图</button><button id="flamePeak" disabled>定位该路径最耗时帧</button><span>宽度为每帧平均耗时，含子调用；未出现的帧计 0</span></div><div class="flameScroll"><canvas id="flame" aria-label="按父子层级向下展开的帧均调用栈"></canvas></div><div id="flameTip" role="tooltip" hidden></div><div id="flameReadout" class="note" aria-live="polite"></div></div></div>
  <details id="treeDetails"><summary>当前统计线程的单帧调用树</summary><div id="tree"></div></details>
  <div class="box"><div class="head"><div><h2>模块耗时与调用明细</h2><p class="note">Self 是扣除直接子调用后的耗时。Total 包含子调用。模块行按同模块最外层入口计时和计次，各模块 Total 可重叠。Other 包含 PlayerLoop 等外层入口。每帧均值包含未命中的帧。展开模块可查看调用路径，点击列名排序。<span id="moduleScope"></span></p></div><div class="controls"><input class="search" id="search" type="search" placeholder="搜索 marker 或父路径" aria-label="搜索 marker 或父路径" value="${esc(search)}"></div></div><div id="modules"></div></div>`;
  el('scene').onchange=e=>{const id=e.target.value;openRun((runBy(id,run.variant)||runBy(id,'flat')||runBy(id,'pilot')||D.runs.find(r=>r.scene===id)).id);};
  el('record').onchange=e=>openRun(e.target.value);
  for(const b of el('detail').querySelectorAll('[data-zoom-example]'))b.onclick=()=>{
    openRun(run.id,Number(b.dataset.frame));
    setRuler(21.3);setStackView(false);trackMarker(b.dataset.zoomExample,'Main Thread');
    el('frameBox').scrollIntoView({block:'start'});
  };
  el('clearMarker').onclick=clearMarker;
  for(const tab of [el('singleTab'),el('rangeTab')]){
    tab.onclick=()=>setStackView(tab===el('rangeTab'));
    tab.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
      e.preventDefault();
      const range=e.key==='End'||(e.key!=='Home'&&tab===el('singleTab'));
      setStackView(range);el(range?'rangeTab':'singleTab').focus({preventScroll:true});
    };
  }
  el('flamePeak').onclick=jumpToPathPeak;
  el('thread').onchange=e=>{clearMarker();thread=+e.target.value;mod=null;search='';el('search').value='';refresh();};
  el('phase').onchange=e=>{const p=e.target.value;if(p==='all'){setRange(0,run.frames.length-1);return;}const a=run.frames.findIndex(f=>f[2]===p),b=run.frames.findLastIndex(f=>f[2]===p);setRange(a,b);};
  const clampIndex=v=>Math.max(0,Math.min(run.frames.length-1,run.frames.findIndex(f=>f[0]>=v)===-1?run.frames.length-1:run.frames.findIndex(f=>f[0]>=v)));
  el('applyRange').onclick=()=>{if(!el('fromF').value||!el('toF').value)return;setRange(clampIndex(+el('fromF').value),clampIndex(+el('toF').value));};
  el('fullRange').onclick=()=>setRange(0,run.frames.length-1);
  el('worst').onclick=()=>pick(worst(),true);
  el('jump').onclick=()=>{if(el('framePick').value)pick(clampIndex(+el('framePick').value));};
  el('prevFrame').onclick=()=>pick(chosen-1);
  el('nextFrame').onclick=()=>pick(chosen+1);
  el('search').oninput=e=>{search=e.target.value;markerLimit=20;collapsedMatches.clear();drawModules();};
  el('flameUp').onclick=()=>focusFlame(flameFocus?.parent);
  el('flameReset').onclick=()=>focusFlame(flameRoot);
  if(run.timing)configureTimingDetail();
  if(run.renderCounters)setupCounterRails();
  setupChart();refresh();
}
function worst(){let i=lo;for(let x=lo+1;x<=hi;x++)if(run.frames[x][1]>run.frames[i][1])i=x;return i;}
function setRange(a,b){lo=Math.min(a,b);hi=Math.max(a,b);if(chosen<lo||chosen>hi)chosen=worst();setStackView(true);refresh();}
async function unpack(r,t){
  const key=r.id+'-'+t;
  if(framesCache.has(key))return framesCache.get(key);
  const promise=(async()=>{
    const all=[];
    const packed=window.captureThreadText ? await window.captureThreadText(key) : el('bin-'+key).textContent;
    for(const section of packed.trim().split('\n')){
      const binary=Uint8Array.from(atob(section),c=>c.charCodeAt(0));
      const buf=await new Response(new Blob([binary]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      const ints=new Uint32Array(buf),floats=new Float32Array(buf);
      for(let i=0;i<ints.length;){const n=ints[i++];all.push({i,n,ints,floats});i+=n*4;}
    }
    if(all.length!==r.frames.length)throw Error('逐帧索引不一致');return all;
  })();
  if(framesCache.size>=3)framesCache.delete(framesCache.keys().next().value);
  framesCache.set(key,promise);return promise;
}
let activeData=null,slowMs=null,rulerCap=null,costTimer=null;
function updateCosts(){
  clearTimeout(costTimer);costTimer=null;
  if(page==='detail'&&run.timing){updateTimingCosts();return;}
  if(!activeData||page!=='detail')return;
  const sums=new Map(),mods=D.modules.map(()=>[0,0,0,0,0]),restTotals=new Float64Array(run.dict.length),restModules=new Float64Array(mods.length);
  const entries=moduleEntries(run);let restN=0,restFrameMs=0;
  let n=0,frameMs=0;
  for(let x=lo;x<=hi;x++){
    const ms=run.frames[x][1];
    if(slowMs!==null&&ms<=slowMs){
      restN++;restFrameMs+=ms;
      const f=activeData[x];
      for(let j=f.i;j<f.i+f.n*4;j+=4){
        const id=f.ints[j],total=f.floats[j+2];
        restTotals[id]+=total;
        if(entries[id])restModules[run.dict[id][2]]+=total;
      }
      continue;
    }
    n++;frameMs+=ms;
    const {i,n:count,ints,floats}=activeData[x],seen=new Set();
    for(let j=i;j<i+count*4;j+=4){
      const id=ints[j],self=floats[j+1],total=floats[j+2],calls=ints[j+3],m=run.dict[id][2];
      const a=sums.get(id)||[0,0,0,0,-1,x];a[0]+=self;a[1]+=total;a[2]+=calls;a[3]++;
      if(total>a[4]){a[4]=total;a[5]=x;}sums.set(id,a);
      mods[m][0]+=self;mods[m][1]+=calls;seen.add(m);
      if(entries[id]){mods[m][3]+=total;mods[m][4]+=calls;}
    }
    for(const m of seen)mods[m][2]++;
  }
  aggNow={sums,mods,n,frameMs,threshold:slowMs,restN,restFrameMs,restTotals,restModules};
  el('moduleScope').textContent=slowMs===null?'':' 当前标尺命中 '+n+' 帧，Δ Total 与区间内其余 '+restN+' 帧的均值比较。';
  drawModules();buildFlame();
}
async function refresh(){
  const token=++serial,r=run,t=thread;clearTimeout(costTimer);costTimer=null;aggNow=null;activeData=null;
  el('modules').textContent='正在读取区间数据…';el('tree').textContent='';resetFlame();
  const part=r.frames.slice(lo,hi+1),v=part.map(x=>x[1]).sort((a,b)=>a-b),n=v.length;
  const q=p=>v[Math.ceil(n*p)-1],sum=v.reduce((a,b)=>a+b,0),over=v.filter(x=>x>1000/r.fps).length;
  el('fromF').value=r.frames[lo][0];el('toF').value=r.frames[hi][0];
  const selector=el('phase');
  selector.querySelector('option[value="custom"]')?.remove();
  const p=part[0][2];
  const wholePhase=part.every(f=>f[2]===p)&&r.frames[lo-1]?.[2]!==p&&r.frames[hi+1]?.[2]!==p;
  if(lo===0&&hi===r.frames.length-1)selector.value='all';
  else if(wholePhase)selector.value=p;
  else {const opt=new Option('自选区间','custom',true,true);opt.disabled=true;selector.add(opt);}
  el('rangeMetrics').innerHTML=[
    fpsCard(n,sum),
    card('P95 帧耗时',fmt(q(.95)),'ms','P50 '+fmt(q(.5))+' ms','pulse'),
    card('超预算比例',fmt(100*over/n,1),'%',over+' / '+n+' 个有效帧','budget'),
    card('区间峰值',fmt(v.at(-1)),'ms','F'+r.frames[worst()][0]+' · 有效 '+fmt(sum/1000)+' 秒','peak')
  ].join('');
  const j=jankStats(r,lo,hi);
  el('rangeMetrics').insertAdjacentHTML('beforeend',card('Jank 率',fmt(j.rate,2),'%',j.all+' / '+j.n+' 帧（含 Big Jank）','pulse',j.all?'jankMetric':'')+card('Big Jank 率',fmt(j.bigRate,2),'%',j.big+' / '+j.n+' 帧','peak',j.big?'jankMetric':''));
  paintChart();drawFrame();
  if(r.timing){updateCosts();return;}
  try{
    const data=await unpack(r,t);if(token!==serial||page!=='detail')return;activeData=data;
    updateCosts();drawFrame();
  }catch(e){if(token===serial)el('error').textContent='内嵌数据读取失败。请用新版 Edge 或 Chrome 打开。'+e.message;}
}
function pathOf(r,id){const names=[];while(id>=0){const [p,k]=r.dict[id];names.push(r.markerNames[k]);id=p;}return names.reverse().join(' › ');}
function pick(index,scroll=false){
  setStackView(false);
  chosen=Math.max(lo,Math.min(hi,index));keyTree='';paintChart();drawFrame();
  if(scroll)el('frameBox').scrollIntoView({behavior:'smooth',block:'start'});
}
function drawFrame(){
  const f=run.frames[chosen];el('framePick').value=f[0];el('prevFrame').disabled=chosen===lo;el('nextFrame').disabled=chosen===hi;
  if(run.timing)showTimingFrame();else showTimeline();
  const details=['Batches','三角面','GC 分配 B'].map((k,i)=>Number.isFinite(f[3+i])&&!(run.renderCounters&&i===1)?k+' '+fmt(f[3+i],0):'').filter(Boolean);
  if(run.renderCounters)details.push(...renderTracks.map(t=>t.label+' '+fmt(run.renderCounters[t.key][chosen],0)));
  if(run.renderCounters&&Number.isInteger(run.frameOffset))details.unshift('设备帧 F'+(f[0]+run.frameOffset));
  el('frameHead').innerHTML=`<div class="hint"><b>F${f[0]} · ${fmt(f[1])} ms</b>　${jankLabel(run.jank[chosen])}　·　${esc(run.timing?sceneBy(run.scene).name:phaseName(f[2]))}　${details.join('　·　')}</div>`;
  for(let offset=1;offset<=hi-lo;offset++){
    const next=lo+(chosen-lo+offset)%(hi-lo+1);
    if(run.jank[next]>=1){
      const link=document.createElement('button');link.className='link';link.textContent='下一处 Jank · F'+run.frames[next][0]+' →';
      link.onclick=()=>pick(next);el('frameHead').firstElementChild.append('　',link);break;
    }
  }
  if(run.timing)return;
  if(!activeData){el('tree').textContent='正在读取调用树…';return;}
  const {i,n,ints,floats}=activeData[chosen],samples=new Map(),children=new Map();
  for(let j=i;j<i+n*4;j+=4){
    const id=ints[j],p=run.dict[id][0];samples.set(id,[floats[j+1],floats[j+2],ints[j+3]]);
    if(!children.has(p))children.set(p,[]);children.get(p).push(id);
  }
  const k=run.id+'/'+thread+'/'+chosen;
  if(keyTree!==k){
    keyTree=k;treeOpen=new Set();
    const heavy=[...samples].sort((a,b)=>b[1][0]-a[1][0]).slice(0,2);
    for(const [id] of heavy){let p=run.dict[id][0];while(p>=0){treeOpen.add(p);p=run.dict[p][0];}}
  }
  let output='';
  function branch(parent,depth){
    const list=children.get(parent)||[];list.sort((a,b)=>samples.get(b)[1]-samples.get(a)[1]);
    for(const id of list){
      const [self,total,calls]=samples.get(id),[p,label,m]=run.dict[id],kids=children.has(id);
      output+=`<tr><td class="treeName" style="padding-left:${Math.min(depth,17)*13+4}px">${kids?'<button class="treeButton" data-node="'+id+'" aria-label="展开或收起 '+esc(run.markerNames[label])+'" aria-expanded="'+treeOpen.has(id)+'">'+(treeOpen.has(id)?'▾':'▸')+'</button>':'<span class="treeButton">·</span>'}<button class="link" data-track-marker="${id}">${esc(run.markerNames[label])}</button></td><td>${esc(D.modules[m])}</td><td class="num">${fmt(self,3)}</td><td class="num">${fmt(total,3)}</td><td>${calls}</td></tr>`;
      if(kids&&treeOpen.has(id))branch(id,depth+1);
    }
  }
  branch(-1,0);
  el('tree').innerHTML=`<div class="treebox"><table><thead><tr><th>原始调用树</th><th>模块</th><th>Self ms</th><th>Total ms</th><th>调用次数</th></tr></thead><tbody>${output}</tbody></table></div>`;
}
const cpuColors={
  'Physics':'#b0a843','Global Illumination':'#847895','VSync':'#918831','UI':'#ccc04b',
  'Animation':'#e39839','Rendering':'#85ad39','Others':'#777d3b','GarbageCollector':'#ba4878','Scripts':'#3989a8'
};
let activeCategory=null;
const chartPad=8;
const moduleEntryCache=new WeakMap();
function moduleEntries(r){
  if(moduleEntryCache.has(r))return moduleEntryCache.get(r);
  const ancestry=new Uint32Array(r.dict.length),entry=new Uint8Array(r.dict.length);
  r.dict.forEach(([parent,,module],id)=>{
    const inherited=parent<0?0:ancestry[parent],bit=1<<module;
    entry[id]=(inherited&bit)===0;ancestry[id]=inherited|bit;
  });
  moduleEntryCache.set(r,entry);return entry;
}
const renderTracks=[
  {key:'drawCalls',label:'Draw Calls',color:'#80caff'},
  {key:'triangles',label:'三角形数',color:'#f2bb67'}
];
function setupCounterRails(){
  const box=el('frameBox');
  box.classList.add('withRenderCounters');
  box.querySelector('.batchLegend').innerHTML=renderTracks.map(({key,label,color})=>{
    const maximum=run.renderCounters[key].reduce((max,v)=>Math.max(max,v),0);
    return `<div class="renderTrackLegend" style="--track-color:${color}"><span><i></i>${label}</span><b id="value-${key}" data-max="${maximum}"></b><small>0 – ${fmt(maximum,0)}</small></div>`;
  }).join('');
  el('chart').setAttribute('aria-label','逐帧耗时、Draw Calls 和三角形数，共用帧坐标，可用方向键切帧');
}
function paintCounterTracks(ctx,x,top,height,width){
  const trackHeight=(height-top-14)/renderTracks.length;
  renderTracks.forEach(({key,color},track)=>{
    const values=run.renderCounters[key],readout=el('value-'+key);
    readout.textContent=fmt(values[chosen],0);
    const ceiling=top+track*trackHeight,bottom=ceiling+trackHeight-4;
    const y=value=>bottom-value/Number(readout.dataset.max)*(trackHeight-10);
    ctx.fillStyle='#454545';ctx.fillRect(0,ceiling,width,1);
    ctx.beginPath();
    values.forEach((value,i)=>i?ctx.lineTo(x(i),y(value)):ctx.moveTo(x(i),y(value)));
    ctx.strokeStyle=color;ctx.lineWidth=1.3;ctx.stroke();
    ctx.beginPath();ctx.arc(x(chosen),y(values[chosen]),2.6,0,2*Math.PI);
    ctx.fillStyle=color;ctx.fill();
  });
}
function setRuler(ms,preview=false){
  setStackView(true);
  slowMs=Number.isFinite(ms)&&ms>0?ms:null;
  const field=el('slowMs');
  if(document.activeElement!==field||!preview)field.value=slowMs??'';
  paintChart();
  if(!preview){clearTimeout(costTimer);costTimer=null;}
  if(aggNow?.threshold===slowMs)return;
  if(!preview){updateCosts();return;}
  if(!costTimer)costTimer=setTimeout(()=>{costTimer=null;updateCosts();},100);
}
function setupRuler(canvas){
  const handle=el('rulerHandle'),field=el('slowMs');
  let original=null,offset=0;
  const localY=e=>e.clientY-canvas.getBoundingClientRect().top;
  function begin(e,withOffset){
    if(!chartView)return;
    original=slowMs;rulerCap=chartView.cap;setStackView(true);
    offset=withOffset?localY(e)-chartView.rulerY:0;
  }
  function move(e){
    if(rulerCap===null)return;
    const {plotEnd}=chartView;
    const v=(plotEnd-2-localY(e)+offset)*rulerCap/(plotEnd-17);
    setRuler(Math.round(Math.max(0,Math.min(rulerCap,v))*10)/10,true);
  }
  function end(cancel=false){
    if(rulerCap===null)return;
    rulerCap=null;setRuler(cancel?original:slowMs);
  }
  handle.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();handle.setPointerCapture(e.pointerId);handle.focus({preventScroll:true});begin(e,true);};
  handle.onpointermove=move;handle.onpointerup=()=>end();handle.onpointercancel=()=>end(true);
  handle.onkeydown=e=>{
    const step=e.shiftKey?5:1,start=slowMs??0;
    const values={ArrowUp:start+step,ArrowDown:start-step,Home:0,End:chartView.cap};
    if(Object.hasOwn(values,e.key)){e.preventDefault();setRuler(Math.max(0,Math.min(chartView.cap,values[e.key])));}
  };
  field.oninput=()=>{if(!field.validity.badInput&&field.validity.valid)setRuler(field.valueAsNumber,true);};
  field.onchange=()=>{if(field.validity.valid)setRuler(field.valueAsNumber);else field.reportValidity();};
  el('clearRuler').onclick=()=>setRuler(null);
  return {begin,move,end,near:e=>Math.abs(localY(e)-chartView.rulerY)<=7};
}
function setupChart(){
  const canvas=el('chart'),ruler=setupRuler(canvas);let down=null,startX=0,startY=0,nearLine=false,vertical=false;
  activeCategory=null;canvas.tabIndex=0;
  const categories=Object.keys(run.cpuUsage);
  const order=[...Object.keys(cpuColors).filter(k=>categories.includes(k)),...categories.filter(k=>!(k in cpuColors))];
  const stack=order.slice().reverse(),tip=document.createElement('output');
  tip.className='frameHover';tip.hidden=true;canvas.after(tip);
  function showFrameTip(e,i){
    if(!chartView || down!==null || e.pointerType==='touch'){tip.hidden=true;return;}
    const rect=canvas.getBoundingClientRect(),py=e.clientY-rect.top,px=e.clientX-rect.left;
    const frame=run.frames[i],lines=['F'+frame[0]+' · '+fmt(frame[1],2)+' ms · '+jankLabel(run.jank[i])];
    if(!run.timing && py<=chartView.plotEnd){
      const height=(chartView.plotEnd-2-py)*chartView.cap/(chartView.plotEnd-17);
      let sum=0,at=null,largest=null;
      for(const name of stack){
        const value=run.cpuUsage[name][i];
        if(value>0 && height>=sum && height<sum+value)at=name;
        if(value>0 && (largest===null || value>run.cpuUsage[largest][i]))largest=name;
        sum+=value;
      }
      if(at)lines.push('色块　'+at+'　'+fmt(run.cpuUsage[at][i],2)+' ms');
      if(largest && largest!==at)lines.push('耗时最多　'+largest+'　'+fmt(run.cpuUsage[largest][i],2)+' ms');
    }else if(run.renderCounters){
      lines.push(renderTracks.map(t=>t.label+' '+fmt(run.renderCounters[t.key][i],0)).join(' · '));
    }
    if(trackedMarker?.calls)lines.push(trackedMarker.name+' '+markerReadout(i));
    tip.textContent=lines.join('\n');tip.hidden=false;
    tip.style.left=Math.max(0,Math.min(px+12,rect.width-tip.offsetWidth))+'px';
    tip.style.top=Math.max(0,Math.min(py+15,rect.height-tip.offsetHeight))+'px';
  }
  el('categoryLegend').innerHTML=run.timing?'<div class="timingLegend"><i style="background:#71bed9"></i>整帧耗时</div><small>CPU 分类未采集</small>':order.map(name=>`<button type="button" data-category="${esc(name)}" aria-pressed="false"><i style="background:${cpuColors[name]||'#a0a0a0'}"></i><span>${esc(name)}</span><small></small></button>`).join('');
  el('categoryLegend').onclick=e=>{const btn=e.target.closest('button');if(btn){activeCategory=activeCategory===btn.dataset.category?null:btn.dataset.category;paintChart();}};
  canvas.onkeydown=e=>{if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();pick(chosen+(e.key==='ArrowRight'?1:-1));}};
  const idx=e=>{const rect=canvas.getBoundingClientRect();return Math.max(0,Math.min(run.frames.length-1,Math.round((e.clientX-rect.left-chartPad)/(rect.width-chartPad*2)*(run.frames.length-1))));};
  canvas.onpointerdown=e=>{if(e.button!==0)return;down=idx(e);startX=e.clientX;startY=e.clientY;nearLine=ruler.near(e);vertical=false;canvas.setPointerCapture(e.pointerId);};
  canvas.onpointermove=e=>{
    const i=idx(e);showFrameTip(e,i);
    if(down===null)return;
    if(nearLine&&!vertical){
      const dx=Math.abs(e.clientX-startX),dy=Math.abs(e.clientY-startY);
      if(dy>3&&dy>dx){vertical=true;ruler.begin(e,false);}else if(dx>3)nearLine=false;
    }
    if(vertical)ruler.move(e);else paintChart([down,i]);
  };
  canvas.onpointerup=e=>{if(down===null)return;const i=idx(e),a=down;down=null;if(vertical){ruler.end();vertical=false;return;}if(Math.abs(i-a)>2)setRange(a,i);else if(i<lo||i>hi){lo=0;hi=run.frames.length-1;chosen=i;setStackView(false);refresh();}else pick(i);};
  canvas.onpointercancel=()=>{down=null;if(vertical)ruler.end(true);vertical=false;paintChart();};
  canvas.onpointerleave=()=>{tip.hidden=true;};
}
function paintChart(drag=null){
  const c=el('chart');if(!c||page!=='detail')return;
  const {width:w,height:h}=c.getBoundingClientRect();if(w<40||h<1)return;
  const dpr=Math.min(2,devicePixelRatio||1),cw=Math.round(w*dpr),ch=Math.round(h*dpr);
  if(c.width!==cw||c.height!==ch){c.width=cw;c.height=ch;}
  const ctx=c.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.font='11px "Segoe UI",sans-serif';
  const frames=run.frames,n=frames.length,plotEnd=el('categoryLegend').parentElement.offsetHeight;
  const x=i=>chartPad+i/Math.max(1,n-1)*(w-2*chartPad);
  const buttons=[...el('categoryLegend').querySelectorAll('button')];
  const stack=buttons.map(b=>b.dataset.category).reverse(),sums=new Float64Array(n);
  let peak=run.stats.max;
  for(let i=0;i<n;i++){let total=0;for(const k of stack)total+=run.cpuUsage[k][i];peak=Math.max(peak,total);}
  if(trackedMarker?.values)for(const v of trackedMarker.values)peak=Math.max(peak,v);
  const unit=1000/60, cap=rulerCap??Math.max(unit*4,Math.ceil(peak/unit)*unit,slowMs??0);
  const y=v=>plotEnd-2-v/cap*(plotEnd-17);
  ctx.fillStyle='#323232';ctx.fillRect(0,0,w,plotEnd);
  for(const key of stack){
    const values=run.cpuUsage[key];ctx.beginPath();
    for(let i=n-1;i>=0;i--){if(i===n-1)ctx.moveTo(x(i),y(sums[i]));else ctx.lineTo(x(i),y(sums[i]));}
    for(let i=0;i<n;i++){sums[i]+=values[i];ctx.lineTo(x(i),y(sums[i]));}
    ctx.closePath();ctx.fillStyle=cpuColors[key]||'#999';
    ctx.globalAlpha=activeCategory&&activeCategory!==key ? .22 : .92;ctx.fill();
  }
  ctx.globalAlpha=1;
  if(run.timing)drawTimingHistory(ctx,x,y,plotEnd);
  for(const b of buttons){
    const key=b.dataset.category;b.setAttribute('aria-pressed',String(key===activeCategory));b.querySelector('small').textContent=fmt(run.cpuUsage[key][chosen],1);
    b.title=key+' · F'+frames[chosen][0]+' · '+fmt(run.cpuUsage[key][chosen],3)+' ms';
  }
  for(const fps of [60,30,15]){
    const ms=1000/fps,line=y(ms);ctx.strokeStyle=fps===run.fps?'#a6b3ae':'#747474';ctx.lineWidth=.7;
    ctx.beginPath();ctx.moveTo(0,line);ctx.lineTo(w,line);ctx.stroke();
    const caption=Math.round(ms*100)/100+' ms ('+fps+' FPS)';ctx.fillStyle='rgba(18,18,18,.84)';ctx.fillRect(2,line-13,ctx.measureText(caption).width+8,14);
    ctx.fillStyle='#e5e5e5';ctx.fillText(caption,6,line-2);
  }
  ctx.fillStyle='#252525';ctx.fillRect(0,plotEnd,w,h-plotEnd);
  if(run.renderCounters)paintCounterTracks(ctx,x,plotEnd,h,w);
  else {
    const batches=frames.map(f=>f[3]),maxBatch=Math.max(1,...batches.filter(Number.isFinite));
    const count=batches[chosen];if(!run.timing)el('batchValue').textContent=Number.isFinite(count)?fmt(count,0):'—';
    const batchY=v=>h-15-(h-plotEnd-23)*v/maxBatch;
    ctx.beginPath();let ongoing=false;
    batches.forEach((v,i)=>{if(!Number.isFinite(v)){ongoing=false;return;}if(ongoing)ctx.lineTo(x(i),batchY(v));else ctx.moveTo(x(i),batchY(v));ongoing=true;});
    ctx.strokeStyle='#96ac46';ctx.lineWidth=1.2;ctx.stroke();
  }
  const [a,b]=drag?[Math.min(...drag),Math.max(...drag)]:[lo,hi];
  if(a>0||b<n-1){ctx.fillStyle='rgba(5,8,10,.49)';ctx.fillRect(0,0,x(a),h);ctx.fillRect(x(b),0,w-x(b),h);}
  const rulerY=y(slowMs??0),handle=el('rulerHandle');
  handle.style.top=rulerY+'px';handle.classList.toggle('on',slowMs!==null);
  handle.textContent=slowMs===null?'↕ 标尺':'↕ '+slowMs+' ms';
  handle.setAttribute('aria-valuenow',String(slowMs??0));handle.setAttribute('aria-valuemax',String(cap));
  handle.setAttribute('aria-valuetext',slowMs===null?'全部有效帧':slowMs+' 毫秒');
  el('clearRuler').disabled=slowMs===null;
  let hits=0,hitMs=0;
  if(slowMs!==null){
    ctx.fillStyle='rgba(13,15,18,.28)';ctx.fillRect(0,0,w,plotEnd);
    const band=Math.max(5,(w-chartPad*2)/Math.max(1,n-1));
    for(let i=a;i<=b;i++){
      const ms=frames[i][1];if(ms<=slowMs)continue;
      hits++;hitMs+=ms;const px=x(i),py=y(ms);
      ctx.fillStyle='rgba(255,205,98,.34)';ctx.fillRect(px-band/2,py,band,plotEnd-py);
      ctx.fillStyle='#ffce66';ctx.fillRect(px-band/2,py-2,band,Math.max(3,rulerY-py+2));
      ctx.fillRect(px-band/2-2,py-2,band+4,3);
      ctx.fillRect(px-band/2-1,plotEnd-5,band+2,4);
    }
    ctx.strokeStyle='#ffd57b';ctx.lineWidth=1;ctx.setLineDash([5,3]);ctx.beginPath();ctx.moveTo(0,rulerY);ctx.lineTo(w,rulerY);ctx.stroke();ctx.setLineDash([]);
  }
  el('slowResult').textContent=slowMs===null?'':hits+' / '+(b-a+1)+' 帧 · 整帧合计 '+fmt(hitMs)+' ms';
  for(let i=0;i<n;i++)if(run.jank[i]){
    const px=x(i),py=y(frames[i][1]);ctx.fillStyle=run.jank[i]===2?'#ff78a2':'#ffbd62';ctx.beginPath();ctx.moveTo(px,py-2);ctx.lineTo(px-3,py-7);ctx.lineTo(px+3,py-7);ctx.fill();
  }
  paintMarker(ctx,x,y);
  const pos=x(chosen);ctx.fillStyle='#e6e6e6';ctx.fillRect(Math.round(pos)-1,0,2,h);
  const label='F'+frames[chosen][0]+' · '+fmt(frames[chosen][1])+' ms',labelW=ctx.measureText(label).width+10,labelX=Math.max(1,Math.min(w-labelW-1,pos+4));
  ctx.fillStyle='#151515';ctx.fillRect(labelX,1,labelW,15);ctx.fillStyle='#fafafa';ctx.fillText(label,labelX+5,12);
  ctx.fillStyle='#b9b9b9';const ticks=w<360?2:5;
  for(let j=0;j<ticks;j++){const i=Math.round((n-1)*j/(ticks-1)),s='F'+frames[i][0];ctx.fillText(s,Math.min(w-ctx.measureText(s).width-2,x(i)),h-2);}

  chartView={n,chosen,plotEnd,cap,rulerY};
}
window.addEventListener('resize',()=>{if(page==='detail'){paintChart();drawFlame();}});
function diff(){
  if(recentCaptures.length&&!historyHome){
    if(!importBaseId){
      const current=recentCaptures.find(r=>r.scene===run.scene)||recentCaptures[0];
      const base=runBy(current.scene,'flat')||runBy(current.scene,'pilot');
      if(base){importBaseId=base.id;importCurrentId=current.id;}
    }
    return importedDiff();
  }
  if(D.imported)return importedDiff();
  const cur=abBase==='legacy'?'flat':'legacy',a=runBy(diffScene,abBase),b=runBy(diffScene,cur);
  const entries=D.scenes.map(s=>{
    if(s.id==='still')return row(['静态','—','—','—','—','—','—','—',action('still-pilot','仅有试采')]);
    const x=runBy(s.id,abBase),y=runBy(s.id,cur),xs=x.stats,ys=y.stats;
    return row([`<button class="link" data-dscene="${s.id}">${diffScene===s.id?'● ':''}${s.name}</button>`,fmt(xs.p95),fmt(ys.p95),delta(xs.p95,ys.p95),delta(xs.mean,ys.mean),delta(xs.over/xs.n*100,ys.over/ys.n*100,' pp'),delta(jankStats(x).rate,jankStats(y).rate,' pp'),delta(jankStats(x).bigRate,jankStats(y).bigRate,' pp'),action(y.id,'查看采样 ↗')]);
  });
  const mods=D.modules.map((name,i)=>{const x=a.modTotals[diffThread][i],y=b.modTotals[diffThread][i];return {name,i,x,y,xa:x[0]/a.stats.n,ya:y[0]/b.stats.n};})
    .filter(o=>o.x[2]||o.y[2]).sort((x,y)=>Math.abs(y.ya-y.xa)-Math.abs(x.ya-x.xa));
  el('diff').innerHTML=`<div class="pagehead"><div><div class="kicker">条件 Diff</div><h1>同场景采样对比</h1><p>同一设备、相同包体和路线，切换地图任务后端。每侧一次录制。</p></div></div>
  <div class="box"><div class="head"><h2>按场景配对</h2><div class="controls"><label for="base">基线</label><select id="base">${opts([['legacy','Legacy'],['flat','Flat']],abBase)}</select><span>→</span><label for="current">对照</label><select id="current">${opts([['legacy','Legacy'],['flat','Flat']],cur)}</select></div></div>${table(['场景','基线 P95 ms','对照 P95 ms','Δ P95 ms','Δ 帧均 ms','Δ 超预算比例','Δ Jank 率','Δ Big Jank 率','复查'],entries)}<p class="foot">Δ 取对照减基线。pp 表示百分点。原始帧数随帧率变化，两侧按动作阶段和每帧口径对齐。</p></div>
  <div class="box"><div class="head"><div><h2>${sceneBy(diffScene).name} · 模块差值</h2><p class="note">按每帧 Self 的绝对差排序，调用量统计模块内记录到的 marker 实例。</p></div><div class="controls"><label for="dscene">场景</label><select id="dscene">${opts(D.scenes.filter(s=>s.id!=='still').map(s=>[s.id,s.name]),diffScene)}</select><label for="dt">线程</label><select id="dt">${opts(cnThread.map((g,i)=>[i,g]),diffThread)}</select></div></div>
  ${table(['模块','基线 ms/帧','对照 ms/帧','Δ ms/帧','基线调用/帧','对照调用/帧','对照明细'],mods.map(o=>row([moduleLabel(o.name),fmt(o.xa,3),fmt(o.ya,3),delta(o.xa,o.ya,'',3),fmt(o.x[1]/a.stats.n,2),fmt(o.y[1]/b.stats.n,2),action(b.id,'打开 ↗',`data-mod="${o.i}" data-thread="${diffThread}"`)])))}</div>
  <div class="two"><div class="box"><h3>本次采样条件</h3>${table(['指标',variant[abBase],variant[cur]],[row(['有效动作帧',a.stats.n,b.stats.n]),row(['有效时长 s',fmt(a.stats.sum/1000),fmt(b.stats.sum/1000)]),row(['峰值 ms',fmt(a.stats.max),fmt(b.stats.max)]),row(['超过 50 ms',a.stats.over50,b.stats.over50]),row(['起点地图数据条目',fmt(a.initialEntities,0),fmt(b.initialEntities,0)]),...['Full','Change','Delete'].map(k=>row([k+' 输入条目¹',fmt(a.counts[k].itemCount,0),fmt(b.counts[k].itemCount,0)]))])}<p class="foot">¹ 输入条目来自整份录制清单，包含收尾。两侧为在线自然负载。</p></div><div class="box"><h3>单帧证据</h3><p class="readout">点击任一侧峰值可以查看该帧的树。两份采样的帧号分别计数。</p><div class="controls">${action(a.id,variant[abBase]+' · F'+a.stats.peak+' · '+fmt(a.stats.max)+' ms',`data-frame="${a.stats.peak}"`)}　${action(b.id,variant[cur]+' · F'+b.stats.peak+' · '+fmt(b.stats.max)+' ms',`data-frame="${b.stats.peak}"`)}</div><p class="note">同批次只更换后端开关；温度、在线输入和缓存随时间变化。这里的差值描述这两份录制，跨轮稳定性仍待重复采样。</p></div></div>`;
  el('base').onchange=e=>{abBase=e.target.value;diff();};
  el('current').onchange=e=>{abBase=e.target.value==='flat'?'legacy':'flat';diff();};
  el('dscene').onchange=e=>{diffScene=e.target.value;diff();};el('dt').onchange=e=>{diffThread=+e.target.value;diff();};
}
function sources(){
  if(D.frameTiming)return timingSources();
  el('sources').innerHTML=`<div class="pagehead"><div><div class="kicker">数据与口径</div><h1>采样来源与计算方法</h1><p>${D.runs.filter(r=>r.sources.unity).length} 份 Unity Profiler 原始录制${D.runs.some(r=>r.renderCounters)?' · '+D.runs.filter(r=>r.renderCounters).length+' 份逐帧渲染计数':''} · ${D.imported?'采集目录来自本次导入清单。':'下列原始录制路径相对于采集机的性能工具工程。'}</p></div></div>
  <div class="box"><h2>录制清单</h2>${D.runs.map(r=>`<details><summary>${sceneBy(r.scene).name} · ${esc(recordLabel(r))} · ${esc(r.date)} · ${r.stats.n} 个动作帧</summary><p>包 ${esc(r.build)} · 第 ${r.round} 次独立录制 · 目标 ${r.fps} FPS · 原文件 ${r.rawFrames} 帧</p><p>${sourceLine(r)}</p><p class="path">pdata　${esc(r.sources.unity.pdata)}<br>SHA-256　${r.sources.unity.pdataHash}<br>raw　${esc(r.sources.unity.raw)}<br>SHA-256　${r.sources.unity.rawHash}<br>采样记录　${esc(r.summaryFile)}</p><p class="note">显示帧为 pdata 帧序号 + 文件偏移 + 1。${r.frameOffset!==null?'设备 frameCount = 显示帧 + '+r.frameOffset+'。':''}${r.counterSource?esc(r.counterSource)+' 的渲染计数通过同一份 raw 的阶段标记对齐到设备起始帧。':''}逐帧 Timeline 来自对应 raw，保留有样本的线程、每次调用的起点和历时。区间统计覆盖主线程和渲染线程。</p></details>`).join('')}</div>
  <div class="two"><div class="box"><h3>帧与阶段</h3><p class="readout">逐帧堆叠图取自 Unity 的 CPU Usage 图表计数器，纳秒换算为毫秒。类别与下方业务模块各有独立口径。历史 Rendering 轨显示 Batches。${D.runs.some(r=>r.renderCounters)?'本次三个压测场景均显示 Draw Calls 与三角形数，两条曲线各用自己的纵轴。':''}Timeline 按原始帧起点对齐相邻帧。帧长取自 pdata，${D.imported?'动作范围取自清单中每段的起止显示帧，首尾均计入；统计要求主线程有 PlayerLoop 且帧长大于零。':'动作用设备阶段 marker 划分。本次滑屏与缩放各取三个往返，历史缩放取两个往返。剔除准备、复位、收尾，以及缺少 PlayerLoop 的帧。静态严格匹配 still 标记。'}</p><p class="readout">Jank 沿用项目的 Unity 分析口径：本帧时长达到同份录制前 3 帧均值的 2 倍计为卡顿，达到 3 倍计为 Big Jank。总 Jank 率含 Big Jank，分母为所选区间全部有效帧；原录制历史不足 3 帧时不标记，框选后保留逐帧原判定。分位数取排序后向上取整的秩。超预算按帧长严格大于 1000 / 目标 FPS 计算，轻微超线也会计入。另列超过 50 ms 的帧数。FPS 为有效帧数除以帧长之和，反映采样帧节奏。</p></div>
  <div class="box"><h3>线程与业务分组</h3><p class="readout">主线程取 PlayerLoop 子树，渲染线程取该线程所有根。节点 Self 为 Total 减直接子项 Total，负值截到零。模块按原始 marker 名称和最近可识别的父路径归类，每个节点只归一组；等待相关的调用归入 Wait / Idle，未匹配的调用归入 Other。</p><p class="readout">占比的分母为当前线程、当前区间的 Self 合计。Total 含子项；并行线程各自计时。Unity marker 的历时包含调度影响，详细的原生栈和系统调度可分别由 Simpleperf、Perfetto 补充。</p></div></div>
  <div class="box"><h3>追加其他数据源</h3><p class="readout">清单按场景、实现、录制轮次保存各数据源。Simpleperf 提供所选采样事件的线程与符号栈占比，Perfetto 提供线程运行、就绪和阻塞区间。同次采样有共同时间锚点并核验误差后可逐帧关联；独立录制按阶段对照。${D.runs.every(r=>r.sources.unity&&Object.keys(r.sources).length===1)?`本报告的 ${D.runs.length} 份记录仅使用 Unity。`:'各项数据源列于上方录制清单。'}</p></div>`;
}
document.addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.hasAttribute('data-history-home')||b.hasAttribute('data-current-home')){historyHome=b.hasAttribute('data-history-home');nav('home');return;}
  if(b.dataset.view||b.dataset.goto){nav(b.dataset.view||b.dataset.goto);return;}
  if(b.dataset.open){openRun(b.dataset.open,b.dataset.frame?+b.dataset.frame:null,b.dataset.mod===undefined?null:+b.dataset.mod,+(b.dataset.thread||0));if(b.dataset.frame)el('frameBox').scrollIntoView({block:'start'});else if(b.dataset.mod!==undefined)el('modules').parentElement.scrollIntoView({block:'start'});return;}
  if(b.dataset.trackMarker!==undefined){const label=run.markerNames[run.dict[Number(b.dataset.trackMarker)][1]];trackMarker(label,D.threads[thread]);return;}
  if(b.dataset.costSort){setCostSort(b.dataset.costSort);return;}
  if(b.dataset.module!==undefined){
    const m=+b.dataset.module;
    if(search.trim()){if(collapsedMatches.has(m))collapsedMatches.delete(m);else collapsedMatches.add(m);}
    else mod=mod===m?null:m;
    markerLimit=20;drawModules();return;
  }
  if(b.dataset.more!==undefined){mod=+b.dataset.more;markerLimit+=50;drawModules();return;}
  if(b.dataset.node!==undefined){const id=+b.dataset.node;if(treeOpen.has(id))treeOpen.delete(id);else treeOpen.add(id);drawFrame();return;}
  if(b.dataset.dscene){diffScene=b.dataset.dscene;diff();}
});
document.querySelector('.bar .device').textContent=[...new Set(D.runs.map(r=>r.device).filter(Boolean))].join(' / ');
if(D.collectionReport){
  document.title=sceneBy(run.scene).name+' · '+run.variant+' · 采集报告';
  if(/^https?:$/.test(location.protocol) && /\/capture-reports\/[a-f0-9]{24}\/report\.html$/.test(location.pathname)){
    fetch('summary.json',{cache:'no-store'}).then(response=>response.ok?response.json():null).then(summary=>{
      if(typeof summary?.title!=='string' || !summary.title.trim())return;
      captureTitle=summary.title;
      document.title=captureTitle+' · 采集报告';
      const heading=document.querySelector('#detail .pagehead h1');
      if(heading)heading.textContent=captureTitle;
      const crumb=document.getElementById('crumbReport');
      if(crumb)crumb.textContent=captureTitle;
    }).catch(()=>{ /* 独立报告可以只使用内嵌的场景名称。 */ });
  }
  el('nav').querySelector('[data-view="diff"]').hidden=true;
}
chosen=run.frames.findIndex(f=>f[0]===run.stats.peak);nav(D.frameTiming||D.collectionReport?'detail':'home');
