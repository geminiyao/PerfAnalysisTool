'use strict';
const markerColor='#d79bff';
function zoomWalkthrough(r){return window.mapCaptureGuides?.[r.captureId]?.()||'';}
const markerLoads=new Map();
const markerBuckets=new Map();
let trackedMarker=null;
window.acceptMarkerIndex=(key,packed)=>markerLoads.get(key)?.(packed);
function markerBucket(id,name){
  let hash=0;
  for(let i=0;i<name.length;i++)hash=(hash*31+name.charCodeAt(i))|0;
  const key=id+'-'+(hash&15);
  if(markerBuckets.has(key))return markerBuckets.get(key);
  const result=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    markerLoads.set(key,resolve);
    script.onload=()=>{reject(Error('索引未注册'));markerLoads.delete(key);script.remove();};
    script.onerror=()=>{reject(Error('请完整解压 marker-index 目录'));markerLoads.delete(key);script.remove();};
    script.src='marker-index/'+key+'.js';document.head.appendChild(script);
  }).then(async packed=>{
    const bytes=Uint8Array.from(atob(packed),c=>c.charCodeAt(0));
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
  }).catch(e=>{markerBuckets.delete(key);throw e;});
  if(markerBuckets.size>=4)markerBuckets.delete(markerBuckets.keys().next().value);
  markerBuckets.set(key,result);return result;
}
function clearMarker(){
  trackedMarker=null;
  timelineWrapper?.highlightMarker?.('');
  if(el('markerBar')){el('markerBar').hidden=true;paintChart();}
}
async function trackMarker(name,trackName,trackKey=null){
  if(!name||run.timing)return;
  const marker={name,trackName,trackKey};
  trackedMarker=marker;
  el('markerBar').hidden=false;el('markerName').textContent=trackName+' · '+name;
  el('markerPeak').disabled=true;el('markerStats').textContent='正在读取逐帧 marker…';
  paintChart();
  try{
    const bucket=await markerBucket(run.id,name);
    if(trackedMarker!==marker)return;
    const tracks=Object.hasOwn(bucket,name)?bucket[name]:{};
    const key=trackKey??Object.keys(tracks).find(k=>k==='1:'+trackName||k.startsWith('1:')&&k.endsWith('.'+trackName));
    marker.trackKey=key;marker.values=new Float64Array(run.frames.length);
    marker.calls=new Uint32Array(run.frames.length);
    const list=tracks[key]||[];
    for(let j=0;j<list.length;j+=3){
      marker.values[list[j]]=list[j+1]/1000;
      marker.calls[list[j]]=list[j+2];
    }
    timelineWrapper?.highlightMarker?.(name,key);
    paintChart();
  }catch(e){if(trackedMarker===marker)el('markerStats').textContent='读取 marker 失败。'+e.message;}
}
function markerReadout(i){
  const m=trackedMarker;
  return m?.calls?(m.calls[i]?fmt(m.values[i],3)+' ms / '+m.calls[i]+' 次':'未命中'):'';
}
function paintMarker(ctx,x,y){
  const m=trackedMarker;if(!m?.calls)return;
  let previous=false,hits=0,selectedHits=0,selectedN=0,restN=0,selectedSum=0,restSum=0,peak=-1;
  const band=Math.max(2,Math.abs(x(1)-x(0)));
  ctx.save();ctx.strokeStyle=ctx.fillStyle=markerColor;ctx.lineWidth=1.8;ctx.beginPath();
  for(let i=0;i<m.calls.length;i++){
    const hit=m.calls[i]>0,ms=m.values[i],px=x(i);
    if(hit){
      const py=y(ms);ctx.fillRect(px-band/2,18,band,5);
      if(previous)ctx.lineTo(px,py);else{ctx.moveTo(px,py);ctx.fillRect(px-1,py-1,2,2);}
      hits++;
    }
    previous=hit;
    if(i<lo||i>hi)continue;
    if(slowMs===null||run.frames[i][1]>slowMs){
      selectedN++;selectedSum+=ms;
      if(hit){selectedHits++;if(peak<0||ms>m.values[peak])peak=i;}
    }else{restN++;restSum+=ms;}
  }
  ctx.stroke();ctx.restore();
  el('markerPeak').disabled=peak<0;
  el('markerPeak').onclick=()=>{if(peak>=0)pick(peak);};
  const scope=slowMs===null?'所选区间':'标尺命中帧';
  const info=['F'+run.frames[chosen][0]+' '+markerReadout(chosen),'整段命中 '+hits+'/'+m.calls.length+' 帧',
    scope+' '+selectedHits+'/'+selectedN+' 帧含此 marker'];
  if(selectedN)info.push('均值 '+fmt(selectedSum/selectedN,3)+' ms/帧');
  if(restN)info.push('其余帧 '+fmt(restSum/restN,3)+' ms/帧');
  el('markerStats').textContent=info.join(' · ');
}
