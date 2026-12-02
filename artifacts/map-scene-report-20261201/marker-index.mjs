// Exact-name, per-thread lookup for the offline Timeline. Frame positions index run.frames.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import assert from 'node:assert/strict';

const out=process.env.MAP_REPORT_OUT||path.dirname(fileURLToPath(import.meta.url));
const work=path.join(out,'.work');
const model=JSON.parse(fs.readFileSync(path.join(work,'model.json'),'utf8'));
const dest=path.join(out,'marker-index');
fs.mkdirSync(dest,{recursive:true});

function addFrame(bytes,frame,buckets,categories){
  let pos=0;
  function int(){const v=bytes.readInt32LE(pos);pos+=4;return v;}
  function string(){
    let size=0,shift=0,b;
    do{b=bytes[pos++];size+=(b&127)*2**shift;shift+=7;}while(b&128);
    const text=bytes.toString('utf8',pos,pos+size);pos+=size;return text;
  }
  pos+=4;
  const tracks=[],ordinals=new Map(),frameColors=new Map(),threadCount=int();
  for(let t=0;t<threadCount;t++){
    const name=string(),group=string(),n=int(),full=(group?group+'.':'')+name;
    const ordinal=(ordinals.get(full)||0)+1;ordinals.set(full,ordinal);
    const numbered=full.match(/^(.*\S)\s+(\d+)$/);
    const key=numbered?(Number(numbered[2])+1)+':'+numbered[1]:ordinal+':'+full;
    const sums=new Map(),stack=[],active=new Map();
    for(let i=0;i<n;i++,pos+=20){
      const id=bytes.readInt32LE(pos);
      if(name==='Main Thread'||name==='Render Thread'){
        const category=bytes.readInt32LE(pos+16),previous=frameColors.get(id);
        if(previous!==category)frameColors.set(id,previous===undefined?category:-1);
      }
      if(!buckets)continue;
      const depth=bytes.readInt32LE(pos+4),ms=bytes.readFloatLE(pos+12);
      while(stack.length&&stack.at(-1).depth>=depth){
        const previous=stack.pop().id;active.set(previous,active.get(previous)-1);
      }
      const nested=active.get(id)||0,pair=sums.get(id)||[0,0];
      if(!nested)pair[0]+=ms;
      pair[1]++;sums.set(id,pair);stack.push({id,depth});active.set(id,nested+1);
    }
    if(buckets&&n)tracks.push([key,sums]);
  }
  const names=Array.from({length:int()},string);
  assert.equal(pos,bytes.length);
  for(const [id,category] of frameColors){
    const name=names[id],previous=categories.get(name);
    if(previous!==category)categories.set(name,previous===undefined?category:-1);
  }
  if(!buckets)return;
  for(const [key,sums] of tracks)for(const [id,[ms,calls]] of sums){
    const name=names[id];let hash=0;
    for(let i=0;i<name.length;i++)hash=(hash*31+name.charCodeAt(i))|0;
    const bucket=buckets[hash&15];
    const byThread=bucket[name]??=Object.create(null);
    (byThread[key]??=[]).push(frame,Math.round(ms*1000),calls);
  }
}

const colorsOnly=process.argv.includes('--colors-only');
const wanted=process.argv.slice(2).filter(x=>x!=='--colors-only');
for(const r of model.runs.filter(r=>!wanted.length||wanted.includes(r.id))){
  const buckets=colorsOnly?[]:Array.from({length:16},()=>Object.create(null));
  const categories=new Map(),folder=path.join(work,'timeline-export',r.id);
  r.frames.forEach(([number],i)=>addFrame(fs.readFileSync(path.join(folder,number+'.bin')),i,colorsOnly?null:buckets,categories));
  fs.writeFileSync(path.join(folder,'marker-categories.json'),JSON.stringify(r.markerNames.map(name=>categories.get(name)??-1)));
  buckets.forEach((bucket,i)=>{
    const key=r.id+'-'+i,packed=gzipSync(JSON.stringify(bucket),{level:4}).toString('base64');
    const file=path.join(dest,key+'.js');
    fs.writeFileSync(file+'.tmp','window.acceptMarkerIndex('+JSON.stringify(key)+','+JSON.stringify(packed)+');');
    fs.renameSync(file+'.tmp',file);
  });
  console.log(r.id,r.frames.length,colorsOnly?'frames checked for marker colors':'marker frames indexed');
}
