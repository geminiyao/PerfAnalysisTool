'use strict';
function captureLabel(r){
  if(!D.imported)return r.date+' · '+(r.requireRenderCounters?'压测':variant[r.variant]);
  if(r.timing)return r.variant+' · 第 '+r.round+' 轮';
  return r.captureId+' · '+r.variant+' · 第 '+r.round+' 轮';
}
function importedHome(){
  const rows=D.runs.map(r=>{
    const st=r.stats,j=jankStats(r);
    return row([action(r.id,esc(sceneBy(r.scene).name)+' ↗')+'<span class="sub">'+esc(captureLabel(r))+'</span>',
      esc(r.device),esc(r.build),esc(r.date),st.n,fmt(st.mean),fmt(st.p95),jankCell(r,j),jankCell(r,j,2),
      action(r.id,'F'+st.peak+' · '+fmt(st.max)+' ms',`data-frame="${st.peak}"`)]);
  });
  const slowest=D.runs.reduce((a,b)=>a.stats.p95>=b.stats.p95?a:b);
  const frames=D.runs.reduce((n,r)=>n+r.stats.n,0),elapsed=D.runs.reduce((n,r)=>n+r.stats.sum,0);
  el('home').innerHTML=`<div class="pagehead"><h1>地图性能报告</h1></div>
    <div class="panels">${fpsCard(frames,elapsed)}${card(D.runs.length===1?'P95 帧耗时':'录制中最高 P95',fmt(slowest.stats.p95),'ms',sceneBy(slowest.scene).name,'pulse')}${card('有效动作帧',fmt(frames,0),'帧','有效采样 '+fmt(elapsed/1000,2)+' 秒','frames')}${card('覆盖场景',D.scenes.length,'项',D.runs.length+' 份录制','layers')}</div>
    <div class="box"><h2>采集摘要</h2>${table(['场景 / 录制','设备','包版本','日期','有效帧','帧均 ms','P95 ms','Jank 率','Big Jank 率','最慢帧'],rows)}</div>`;
}

let importBaseId='',importCurrentId='';
function importedDiff(){
  const candidates=D.runs.filter(r=>D.runs.some(x=>x!==r&&x.scene===r.scene));
  if(!candidates.length){el('diff').innerHTML='<div class="box"><h2>同场景录制对比</h2><p>当前每个场景只有一份录制。一起导入同场景的基线和对照清单后即可查看差值。</p></div>';return;}
  const a=candidates.find(r=>r.id===importBaseId)||candidates[0],peers=candidates.filter(r=>r.id!==a.id&&r.scene===a.scene);
  const b=peers.find(r=>r.id===importCurrentId)||peers[0];
  const conditions=r=>[captureLabel(r),r.device,r.build,r.fps+' FPS',r.motion||sceneBy(r.scene).motion].filter(Boolean).map(esc).join(' · ');
  const options=rs=>rs.map(r=>[r.id,sceneBy(r.scene).name+' · '+captureLabel(r)]);
  const metrics=[['帧均 ms',a.stats.mean,b.stats.mean],['P95 ms',a.stats.p95,b.stats.p95],['峰值 ms',a.stats.max,b.stats.max],['Jank 率 %',jankStats(a).rate,jankStats(b).rate,' pp'],['Big Jank 率 %',jankStats(a).bigRate,jankStats(b).bigRate,' pp']];
  const mods=D.modules.map((name,i)=>({name,i,a:a.modTotals[diffThread][i],b:b.modTotals[diffThread][i]})).filter(v=>v.a[2]||v.b[2]);
  mods.sort((x,y)=>Math.abs(y.b[0]/b.stats.n-y.a[0]/a.stats.n)-Math.abs(x.b[0]/b.stats.n-x.a[0]/a.stats.n));
  el('diff').innerHTML=`<h1>同场景录制对比</h1><div class="box"><div class="controls"><label for="base">基线</label><select id="base">${opts(options(candidates),a.id)}</select><label for="current">对照</label><select id="current">${opts(options(peers),b.id)}</select></div><p>基线　${conditions(a)}　·　${a.stats.n} 帧</p><p>对照　${conditions(b)}　·　${b.stats.n} 帧</p>
  ${table(['指标','基线','对照','对照 − 基线'],metrics.map(([k,x,y,unit])=>row([k,fmt(x),fmt(y),delta(x,y,unit||'')])) )}</div>
  <div class="box"><div class="head"><h2>模块耗时</h2><select id="dt" aria-label="统计线程">${opts(cnThread.map((n,i)=>[i,n]),diffThread)}</select></div>
  ${table(['模块','基线 ms/帧','对照 ms/帧','Δ ms/帧','对照明细'],mods.map(v=>row([moduleLabel(v.name),fmt(v.a[0]/a.stats.n,3),fmt(v.b[0]/b.stats.n,3),delta(v.a[0]/a.stats.n,v.b[0]/b.stats.n,'',3),action(b.id,'打开 ↗',`data-mod="${v.i}" data-thread="${diffThread}"`)])))}</div>`;
  el('base').onchange=e=>{importBaseId=e.target.value;importedDiff();};
  el('current').onchange=e=>{importCurrentId=e.target.value;importedDiff();};
  el('dt').onchange=e=>{diffThread=Number(e.target.value);importedDiff();};
}
