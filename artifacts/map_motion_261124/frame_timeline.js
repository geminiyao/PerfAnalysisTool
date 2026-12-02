'use strict';
const FrameTimeline = (() => {
 const picks={
   A:{252:'EarlyUpdate.UpdatePreloading',259:'[WTS] Refresh.AfterTiles',269:'[Terrain] AddTileStaticMesh',375:'BatchViewMgr.OnUpdate',391:'BatchViewMgr.OnUpdate',480:'LoaderManagerTickLoadOnFrameEnd'},
   B:{272:'VT4.BeforeCameraRender'}, C:{513:'LUA:Hud_Top.func',542:'LUA:Hud_Top.func'},
   O2:{116:'LUA:InfiniteZoomMapGoEffectCtrl.RefreshBigCityIconLegacy',143:'LUA:InfiniteZoomMapGoEffectCtrl.RefreshBigCityIconLegacy',153:'LUA:Hud_Top.UIEvt.HudCommonTopShow',185:'MapSignificanceMgr.ProcessTask_FloatUIInit',280:'LUA:InfiniteZoomMapGoEffectCtrl.RefreshBigCityIconLegacy',339:'InfiniteZoomMgr.RefreshLayerLevel',447:'Post_InfiniteZoomEvt.SwitchOutsideLayerLevel'}
 };
 const colors={1:'#307897',21:'#726d2a',24:'#b52d62',16:'#547476',17:'#716b34'};
 const markerColor=(category,name)=>category===24||name==='GC.Alloc'?'#aa295a':(colors[category]||'#486772');
 const safe=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const fixed=x=>x.toFixed(3);
 const capName=k=>k.startsWith('O')?'-'+k.slice(1):k;
 const opt=(value,label,selected=false)=>'<option value="'+safe(value)+'"'+(selected?' selected':'')+'>'+safe(label)+'</option>';
 function html(){return '<div class="ft" id="frame-timeline"><div class="ft-tools"><label>采样 <select data-ctl="capture"></select></label><label>显示帧 <select data-ctl="frame"></select></label><label>线程 <select data-ctl="thread"></select></label><button data-ctl="focus">聚焦选中项</button><button data-ctl="full">整帧</button><button data-ctl="out">缩小</button><button data-ctl="save">导出 PNG</button></div><div class="ft-status" role="status">读取原始样本…</div><div class="ft-scroll"><canvas tabindex="0" aria-label="Unity Profiler 风格 CPU Timeline"></canvas></div><div class="ft-detail" aria-live="polite"></div><div class="ft-tip" hidden></div></div>'}
 async function unpack(encoded){
   const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
   const buffer=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
   const view=new DataView(buffer), decoder=new TextDecoder();let pos=0;
   const int=()=>{const n=view.getInt32(pos,true);pos+=4;return n};
   const float=()=>{const n=view.getFloat32(pos,true);pos+=4;return n};
   function string(){let len=0,shift=0,b;do{b=view.getUint8(pos++);len+=(b&127)*2**shift;shift+=7}while(b&128);const s=decoder.decode(new Uint8Array(buffer,pos,len));pos+=len;return s}
   const cpu=float(), n=int(), tracks=[], threadCounts=new Map();
   for(let ti=0;ti<n;ti++){
     const name=string(), group=string(), count=int(), rows=[], stack=[];
     for(let j=0;j<count;j++){
       const id=int(), depth=int(), start=float(), duration=float(), category=int();
       while(stack.length&&rows[stack.at(-1)].depth>=depth)stack.pop();
       const parent=stack.at(-1)??-1;
       rows.push({id,depth,start,duration,category,parent,end:start+duration});
       stack.push(j);
     }
     const full=(group?group+'.':'')+name, ordinal=(threadCounts.get(full)||0)+1;
     threadCounts.set(full,ordinal);
     const numbered=full.match(/^(.*\S)\s+(\d+)$/);
     const key=numbered?(Number(numbered[2])+1)+':'+numbered[1]:ordinal+':'+full;
     if(count)tracks.push({name,group,rows,key});
   }
   const amount=int(), names=Array.from({length:amount},string);
   if(pos!==buffer.byteLength)throw Error('样本长度与帧数据不符');
   return {cpu,tracks,names};
 }
 function mount(host,data,series,key,frame,requested='',thread='',navigate,instance=null,requestedPath=null,budget=1000/30,context=null){
   if(!host)return;
   const ctl=name=>host.querySelector('[data-ctl="'+name+'"]'),canvas=host.querySelector('canvas'),tip=host.querySelector('.ft-tip');
   const status=host.querySelector('.ft-status'),detail=host.querySelector('.ft-detail'),ctx=canvas.getContext('2d');
   if(!data[key])key=Object.keys(data)[0];
   if(!data[key][frame])frame=Number(Object.keys(data[key])[0]);
   const options=Object.keys(data[key]).map(Number).sort((a,b)=>a-b);
   ctl('capture').innerHTML=Object.keys(data).map(k=>opt(k,capName(k),k===key)).join('');
   ctl('frame').innerHTML=options.map(f=>opt(f,'F'+f+(picks[key]?.[f]?' · '+picks[key][f].split('.').at(-1):''),f===frame)).join('');
   ctl('capture').onchange=e=>{const k=e.target.value;const pref={A:375,B:272,C:513,O2:116};navigate(k,data[k][pref[k]]?pref[k]:Number(Object.keys(data[k])[0]))};
   ctl('frame').onchange=e=>navigate(key,Number(e.target.value));
   unpack(data[key][frame]).then(file=>{
     if(!host.isConnected)return;
     const names=file.names;let track,rows,selected=-1,scope=-1,left=0,right=file.cpu,visible=[],width,height,rowH=20,anchor=0,initialMissing='';
     let x0=12;
     const top=context?26:148, widthPx=()=>width-x0-12, xpos=t=>x0+(t-left)*widthPx()/(right-left);
     const primary=file.tracks.find(t=>t.name==='Main Thread')||file.tracks[0];
     const initial=file.tracks.find(t=>t.key===thread)||file.tracks.find(t=>(t.group?t.group+'.':'')+t.name===thread)||file.tracks.find(t=>t.name===thread)||primary;
     ctl('thread').innerHTML=file.tracks.map((t,i)=>opt(i,(t.group?t.group+' / ':'')+t.name,t===initial)).join('');
     function isWithin(i,parent){while(i>=0&&i!==parent)i=rows[i].parent;return i===parent}
     function hasAncestor(i,name){while(i>=0){if(names[rows[i].id]===name)return true;i=rows[i].parent}return false}
     function fit(i){
       if(i<0){
         left=context?.neighbors.some(n=>n.offset<0)?-file.cpu*.3:0;
         right=context?.neighbors.some(n=>n.offset>0)?file.cpu*1.3:file.cpu;
         return;
       }
       const r=rows[i],pad=Math.max(.012,r.duration*.16);left=r.start-pad;right=r.end+pad;
     }
     function setTrack(t,marker){
       track=t;rows=t.rows;let candidates=[];
       rows.forEach((r,i)=>{
         if(names[r.id]!==marker)return;
         if(requestedPath && track===initial){
           const parts=[];
           for(let j=i;j>=0;j=rows[j].parent)parts.push(names[rows[j].id]);
           if(parts.reverse().join(' → ')!==requestedPath)return;
         }else if(marker==='LUA:Hud_Top.func'&&key==='C'&&!hasAncestor(i,'TimeWheel'))return;
         candidates.push(i);
       });
       initialMissing=marker&&!candidates.length?marker:'';
       selected=candidates.length?candidates.reduce((a,b)=>rows[b].duration>rows[a].duration?b:a):-1;
       if(track===initial && Number.isInteger(instance)){
         if(requestedPath && candidates[instance]!==undefined)selected=candidates[instance];
         else if(!requestedPath && names[rows[instance]?.id]===marker)selected=instance;
       }
       scope=selected;
       if(selected>=0 && rows[selected].parent>=0 &&
          candidates.some(i=>i!==selected && rows[i].parent===rows[selected].parent)){
         scope=rows[selected].parent;
       }
       fit(scope);draw();
     }
     function selection(i){
       if(i<0)return '点击色块查看单次耗时和同名实例，双击放大。';
       const r=rows[i], total=[0,0],sub=[0,0];
       rows.forEach((v,j)=>{if(v.id!==r.id)return;total[0]+=v.duration;total[1]++;if(scope>=0&&isWithin(j,scope)){sub[0]+=v.duration;sub[1]++}});
       const path=context?.pathStats?.(track,names,i);
       return names[r.id]+'　'+fixed(r.start)+'–'+fixed(r.end)+' ms　·　单次 '+fixed(r.duration)+' ms'+(path?'　·　'+path:'')+'　·　此线程整帧同名 '+total[1]+' 次 / '+fixed(total[0])+' ms'+(scope>=0?'　·　聚焦子树 '+sub[1]+' 次 / '+fixed(sub[0])+' ms':'');
     }
     function textLine(s,x,y,color,font){ctx.fillStyle=color;ctx.font=font||'12px "Segoe UI", "Microsoft YaHei", sans-serif';ctx.fillText(s,x,y)}
     function overview(){
       const v=series[key]||[], current=v.findIndex(z=>z[0]===frame);
       textLine('CPU Timeline',12,25,'#f2f6fa','600 17px "Segoe UI", sans-serif');
       textLine('Xiaomi MIX Fold 4    /    '+capName(key)+'  F'+frame+'    /    CPU '+fixed(file.cpu)+' ms',142,25,'#bed1e1');
       if(!v.length)return;
       const high=Math.max(...v.map(r=>r[1]),2*budget),sy=z=>91-53*Math.max(0,z)/high,sx=i=>12+(width-24)*i/Math.max(1,v.length-1);
       ctx.beginPath();v.forEach((z,i)=>i?ctx.lineTo(sx(i),sy(z[1])):ctx.moveTo(sx(i),sy(z[1])));
       ctx.strokeStyle='#6eacbe';ctx.lineWidth=1.2;ctx.stroke();ctx.lineTo(width-12,92);ctx.lineTo(12,92);ctx.closePath();ctx.fillStyle='rgba(60,112,132,.45)';ctx.fill();
       ctx.strokeStyle='#53636b';ctx.setLineDash([3,4]);ctx.beginPath();ctx.moveTo(12,sy(budget));ctx.lineTo(width-12,sy(budget));ctx.stroke();ctx.setLineDash([]);
       textLine(budget.toFixed(2)+' ms',13,sy(budget)-2,'#a7bdc4','10px sans-serif');
       if(current>=0){const x=sx(current);ctx.fillStyle='#fcd36b';ctx.fillRect(x-1,36,2,57);textLine('F'+frame,Math.min(width-49,x+5),46,'#ffdf86')}
     }
     function draw(){
       visible=[];width=Math.max(context?0:360,Math.floor(canvas.parentNode.clientWidth));
       if(!width){host.dataset.ready='true';return;}
       if(context)x0=Math.min(context.railWidth(),Math.floor(width*.42));
       const active=rows.filter(r=>r.end>=left&&r.start<=right&&r.duration>=0),maxDepth=active.reduce((a,r)=>Math.max(a,r.depth),1),minDepth=rows[0]?.depth??1;
       const others=file.tracks.filter(t=>t!==track&&['Render Thread','Submit Thread'].includes(t.name));
       height=top+Math.max(1,maxDepth-minDepth+1)*rowH+others.length*36+47;
       const scale=Math.min(devicePixelRatio||1,2);const w=Math.round(width*scale),h=Math.round(height*scale);if(canvas.width!==w)canvas.width=w;if(canvas.height!==h)canvas.height=h;canvas.style.width=width+'px';canvas.style.height=height+'px';ctx.setTransform(scale,0,0,scale,0,0);
       ctx.fillStyle=context?'#242424':'#23272b';ctx.fillRect(0,0,width,height);
       if(context){
         ctx.fillStyle='#303030';ctx.fillRect(xpos(0),0,xpos(file.cpu)-xpos(0),height);
       }else{
         overview();ctx.fillStyle='#30363b';ctx.fillRect(0,98,width,26);
         textLine(track.name+'   /   '+(selected>=0?names[rows[selected].id]:'整帧'),12,116,'#e1edf3','600 13px "Segoe UI", sans-serif');
       }
       const rough=(right-left)/Math.max(4,width/115),base=10**Math.floor(Math.log10(rough)),step=([1,2,5,10].find(v=>v*base>=rough)||10)*base;
       for(let t=Math.ceil(left/step)*step;t<=right+step*.0001;t+=step){const x=xpos(t);ctx.fillStyle='#494949';ctx.fillRect(x,top-5,1,height-top);textLine(Number(t.toFixed(4))+' ms',Math.min(x+3,width-52),top-8,'#b6c4ca')}
       function bar(t,r,i,y,selectable,offset=0,labels=names,frameNo=frame){
         if(r.end+offset<left||r.start+offset>right||r.duration<0)return;
         const x=Math.max(x0,xpos(r.start+offset)),end=Math.min(width-12,xpos(r.end+offset)),w=Math.max(.65,end-x);
         ctx.fillStyle=markerColor(r.category,labels[r.id]);
         ctx.fillRect(x,y,Math.max(.65,w-.65),rowH-2);
         if(selectable)visible.push([x,end,y,i]);
         if(w>31){ctx.save();ctx.beginPath();ctx.rect(x+2,y,Math.max(0,w-4),rowH-2);ctx.clip();
           const label=labels[r.id]+(context&&r.parent<0?' · F'+frameNo:'')+'  ('+r.duration.toFixed(2)+' ms)';ctx.font='12px "Segoe UI",sans-serif';const tw=ctx.measureText(label).width;
           textLine(label,x+(w>tw+6?(w-tw)/2:3),y+13,'#eaf3f5');ctx.restore()}
         if(t===track&&i===selected){ctx.strokeStyle='#ffe093';ctx.lineWidth=2;ctx.strokeRect(x+1,y+.7,Math.max(1,w-2),rowH-3)}
       }
       if(context){
         ctx.save();ctx.beginPath();ctx.rect(x0,top,width-x0,(maxDepth-minDepth+1)*rowH);ctx.clip();ctx.globalAlpha=.38;
         for(const neighbor of context.neighbors){
           const peer=neighbor.file.tracks.find(tr=>tr.key===track.key);
           if(peer)peer.rows.forEach((r,i)=>bar(peer,r,i,top+(r.depth-peer.rows[0].depth)*rowH,false,neighbor.offset,neighbor.file.names,neighbor.frame));
         }
         ctx.restore();
       }
       rows.forEach((r,i)=>bar(track,r,i,top+(r.depth-minDepth)*rowH,true));
       let by=top+(maxDepth-minDepth+1)*rowH+2;
       if(context){ctx.fillStyle='#393939';ctx.fillRect(0,0,x0,height);textLine(track.name,7,top+14,'#dedede');}
       others.forEach(t=>{textLine(t.name,context?7:12,by+11,'#c6d2d8');const base=t.rows[0].depth;t.rows.forEach((r,i)=>{if(r.depth===base)bar(t,r,i,by+14,false)});by+=36});
       const detailText=selection(selected);if(detail.textContent!==detailText)detail.textContent=detailText;
       if(selected>=0)textLine(detail.textContent,12,height-25,'#ffe4a4','12px "Segoe UI","Microsoft YaHei",sans-serif');
       textLine('F'+frame+'   /   '+track.name+'    ·    '+fixed(left)+' – '+fixed(right)+' ms',12,height-6,'#a7bac3','11px sans-serif');
       status.textContent=initialMissing?'当前线程未找到 '+initialMissing+'，已展开整帧。':context?'':'滚轮以指针为中心缩放，拖动平移。点击选中，双击聚焦。';
       host.dataset.ready='true';
     }
     function point(e){const b=canvas.getBoundingClientRect();return [e.clientX-b.left,e.clientY-b.top]}
     function hit(e){const [x,y]=point(e);for(let a=visible.length-1;a>=0;a--){const [l,r,h,i]=visible[a];if(y>=h&&y<h+rowH&&x>=l&&x<=Math.max(l+1,r))return i}return -1}
     let dragging=false,moved=false,startLeft=0;let lastTip=-1;
     canvas.onpointerdown=e=>{e.preventDefault();canvas.focus({preventScroll:true});dragging=true;moved=false;anchor=e.clientX;startLeft=left;canvas.setPointerCapture(e.pointerId)};
     canvas.onpointermove=e=>{if(dragging){if(Math.abs(e.clientX-anchor)>3)moved=true;if(moved){const span=right-left;left=startLeft-(e.clientX-anchor)*span/widthPx();right=left+span;tip.hidden=true;draw()}return}
       const i=hit(e);tip.hidden=i<0;if(i>=0){if(lastTip!==i)tip.textContent=selection(i);lastTip=i;tip.style.left=Math.max(4,Math.min(e.clientX+10,innerWidth-tip.offsetWidth-4))+'px';tip.style.top=Math.max(4,Math.min(e.clientY+12,innerHeight-tip.offsetHeight-4))+'px'}};
     canvas.onpointerup=e=>{dragging=false;if(!moved){const i=hit(e);if(i>=0){selected=i;draw();context?.onMarker?.(names[rows[i].id],track.name,track.key);}}};
     canvas.onpointercancel=()=>{dragging=false};canvas.onpointerleave=()=>{tip.hidden=true};
     canvas.ondblclick=e=>{const i=hit(e);if(i>=0){scope=selected=i;fit(i);tip.hidden=true;lastTip=-1;draw()}};
     function zoom(fraction,factor){const span=right-left,center=left+span*fraction,next=Math.max(.012,Math.min(file.cpu*3,span*factor));left=center-fraction*next;right=left+next;tip.hidden=true;draw()}
     canvas.onwheel=e=>{e.preventDefault();zoom(Math.max(0,Math.min(1,(point(e)[0]-x0)/widthPx())),e.deltaY>0?1.4:1/1.4)};
     ctl('focus').onclick=()=>{scope=selected;fit(selected);lastTip=-1;draw()};ctl('full').onclick=()=>{scope=-1;fit(-1);lastTip=-1;draw()};ctl('out').onclick=()=>zoom(.5,1.7);
     ctl('thread').onchange=e=>{tip.hidden=true;lastTip=-1;setTrack(file.tracks[Number(e.target.value)],'');context?.onTrackChange?.(track);};
     ctl('save').onclick=()=>canvas.toBlob(blob=>{const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='Timeline-'+key+'-F'+frame+'.png';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)});
     setTrack(initial,requested||picks[key]?.[frame]||'');
     host.highlightMarker=(name,key)=>{
       if(!name){selected=-1;draw();return;}
       if(track.key!==key){
         const index=file.tracks.findIndex(t=>t.key===key);
         if(index<0)return;
         ctl('thread').value=String(index);setTrack(file.tracks[index],'');
       }
       if(selected>=0&&names[rows[selected].id]===name)return;
       selected=-1;
       rows.forEach((r,i)=>{if(names[r.id]===name&&(selected<0||r.duration>rows[selected].duration))selected=i;});
       draw();
     };
     if(context?.marker)host.highlightMarker(context.marker.name,context.marker.trackKey);
     host.refreshStats=()=>{lastTip=-1;tip.hidden=true;if(selected>=0&&canvas.parentNode.clientWidth)detail.textContent=selection(selected);};
     const observer=new ResizeObserver(()=>{if(host.isConnected){if(Math.max(context?1:360,Math.floor(canvas.parentNode.clientWidth))!==width)draw()}else observer.disconnect()});observer.observe(host);host.release=()=>observer.disconnect();
   }).catch(err=>{status.textContent='无法读取本帧 Timeline · '+err.message;host.dataset.error=err.message});
 }
 async function callbackBranch(encoded,chain){
   const {tracks,names}=await unpack(encoded);
   const rows=tracks.find(t=>t.name==='Main Thread').rows;
   const levels=chain.map(()=>new Set()), children=new Map();
   rows.forEach((row,i)=>{
     if(names[row.id]!==chain.at(-1))return;
     const path=[];
     for(let depth=chain.length-1;depth>=0;depth--){
       if(i<0||names[rows[i].id]!==chain[depth])return;
       path[depth]=i;i=rows[i].parent;
     }
     path.forEach((index,depth)=>levels[depth].add(index));
   });
   const frameInvokes=[];
   for(const row of rows){
     const name=names[row.id];
     if(name==='C#Invoke')frameInvokes.push(row.duration);
     if(!levels.at(-1).has(row.parent))continue;
     if(!children.has(name))children.set(name,[]);
     children.get(name).push(row.duration);
   }
   const summary=times=>({count:times.length,ms:times.reduce((a,b)=>a+b,0),peak:Math.max(0,...times)});
   return {
     parents:levels.map((indices,depth)=>({name:chain[depth],...summary(Array.from(indices,i=>rows[i].duration))})),
     children:Array.from(children,([name,times])=>({name,...summary(times)})).sort((a,b)=>b.ms-a.ms),
     frameInvoke:summary(frameInvokes)
   };
 }
 return {html,mount,unpack,callbackBranch,markerColor};
})();
