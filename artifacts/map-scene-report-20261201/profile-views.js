'use strict';

function jankStats(record, first=0, last=record.frames.length-1) {
  let all=0, big=0;
  const n=last-first+1;
  for(let i=first;i<=last;i++) {
    if(record.jank[i]>=1) all++;
    if(record.jank[i]===2) big++;
  }
  return {n,all,big,rate:100*all/n,bigRate:100*big/n};
}
function jankCell(record, stats, level=1){
  const count=level===2?stats.big:stats.all, rate=level===2?stats.bigRate:stats.rate;
  let label=fmt(rate,2)+'%';
  if(count){
    const index=record.jank.findIndex(v=>v>=level),frame=record.frames[index][0];
    label=action(record.id,label,`data-frame="${frame}" title="查看首个匹配帧 F${frame}"`);
  }
  return label+'<span class="sub">'+count+' / '+stats.n+' 帧</span>';
}
const jankLabel=level=>level===null?'Jank 判定历史不足 3 帧':['未触发 Jank','Jank','Big Jank'][level];

const moduleColors=new Map([
  ['Rendering','#2876d4'], ['Map','#15906f'], ['GC','#c74778'], ['Wait / Idle','#79739a'],
  ['Lua','#1688a9'], ['Asset Loading / Streaming','#db742f'], ['UI / HUD','#8257c4'],
  ['Physics / Animation / Particles','#bd8c22'], ['Network','#3d63a5'], ['ECS / Jobs','#358581']
]);
const moduleColor=name=>moduleColors.get(name)||'#8291a6';
function moduleLabel(name){
  return `<span class="moduleLabel"><i aria-hidden="true" style="background:${moduleColor(name)}"></i>${esc(name)}</span>`;
}
function shareBar(value,total){
  if(!total)return '—';
  const width=Math.min(100,Math.max(0,100*value/total));
  return `<span class="shareCell"><span class="shareTrack" aria-hidden="true"><i style="width:${width}%"></i></span><span>${percent(value,total)}</span></span>`;
}

const collapsedMatches=new Set();
let costSort='self',costDescending=true;
function setCostSort(key){
  costDescending=key===costSort?!costDescending:true;costSort=key;drawModules();
}
function drawModules() {
  if(!aggNow)return;
  const {mods,n,sums}=aggNow, sum=mods.reduce((v,m)=>v+m[0],0);
  if(!n){el('modules').innerHTML='<p class="empty">当前区间没有帧高于标尺。</p>';return;}
  const term=search.trim().toLowerCase(), groups=mods.map(()=>[]);
  for(const [id,values] of sums) {
    const group=run.dict[id][2];
    if(term && !pathOf(run,id).toLowerCase().includes(term) && !D.modules[group].toLowerCase().includes(term))continue;
    groups[group].push([id,values]);
  }
  const {restN,restModules,restTotals}=aggNow;
  const sort=costSort==='delta'&&!restN?'total':costSort;
  const direction=costDescending?-1:1;
  const moduleValue=m=>sort==='self'?mods[m][0]/n:mods[m][3]/n-(sort==='delta'?restModules[m]/restN:0);
  const pathValue=([id,v])=>sort==='self'?v[0]/n:v[1]/n-(sort==='delta'?restTotals[id]/restN:0);
  const heading=(key,title)=>`<button class="sortCost" data-cost-sort="${key}" aria-label="按 ${title} 排序">${title}${sort===key?(costDescending?' ↓':' ↑'):''}</button>`;
  const difference=(selected,rest)=>{const change=selected/n-rest/restN;return (change>0?'+':'')+fmt(change,3);};
  const rows=[];
  for(const m of mods.map((_,i)=>i).sort((a,b)=>direction*(moduleValue(a)-moduleValue(b))||a-b)) {
    const children=groups[m], [self,,hits,total,entries]=mods[m];
    if(!children.length)continue;
    const expanded=term?!collapsedMatches.has(m):m===mod;
    const name=D.modules[m], color=moduleColor(name);
    rows.push(`<tr class="moduleRow" style="--module-color:${color}"><td><button class="link" data-module="${m}" aria-expanded="${expanded}"><span class="chevron" aria-hidden="true"></span>${moduleLabel(name)}</button><span class="sub">${children.length} 条${term?'匹配':''}调用路径</span></td><td>${shareBar(self,sum)}</td><td>${fmt(self/n,3)}</td><td title="同模块最外层调用，含子模块">${fmt(total/n,3)}</td>${restN?'<td>'+difference(total,restModules[m])+'</td>':''}<td title="模块入口调用次数">${fmt(entries/n)}</td><td>${fmt(total/entries,3)}</td><td>${hits}</td></tr>`);
    if(!expanded)continue;
    children.sort((a,b)=>direction*(pathValue(a)-pathValue(b))||b[1][1]-a[1][1]||a[0]-b[0]);
    for(const [id,[own,total,count,frames]] of children.slice(0,markerLimit)) {
      const name=run.markerNames[run.dict[id][1]];
      rows.push(`<tr class="markerRow" style="--module-color:${color}" data-parent="${m}"><td><details><summary>${esc(name)}</summary><div class="path">${esc(pathOf(run,id))}</div></details><button class="trackAction" data-track-marker="${id}" title="在逐帧图高亮本线程的同名 marker">高亮同名帧</button></td><td>${shareBar(own,sum)}</td><td>${fmt(own/n,3)}</td><td>${fmt(total/n,3)}</td>${restN?'<td>'+difference(total,restTotals[id])+'</td>':''}<td>${fmt(count/n)}</td><td>${fmt(total/count,3)}</td><td>${frames}</td></tr>`);
    }
    if(children.length>markerLimit)rows.push(`<tr><td colspan="${restN?8:7}" class="more"><button data-more="${m}">显示更多（${markerLimit} / ${children.length}）</button></td></tr>`);
  }
  el('modules').innerHTML=rows.length?table(['模块 / marker','Self 占比',heading('self','Self ms/帧'),heading('total','Total ms/帧'),...(restN?[heading('delta','Δ Total ms/帧')]:[]),'调用/帧','Total ms/次','命中帧'],rows):'<p class="empty">当前区间没有匹配的调用路径。</p>';
}

let flameRoot=null, flameFocus=null, flameRevision=0;
function setStackView(range){
  if(run.timing||el('rangeStack').hidden===!range)return;
  el('rangeStack').hidden=!range;el('timelineHost').hidden=range;
  el('flameCaption').hidden=!range;el('frameHead').hidden=range;
  for(const [id,selected] of [['singleTab',!range],['rangeTab',range]]){
    el(id).setAttribute('aria-selected',String(selected));el(id).tabIndex=selected?0:-1;
  }
  if(range)drawFlame();else hideFlameTip();
}
function hideFlameTip(){
  const tip=document.getElementById('flameTip');if(tip)tip.hidden=true;
}
window.addEventListener('scroll',hideFlameTip,true);
window.addEventListener('keydown',e=>{if(e.key==='Escape')hideFlameTip();});
function resetFlame(){
  hideFlameTip();
  flameRoot=flameFocus=null;
  const canvas=document.getElementById('flame');
  if(!canvas)return;
  canvas.height=1; canvas.style.height='1px';delete canvas.dataset.ready;
  el('flameCaption').textContent='正在汇总所选区间…';el('flameReadout').textContent='';
}
function buildFlame(){
  if(!aggNow)return;
  const {sums,n}=aggNow;
  const root={name:cnThread[thread],parent:null,total:0,children:new Map()};
  const paths=new Map();
  for(const [id,[self,total,,hits,,peak]] of sums){
    const name=run.markerNames[run.dict[id][1]];
    paths.set(id,{id,name,marker:true,total:total/n,self:self/n,hits,peak,children:new Map()});
  }
  for(const [id,node] of paths){
    const parentId=run.dict[id][0];
    node.parent=parentId<0?root:paths.get(parentId);
    node.parent.children.set(id,node);
    if(parentId<0)root.total+=node.total;
  }
  const next=paths.get(flameFocus?.id)??root;
  flameRevision++;flameRoot=root;focusFlame(next);
  timelineWrapper?.refreshStats?.();
}
function focusFlame(node){
  if(!node)return;
  if(node.id!==flameFocus?.id)el('flame').parentNode.scrollTop=0;
  flameFocus=node;drawFlame();
}
let timelineTarget=null;
function jumpToPathPeak(){
  if(!flameFocus?.marker)return;
  const node=flameFocus,names=[];
  for(let p=node;p.marker;p=p.parent)names.unshift(p.name);
  timelineTarget={run:run.id,frame:run.frames[node.peak][0],thread,name:node.name,path:names.join(' → ')};
  releaseTimeline();pick(node.peak);
}
function flamePath(node){
  const parts=[];for(let item=node;item;item=item.parent)parts.unshift(item.name);
  return parts.join(' › ');
}
function drawFlame(){
  if(!flameFocus||!aggNow||page!=='detail')return;
  hideFlameTip();
  const c=el('flame');
  const {threshold,n,frameMs,restN,restFrameMs}=aggNow;
  const range='F'+run.frames[lo][0]+'–F'+run.frames[hi][0];
  const scope=threshold===null?n+' 帧':'帧耗时 > '+threshold+' ms · 命中 '+n+' / '+(hi-lo+1)+' 帧';
  el('flameCaption').textContent=range+' · '+scope+(n?' · 整帧均值 '+fmt(frameMs/n,3)+' ms/帧':'')+
    (restN?' · 其余 '+restN+' 帧均值 '+fmt(restFrameMs/restN,3)+' ms/帧':'');
  c.dataset.ready='true';c.dataset.focus=flameFocus.name;
  c.parentNode.hidden=!flameRoot.total;
  el('flameUp').disabled=!flameFocus.parent;el('flameReset').disabled=flameFocus===flameRoot;
  el('flamePeak').disabled=!flameFocus.marker;
  if(!flameRoot.total){
    c.height=1;c.style.height='1px';c.onclick=c.onpointermove=c.onpointerleave=null;
    el('flameReadout').textContent=n?'这些帧中没有当前线程的耗时样本。':'当前区间没有帧高于标尺。降低或清除标尺即可查看调用栈。';return;
  }
  const width=Math.floor(c.parentNode.clientWidth);
  if(!width)return;
  const rects=[],rowH=22;let depth=0;
  function layout(node,x,w,d){
    if(w<.8)return;
    rects.push({node,x,w,d});depth=Math.max(depth,d);
    let next=x;
    const children=[...node.children.values()].sort((a,b)=>b.total-a.total);
    // Unity rounds marker durations independently. Keep child rectangles inside their parent.
    const span=Math.max(node.total,children.reduce((sum,child)=>sum+child.total,0));
    for(const child of children){
      if(!child.total)continue;
      const size=w*child.total/span;
      layout(child,next,size,d+1);next+=size;
    }
  }
  layout(flameFocus,0,width,0);
  const height=(depth+1)*rowH,scale=Math.min(devicePixelRatio||1,2);
  c.style.height=height+'px';c.width=width*scale;c.height=height*scale;
  const ctx=c.getContext('2d');ctx.scale(scale,scale);
  ctx.font='12px "Segoe UI","Microsoft YaHei",sans-serif';
  for(const r of rects){
    const {node,x,w,d}=r,y=d*rowH;
    const category=node.marker?run.markerCategories?.[run.dict[node.id][1]]:null;
    ctx.fillStyle=node.marker?FrameTimeline.markerColor(category,node.name):'#454b50';
    ctx.fillRect(x,y,Math.max(.65,w-1),rowH-1);
    if(w<=32)continue;
    ctx.fillStyle='#f0f4f6';
    let nameWidth=w-7;
    if(w>=135){
      const value=fmt(node.total,2)+' ms/帧',valueWidth=ctx.measureText(value).width;
      ctx.fillText(value,x+w-valueWidth-6,y+15);nameWidth-=valueWidth+9;
    }
    ctx.save();ctx.beginPath();ctx.rect(x+3,y,nameWidth,rowH-1);ctx.clip();
    ctx.fillText(node.name,x+5,y+15);ctx.restore();
  }
  function meanLabel(node){
    if(!node.marker)return '线程内已记录耗时 '+fmt(node.total,3)+' ms/帧';
    let label='Total '+fmt(node.total,3)+' ms/帧 · Self '+fmt(node.self,3)+' ms/帧';
    if(restN){
      const rest=aggNow.restTotals[node.id]/restN,change=node.total-rest;
      label+=' · 其余帧 Total '+fmt(rest,3)+' ms/帧 · 差值 '+(change>0?'+':'')+fmt(change,3)+' ms/帧';
    }
    return label;
  }
  function coverage(node){
    return (node.marker?'出现 '+node.hits+' / '+n+' 帧 · ':'')+'线程占比 '+percent(node.total,flameRoot.total);
  }
  const describe=node=>flamePath(node)+'　·　'+meanLabel(node)+'　·　'+coverage(node);
  const readout=el('flameReadout');readout.textContent=describe(flameFocus);
  const tip=el('flameTip');let previousNode=null;
  function hit(event){
    const b=c.getBoundingClientRect(),x=(event.clientX-b.left)*width/b.width;
    const level=Math.floor((event.clientY-b.top)*height/b.height/rowH);
    return rects.find(r=>r.d===level&&x>=r.x&&x<r.x+r.w)?.node;
  }
  c.onpointermove=e=>{
    const node=hit(e);c.style.cursor=node?'pointer':'default';
    if(!node){tip.hidden=true;previousNode=null;readout.textContent=describe(flameFocus);return;}
    if(node!==previousNode||tip.hidden){
      previousNode=node;readout.textContent=describe(node);
      tip.innerHTML='<strong>'+esc(node.name)+'</strong><span>'+meanLabel(node)+'</span><span>'+coverage(node)+'</span><span class="tipPath">'+esc(flamePath(node))+'</span>';
    }
    tip.hidden=false;
    const w=tip.offsetWidth,h=tip.offsetHeight;
    tip.style.left=Math.max(4,Math.min(e.clientX+14+w<=innerWidth?e.clientX+14:e.clientX-w-12,innerWidth-w-4))+'px';
    tip.style.top=Math.max(4,Math.min(e.clientY+14+h<=innerHeight?e.clientY+14:e.clientY-h-12,innerHeight-h-4))+'px';
  };
  c.onpointerleave=()=>{tip.hidden=true;previousNode=null;readout.textContent=describe(flameFocus);};
  c.onclick=e=>{
    const node=hit(e);if(!node)return;
    focusFlame(node);
    if(node.marker)trackMarker(node.name,D.threads[thread]);
  };
}

const timelineBlocks=new Map(), timelineLoads=new Map();
window.acceptMapTimeline=(key,block)=>{
  timelineBlocks.set(key,block);
  if(timelineBlocks.size>4)timelineBlocks.delete(timelineBlocks.keys().next().value);
  timelineLoads.get(key)?.accept(block);
};
function timelineBlock(key){
  if(timelineBlocks.has(key))return Promise.resolve(timelineBlocks.get(key));
  if(timelineLoads.has(key))return timelineLoads.get(key).promise;
  const script=document.createElement('script');let accept,reject;
  const promise=new Promise((resolve,fail)=>{accept=resolve;reject=fail;});
  timelineLoads.set(key,{promise,accept});
  script.src='timeline/'+key+'.js';
  function done(){timelineLoads.delete(key);script.remove();}
  script.onload=()=>{if(!timelineBlocks.has(key))reject(Error('数据块未注册'));done();};
  script.onerror=()=>{reject(Error('数据块读取失败'));done();};
  document.head.appendChild(script);return promise;
}
let timelineSelection='', timelineTicket=0, timelineWrapper=null, timelineRun='', timelineThread=-1;
const timelinePaths=new WeakMap();
function timelinePathStats(track,names,i){
  let paths=timelinePaths.get(track);
  if(!paths){
    const root={children:new Map()};paths=[];
    for(const row of track.rows){
      const parent=paths[row.parent]??root,label=names[row.id];
      let path=parent.children.get(label);
      if(!path){path={label,parent,children:new Map(),total:0,calls:0};parent.children.set(label,path);}
      path.total+=row.duration;path.calls++;paths.push(path);
    }
    timelinePaths.set(track,paths);
  }
  const path=paths[i],parts=[];
  for(let p=path;p.parent;p=p.parent)parts.unshift(p.label);
  const current='本帧同路径 '+path.calls+' 次 / '+fmt(path.total,3)+' ms';
  if(track.name!==D.threads[thread]||!track.key.startsWith('1:')||(thread===0&&parts[0]!=='PlayerLoop'))return current+' · 此路径无区间统计';
  if(!aggNow||!flameRoot)return current+' · 正在统计区间均值';
  if(!aggNow.n)return current+' · 筛选未命中帧';
  if(path.revision!==flameRevision){
    let nodes=[flameRoot];
    for(const label of parts){
      nodes=nodes.flatMap(node=>[...node.children.values()].filter(child=>child.name===label));
      if(!nodes.length)break;
    }
    path.revision=flameRevision;path.mean=nodes.reduce((sum,node)=>sum+node.total,0);
  }
  return current+' · 筛选帧均 '+fmt(path.mean,3)+' ms/帧（'+aggNow.n+' 帧）';
}
function releaseTimeline(){
  timelineTicket++;timelineSelection='';timelineRun='';timelineThread=-1;
  timelineWrapper?.release?.();timelineWrapper?.remove();timelineWrapper=null;
}
function showTimeline(){
  const r=run,f=r.frames[chosen][0],key=r.id+'/'+f+'/'+thread,host=el('timelineHost');
  if(timelineSelection===key && timelineWrapper?.parentElement===host)return;
  const previous=timelineWrapper?.querySelector('[data-ctl=thread]')?.selectedOptions[0]?.textContent;
  const target=timelineTarget?.run===r.id&&timelineTarget.frame===f&&timelineTarget.thread===thread?timelineTarget:null;
  timelineTarget=null;
  const requested=target?D.threads[thread]:trackedMarker?.trackKey||(timelineRun===r.id && timelineThread===thread && previous?previous.replace(' / ','.'):D.threads[thread]);
  releaseTimeline();timelineSelection=key;timelineRun=r.id;timelineThread=thread;
  const ticket=timelineTicket,wrap=document.createElement('div');timelineWrapper=wrap;
  wrap.dataset.frame=f;wrap.innerHTML=FrameTimeline.html();host.replaceChildren(wrap);
  const index=chosen;
  const payload=i=>timelineBlock(r.id+'-'+Math.floor(i/D.timelineBlockSize)).then(block=>{
    const num=r.frames[i][0];if(!block[num])throw Error('找不到 F'+num);return block[num];
  });
  const nearby=[index-1,index+1].filter(i=>r.frames[i]&&Math.abs(r.frames[i][0]-f)===1);
  const neighbors=nearby.map(async i=>({frame:r.frames[i][0],offset:r.startsMs[i]-r.startsMs[index],file:await FrameTimeline.unpack(await payload(i))}));
  Promise.all([payload(index),Promise.all(neighbors)]).then(([encoded,adjacent])=>{
    if(ticket!==timelineTicket||!wrap.isConnected)return;
    FrameTimeline.mount(wrap,{[r.id]:{[f]:encoded}},{},r.id,f,target?.name??'',requested,()=>{},null,target?.path,1000/r.fps,
      {neighbors:adjacent,railWidth:()=>el('frameBox').querySelector('.historyRail').offsetWidth,
       marker:target?null:trackedMarker,onMarker:trackMarker,pathStats:timelinePathStats,onTrackChange:track=>{
         clearMarker();
         const index=D.threads.indexOf(track.name);
         if(index>=0&&index!==thread){el('thread').value=String(index);el('thread').onchange({target:el('thread')});}
       }});
  }).catch(e=>{
    if(ticket===timelineTicket)wrap.textContent='无法打开 F'+f+' 的 Timeline。请完整解压离线包，并将 timeline 目录和报告放在一起。'+e.message;
  });
}
