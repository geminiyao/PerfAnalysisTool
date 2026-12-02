'use strict';

function timingHome(){
  const scene=sceneBy(run.scene),s=run.stats,j=jankStats(run),name=scene.name+'压测报告';
  const rest=s.n>1?(s.sum-s.max)/(s.n-1):null;
  el('home').innerHTML=`<div class="hero"><div><h1>${esc(name)}</h1><p>${esc(scene.motion)}<br>${esc(run.date)} · ${esc(run.device)} · 包 ${esc(run.build)} · 目标 ${run.fps} FPS</p></div><button data-goto="detail">查看场景详情 →</button></div>
    <div class="panels">${fpsCard(s.n,s.sum)}${card('P95 帧耗时',fmt(s.p95),'ms','目标帧预算 '+fmt(1000/run.fps)+' ms','pulse')}${card('最慢帧',fmt(s.max),'ms','设备帧 F'+s.peak,'peak')}${card('Jank 率',fmt(j.rate),'%',j.all+' 帧 Jank，含 '+j.big+' 帧 Big Jank','pulse',j.all?'jankMetric':'')}</div>
    <div class="box"><h2>采集摘要</h2>${table(['采样','设备帧范围','有效帧','时长 s','帧均 ms','超预算比例','最慢帧'],[row([
      action(run.id,esc(scene.name)+' ↗')+'<span class="sub">1 次连续录制</span>','F'+run.frames[0][0]+'–F'+run.frames.at(-1)[0],s.n,fmt(s.sum/1000),fmt(s.mean),
      `<span style="--module-color:#2876d4">${shareBar(s.over,s.n)}</span>`,action(run.id,'F'+s.peak+' · '+fmt(s.max)+' ms',`data-frame="${s.peak}"`)])])}</div>
    <div class="two"><div class="box"><h3>帧预算达成情况</h3><p class="readout">${s.over} / ${s.n} 帧超过 ${fmt(1000/run.fps)} ms。${rest===null?'':'扣除最慢一帧，余下 '+(s.n-1)+' 帧平均 '+fmt(rest)+' ms，折合 '+fmt(1000/rest,1)+' FPS。'}</p></div><div class="box"><h3>超过 50 ms 的帧</h3><p class="readout">全程 ${s.over50} 帧超过 50 ms。</p><button class="link" data-timing-slow>打开慢帧标尺 →</button></div></div>`;
}

function configureTimingDetail(){
  document.title=sceneBy(run.scene).name+'压测报告 · '+run.date;
  const box=el('frameBox');
  const summary=document.createElement('p');summary.className='note';
  summary.textContent='本次采样共 '+run.frames.length+' 个连续帧，时长 '+fmt(run.stats.sum/1000)+' 秒。';
  el('rangeMetrics').closest('.rangeBox').append(summary);
  box.querySelector('.cpuLegend strong').textContent='Frame Time';
  box.querySelector('.batchLegend small').innerHTML='Batches <b id="batchValue">未采集</b>';
  el('chart').setAttribute('aria-label','整次采样的逐帧耗时，可选帧、拖选区间和调整慢帧标尺');
  if(['pan-normal','pan'].includes(run.scene)){
    el('phase').hidden=true;el('detail').querySelector('label[for="phase"]').hidden=true;
  }
  el('treeDetails').hidden=true;
  el('rangeTab').hidden=true;
  const detailBox=el('modules').closest('.box');
  detailBox.querySelector('.note').textContent='本次未采集模块 Self 耗时。下表列出当前区间内符合标尺的设备帧。';
  const input=el('search');input.placeholder='搜索设备帧号';input.setAttribute('aria-label',input.placeholder);
  input.oninput=()=>{search=input.value;markerLimit=20;drawTimingRows();};
}

function drawTimingHistory(ctx,x,y,plotEnd){
  const frames=run.frames;
  ctx.beginPath();ctx.moveTo(x(0),plotEnd-2);
  for(let i=0;i<frames.length;i++)ctx.lineTo(x(i),y(frames[i][1]));
  ctx.lineTo(x(frames.length-1),plotEnd-2);ctx.closePath();ctx.fillStyle='#337d9788';ctx.fill();
  ctx.beginPath();frames.forEach((f,i)=>{if(i)ctx.lineTo(x(i),y(f[1]));else ctx.moveTo(x(i),y(f[1]));});
  ctx.strokeStyle='#71bed9';ctx.lineWidth=1.4;ctx.stroke();
}

function showTimingFrame(){
  const f=run.frames[chosen],prev=chosen>=3?run.frames.slice(chosen-3,chosen).reduce((s,x)=>s+x[1],0)/3:null;
  el('timelineHost').innerHTML=`<p class="ft-status">线程 Timeline 未采集。本次只有整帧间隔，无法展开 Main Thread 和 Render Thread 的调用。</p><p class="ft-detail">设备帧 ${f[0]-1} → ${f[0]} · ${fmt(f[1])} ms · 距采集起点 ${fmt(run.startsMs[chosen]/1000,3)} s${prev===null?'':' · 前 3 帧均值 '+fmt(prev)+' ms，当前为 '+fmt(f[1]/prev)+' 倍'}</p>`;
}
function updateTimingCosts(){
  const indices=[];
  let frameMs=0;
  for(let i=lo;i<=hi;i++){
    const ms=run.frames[i][1];
    if(slowMs!==null&&ms<=slowMs)continue;
    indices.push(i);frameMs+=ms;
  }
  indices.sort((a,b)=>run.frames[b][1]-run.frames[a][1]||a-b);
  aggNow={indices,n:indices.length,frameMs,threshold:slowMs};
  drawTimingRows();
}
function drawTimingRows(){
  if(!aggNow?.indices)return;
  const term=search.trim().toUpperCase(),matches=aggNow.indices.filter(i=>!term||('F'+run.frames[i][0]).includes(term));
  const rows=matches.slice(0,markerLimit).map(i=>{
    const [num,ms]=run.frames[i];
    return row([`<button class="link" data-timing-frame="${i}">${num-1} → ${num}</button>`,fmt(ms),fmt(run.startsMs[i]/1000,3),jankLabel(run.jank[i])]);
  });
  el('modules').innerHTML=`<h3>逐帧耗时明细</h3><p class="note">${aggNow.n} / ${hi-lo+1} 帧 · 整帧合计 ${fmt(aggNow.frameMs)} ms</p>`+
    (rows.length?table(['设备帧区间','帧耗时 ms','距采集起点 s','Jank 判定'],rows):'<p class="empty">'+(aggNow.n?'没有匹配的设备帧。':'当前区间没有帧高于标尺。')+'</p>')+
    (matches.length>markerLimit?`<button data-timing-more>显示更多（${markerLimit} / ${matches.length}）</button>`:'');
}

function timingSources(){
  el('sources').innerHTML=`<div class="pagehead"><div><div class="kicker">数据与口径</div><h1>采样来源与计算方法</h1><p>${esc(run.captureId)} · ${esc(run.device)} · 包 ${esc(run.build)}</p></div></div>
    <div class="box"><h2>原始采样</h2>${table(['文件','SHA-256'],run.timing.files.map(f=>row([`<a download="${esc(f.name)}" href="data:application/octet-stream;base64,${f.base64}">${esc(f.name)} ↓</a>`,`<span class="path">${esc(f.sha256)}</span>`])))}</div>
    <div class="two"><div class="box"><h3>帧长与卡顿</h3><p class="readout">帧长取游戏 unscaledDeltaTime，帧号是间隔结束时的设备帧。平均 FPS 为帧数除以采样秒数。P95 取排序后第 ⌈0.95 × 帧数⌉ 个值。</p><p class="readout">达到之前连续 3 帧均值的 2 倍计为 Jank，达到 3 倍计为 Big Jank。Jank 率含 Big Jank，分母为区间全部帧。前 3 帧历史不足，跨路线标记保留连续历史。</p></div>
    <div class="box"><h3>采样范围</h3><p class="readout">采集 ID 对应一次连续录制。路线标记保存在 meta.json 中。慢帧标尺按实际帧长筛选。</p><p class="readout">线程 Timeline、CPU 分类、模块 Self 和函数调用栈火焰图需要同次 Unity CPU Profiler 录制。</p></div></div>`;
}
document.addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.hasAttribute('data-timing-slow')){openRun(run.id);setRuler(50);el('frameBox').scrollIntoView();}
  if(b.hasAttribute('data-timing-more')){markerLimit+=50;drawTimingRows();}
  if(b.dataset.timingFrame!==undefined)pick(+b.dataset.timingFrame,true);
});
