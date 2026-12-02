import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const json = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const spec = json(process.env.MAP_REPORT_INPUTS || path.join(here, 'inputs.json'));
const root = path.resolve(here, spec.root);
if(spec.profileCaptures?.length){
  const manifests=spec.profileCaptures.map(file=>path.resolve(root,file));
  const config=JSON.parse(execFileSync('python',['-X','utf8',path.join(here,'import_runs.py'),'--describe',...manifests],{encoding:'utf8'}));
  Object.assign(spec.groups,config.groups);
  spec.runs.push(...config.runs.map(r=>({...r,requireRenderCounters:true})));
}
const rules = [
  ['Wait / Idle', /(?:\.WaitFor|^WaitFor|^Idle$|\.Idle$|\.WaitGCThread|^Semaphore\.Wait|^Device\.Present$|^Graphics\.PresentAndSync$)/i],
  ['Asset Loading / Streaming', /(?:^\[res\]|AsyncRead|AsyncUpload|LoadObjects|UnloadUnused|LoadAsset|UnloadAsset|PreloadManager|UpdatePreloading|LoaderManager|Loader\.|ResourceManager|AssetBundle|ReadObject|StreamingManager|WorldTileStreaming)/i],
  ['Map', /MapSignificance|MapEntity|MapObj|MapCamera|InfiniteZoom|ViewTree|WorldChunk|OutsideSubEntity|OutsideLine|ArmyLine|MapCore|MapDataCtrl/i],
  ['UI / HUD', /MeshUI|MUI(?:Control|Layout|Text|Sprite|Renderer)|HUD[_\.]|Canvas\.|UGUI|UI\.Canvas|UIManager|UIEvents|UIElements/i],
  ['GC', /(?:^GC\.|GarbageCollect|LuaMtGc|CollectIncremental|GCCollect)/i],
  ['Rendering', /Gfx\.|GfxDevice|RenderLoop|RenderPipeline|RenderGraph|RenderPass|RenderCamera|Render\.|Cull|Shadow|BatchRenderer|DrawRender|Camera\.Render|Rendering\.|FinishFrameRendering|RenderSlaver|SRPBatch|Graphics\./i],
  ['Physics / Animation / Particles', /Physics|Animation|Animator|Skinning|ParticleSystem/i],
  ['Network', /Network|WorldEntityNtf|NetworkManager|NetManager/i],
  ['Lua', /(^LUA:|LuaEnv|LuaMgr|XLua|LuaBehaviour|LuaManager)/i],
  ['ECS / Jobs', /Default World|\.Entities\.|EntityCommandBuffer|JobHandle|JobSystem|ECS\./i]
];
const modules = [...rules.map(r => r[0]), 'Other'];
const other = modules.length-1;
const groups = ['Main Thread', 'Render Thread'];
const sha = data => createHash('sha256').update(data).digest('hex');
function shaFile(filename) {
  const hash = createHash('sha256'), buf = Buffer.alloc(2**20), fd = fs.openSync(filename,'r');
  try { let n; while ((n=fs.readSync(fd,buf,0,buf.length,null))>0) hash.update(buf.subarray(0,n)); }
  finally {fs.closeSync(fd);}
  return hash.digest('hex');
}
function parse(buffer) {
  let pos=0;
  function int(){const v=buffer.readInt32LE(pos);pos+=4;return v;}
  function str(){
    let len=0,shift=0,b;
    do {b=buffer[pos++];len+=(b&127)*2**shift;shift+=7;} while(b&128);
    const v=buffer.toString('utf8',pos,pos+len);pos+=len;return v;
  }
  assert.equal(int(),7);
  const offset=int(), count=int(), frames=[];
  for(let i=0;i<count;i++){
    const start=buffer.readDoubleLE(pos), ms=buffer.readFloatLE(pos+8);pos+=12;
    const threads=[], n=int();
    for(let j=0;j<n;j++){const ti=int(),size=int();threads.push([ti,pos,size]);pos+=12*size;}
    frames.push({start,ms,threads});
  }
  const names=Array.from({length:int()},str),threads=Array.from({length:int()},str);
  assert.equal(pos,buffer.length);
  return {offset,frames,names,threads};
}
function stat(frames,fps){
  const sorted=frames.map(f=>f[1]).sort((a,b)=>a-b),n=sorted.length;
  assert(n>0);
  const sum=sorted.reduce((a,b)=>a+b,0),q=p=>sorted[Math.ceil(n*p)-1];
  return {n,sum,mean:sum/n,p50:q(.5),p95:q(.95),p99:q(.99),max:sorted[n-1],over:sorted.filter(v=>v>1000/fps).length,over50:sorted.filter(v=>v>50).length,peak:frames.find(f=>f[1]===sorted[n-1])[0]};
}
function pack(bytes){return gzipSync(bytes,{level:5}).toString('base64');}
const blobs=[];
function buildRun(input){
  const group=spec.groups[input.group],dir=path.resolve(root,group.folder);
  const incoming=Boolean(input.manifest);
  const file=path.resolve(dir,input.sources.unity.pdata),folder=path.dirname(file);
  const bytes=fs.readFileSync(file),d=parse(bytes), raw=incoming?path.resolve(dir,input.sources.unity.raw):file.replace(/\.pdata$/,'.raw');
  const pilot=!incoming&&input.variant==='pilot';
  const capture=incoming?{}:pilot?json(path.join(dir,'index.json')):json(path.join(folder,'capture.json'));
  const state=incoming?{}:pilot?json(path.join(dir,'device.json')):json(path.join(folder,'result.json'));
  const before=incoming?{}:pilot?json(path.join(dir,'before.json')):json(path.join(folder,'before.json')).runtime;
  const rawHash=shaFile(raw), pdataHash=sha(bytes);
  if(!incoming){
    assert.equal(rawHash,pilot?capture.hashes['pilot.raw']:capture.rawSHA256);
    if(pilot)assert.equal(pdataHash,capture.hashes['pilot.pdata']);else assert(state.success && state.id===input.id);
  }else{
    assert(input.phases.every(p=>p.firstFrame>=d.offset+1&&p.lastFrame<=d.offset+d.frames.length),'阶段超出 pdata 显示帧范围');
  }
  const fps=incoming?input.targetFps:pilot?state.samples.find(x=>x.phase==='still_begin').fps:state.targetFps;
  const ids=d.names.map(n=>rules.findIndex(([,test])=>test.test(n)));
  const phases=d.names.map(n=>n.startsWith('UP_PHASE|'+(pilot?'pilot':input.id)+'|')?n.split('|')[2]:null);
  const windows=incoming?input.phases.map(p=>({...p,label:input.phases.some(q=>q!==p&&q.name===p.name)
    ?p.name+' · F'+p.firstFrame+'–F'+p.lastFrame:p.name})):null;
  const pathMap=new Map(), dict=[], columns=[[],[]], chunks=[[],[]], frames=[], modTotals=groups.map(()=>modules.map(()=>[0,0,0])), anchors=new Set();
  const counterFile=incoming?input.sources.unity.counters:file.replace(/\.pdata$/,'.counters.json');
  const counters=counterFile?json(path.resolve(dir,counterFile)):{frames:[],counters:[]};
  const counterRows=new Map(counters.frames.map(f=>[f.frameIndex,f.values]));
  const counterKeys=['batches','triangles','gcAllocatedInFrame'];
  const counterIndex=counterKeys.map(k=>counters.counters.indexOf(k));
  let phase='',negative=0,correction=0;
  function pathId(thread,parent,ni){
    const key=((parent+2)*2+thread)*d.names.length+ni;
    let id=pathMap.get(key);
    if(id!==undefined)return id;
    let module=ids[ni];
    const inherited=parent<0?other:dict[parent][2];
    if(module===-1 || (module===8 && inherited!==other && inherited!==8))module=inherited;
    if(inherited===0)module=0;
    id=dict.length;dict.push([parent,ni,module]);pathMap.set(key,id);return id;
  }
  for(let fi=0;fi<d.frames.length;fi++){
    const f=d.frames[fi],num=d.offset+fi+1;
    const selected=groups.map(t=>f.threads.find(([i])=>d.threads[i].split(':').at(-1).trim()===t));
    if(!selected[0])continue;
    let loop=false;if(pilot)phase='';
    const [,base,count]=selected[0];
    for(let k=0,p=base;k<count;k++,p+=12){
      const ni=bytes.readInt32LE(p);
      if(d.names[ni]==='PlayerLoop')loop=true;
      if(phases[ni]){phase=phases[ni];if(!pilot)anchors.add(Number(d.names[ni].split('fc=')[1])-num);}
    }
    if(!loop || !(f.ms>0))continue;
    if(incoming){
      const segment=windows.find(p=>num>=p.firstFrame&&num<=p.lastFrame);
      if(!segment)continue;
      phase=segment.label;
    }else if(!(pilot?phase==='still':/^(round|cycle)-\d+-(out|back)$/.test(phase)))continue;
    const cr=counterRows.get(num-1);
    frames.push([num,f.ms,phase,...counterIndex.map(i=>i>=0&&cr?cr[i]??null:null)]);
    for(let thread=0;thread<2;thread++){
      const agg=new Map(), stack=[];
      function pop(){
        const node=stack.pop(), net=node.total-node.child;
        if(net<0){correction-=net;if(net<-.02)negative++;}
        const own=Math.max(0,net),r=agg.get(node.id);
        r[0]+=own;r[1]+=node.total;r[2]++;
      }
      if(selected[thread]){
        const [,at,n]=selected[thread];
        for(let k=0,p=at;k<n;k++,p+=12){
          const ni=bytes.readInt32LE(p),ms=bytes.readFloatLE(p+4),depth=bytes.readInt32LE(p+8);
          assert(ms>=0 && Number.isFinite(ms));
          while(stack.length && stack.at(-1).depth>=depth)pop();
          const par=stack.at(-1);
          if(thread===0 && !par && d.names[ni]!=='PlayerLoop')continue;
          if(par)par.child+=ms;
          const id=pathId(thread,par?.id??-1,ni);
          if(!agg.has(id))agg.set(id,[0,0,0]);
          stack.push({id,total:ms,child:0,depth});
        }
        while(stack.length)pop();
      }
      const slice=Buffer.allocUnsafe(4+16*agg.size);slice.writeUInt32LE(agg.size,0);
      let pos=4;
      const hits=new Set();
      for(const [id,[self,total,calls]] of agg){
        slice.writeUInt32LE(id,pos);slice.writeFloatLE(self,pos+4);slice.writeFloatLE(total,pos+8);slice.writeUInt32LE(calls,pos+12);pos+=16;
        const m=dict[id][2], mt=modTotals[thread][m];mt[0]+=self;mt[1]+=calls;hits.add(m);
      }
      for(const m of hits)modTotals[thread][m][2]++;
      columns[thread].push(slice);
      if(columns[thread].length===64){chunks[thread].push(pack(Buffer.concat(columns[thread])));columns[thread]=[];}
    }
  }
  for(let t=0;t<2;t++)if(columns[t].length)chunks[t].push(pack(Buffer.concat(columns[t])));
  if(!pilot&&!incoming)assert.equal(anchors.size,1);
  if(incoming)assert(input.phases.every(p=>frames.some(f=>f[0]>=p.firstFrame&&f[0]<=p.lastFrame)),'动作阶段缺少有效 PlayerLoop 帧');
  const stats=stat(frames,fps);
  if(pilot){const orig=json(path.join(dir,'phase-summary.json')).still;assert.equal(stats.n,orig.n);assert(Math.abs(stats.p95-orig.p95)<.001);assert.equal(stats.peak,orig.maxFrame);}
  const markerNames=d.names; // Preserve original labels and paths for search and frame inspection.
  const run={...input,build:group.build,date:group.date,fps,frames,stats,modTotals,markerNames,dict,negative,correction,
    size:before.size,icon:before.iconLayer??null,initialEntities:pilot?state.samples[0].entities:before.dataCount,
    counts:capture.counts,events:pilot?state.samples.filter(x=>x.phase.startsWith('still')):state.events,
    frameOffset:pilot||incoming?null:[...anchors][0],rawFrames:d.frames.length,
    sources:{...input.sources,unity:{type:'unity',pdata:path.relative(root,file).split(path.sep).join('/'),raw:path.relative(root,raw).split(path.sep).join('/'),rawHash,pdataHash,threads:groups,frameOffset:d.offset}},
    summaryFile:incoming?input.manifest:path.relative(root,path.join(folder,pilot?'experiment.json':'capture.json')).split(path.sep).join('/')};
  if(incoming&&counterFile){
    const keys=['drawCalls','triangles'];
    const indices=keys.map(k=>counters.counters.indexOf(k));
    const series=indices.map(i=>frames.map(f=>counterRows.get(f[0]-1)?.[i]));
    if(series.every(values=>values.every(v=>Number.isSafeInteger(v)&&v>=0)&&values.some(v=>v>0))){
      run.renderCounters=Object.fromEntries(keys.map((key,i)=>[key,series[i]]));
    }
  }
  if(input.requireRenderCounters){
    assert(run.renderCounters,'缺少可逐帧对齐的 Draw Calls 或三角形数');
    const meta=json(path.join(dir,'meta.json'));
    assert(meta.id===input.captureId && meta.collection_ok && meta.capture_verified,'录制未通过采集侧校验');
    assert(meta.renderCounters.deviceFrameColumn==='startDeviceFrame'&&
      ['drawCalls','triangles'].every(k=>meta.renderCounters.status[k]==='observed')&&
      Number.isSafeInteger(meta.deviceMinusDisplay),'渲染计数缺少帧对齐依据');
    assert.equal(shaFile(path.resolve(dir,counterFile)),meta.sha256[path.basename(counterFile)]);
    assert.equal(rawHash,meta.sha256[path.basename(raw)]);
    assert.equal(pdataHash,meta.sha256[path.basename(file)]);
    run.frameOffset=meta.deviceMinusDisplay;
    if(input.scene==='zoom')run.motion='缩放点（'+meta.route.origin.join(', ')+'） · 相机高度 '+meta.zoomRange.min+' ⇄ '+meta.zoomRange.max+'，'+meta.route.zoomCycles+' 次往返';
    if(input.scene==='still')run.motion='静止点（'+meta.route.center.join(', ')+'） · 相机高度 '+meta.route.height;
    if(input.scene==='pan-normal')run.motion='（'+meta.route.origin.join(', ')+'） ⇄ （'+meta.route.destination.join(', ')+'） · 相机高度 '+meta.route.height+'，'+meta.route.panCycles+' 次往返';
    run.counterSource=meta.renderCounters.source;
  }
  blobs.push(...chunks.map((arr,t)=>'<script type="application/octet-stream" id="bin-'+input.id+'-'+t+'">'+arr.join('\n')+'</script>'));
  console.log(input.id,stats,'MB compressed',Math.round(chunks.flat().join('').length*0.75/1e6), 'largest main modules',modTotals[0].map((m,i)=>[modules[i],+(m[0]/stats.n).toFixed(2)]).sort((a,b)=>b[1]-a[1]).slice(0,5));
  return run;
}
const runs=spec.runs.map(buildRun);
const model={schema:1,scenes:spec.scenes,modules,threads:groups,runs};
if(spec.imported)model.imported=true;
const escapeJSON=o=>JSON.stringify(o).replaceAll('<','\\u003c');
const dirCache=path.join(process.env.MAP_REPORT_OUT||here,'.work');
fs.mkdirSync(dirCache,{recursive:true});
fs.writeFileSync(path.join(dirCache,'model.json'),escapeJSON(model));
fs.writeFileSync(path.join(dirCache,'frames.txt'),blobs.join('\n'));
