// A hosted detail can switch between library entries. Offline bundles use their embedded recordings.
(async function mountReportArchive(){
  if(window.captureThreadText)return;
  const hosted=D.collectionReport && /^https?:$/.test(location.protocol)
    && /\/capture-reports\/[a-f0-9]{24}\/report\.html$/.test(location.pathname);
  let items,current;
  if(hosted){
    document.documentElement.classList.add('catalogReport');
    const crumb=document.createElement('nav');
    crumb.className='reportCrumb';crumb.setAttribute('aria-label','面包屑');
    for(const [label,href] of [['性能工作台','/cpu/'],['数据采集报告','/cpu/capture-reports']]){
      const link=document.createElement('a'),separator=document.createElement('span');
      link.href=href;link.textContent=label;separator.textContent='›';separator.setAttribute('aria-hidden','true');
      crumb.append(link,separator);
    }
    const name=document.createElement('strong');
    name.id='crumbReport';name.setAttribute('aria-current','page');name.textContent=captureTitle||sceneBy(run.scene).name;
    crumb.append(name);document.querySelector('header .brand').replaceWith(crumb);
    const base=new URL('../',location.href).pathname.replace(/\/$/,'');
    try{
      const response=await fetch(base,{cache:'no-store'});
      if(!response.ok)return;
      const list=await response.json();
      items=list.items.filter(r=>/^[a-f0-9]{24}$/.test(r.id)).map(r=>({
        ...r,cover:base+'/'+r.id+'/cover.jpg',href:base+'/'+r.id+'/report.html',
        mean:r.metrics.mean,fps:r.metrics.fps
      }));
      current=()=>location.pathname.split('/').at(-2);
    }catch{return;}
  }else{
    if(D.runs.length<2)return;
    items=D.runs.map(r=>({id:r.id,title:sceneBy(r.scene).name,variant:recordLabel(r),date:r.date,
      cover:r.thumbnail||r.screenshot,fps:r.stats.mean>0?1000/r.stats.mean:null,mean:r.stats.mean}));
    current=()=>run.id;
  }
  if(!items.length)return;
  const main=document.querySelector('main'),workspace=document.createElement('div');
  const archive=document.createElement('details'),summary=document.createElement('summary'),list=document.createElement('nav');
  workspace.className='reportWorkspace';archive.className='reportArchive';
  archive.open=matchMedia('(min-width:1180px)').matches;
  summary.textContent='采集报告';const count=document.createElement('small');
  count.textContent=items.length+' 份';summary.append(count);list.setAttribute('aria-label','采集报告列表');
  archive.append(summary,list);
  for(const item of items){
    const row=document.createElement(hosted?'a':'button');
    if(hosted)row.href=item.href;
    else{row.type='button';row.onclick=()=>openRun(item.id);}
    row.dataset.archiveId=item.id;
    const title=document.createElement('strong');title.textContent=item.title;row.append(title);
    if(item.cover){
      const image=document.createElement('img');image.src=item.cover;image.alt='';image.loading='lazy';row.append(image);
    }
    const text=document.createElement('span');
    for(const [tag,value] of [['small',item.variant],['time',item.date],
      ['b',[Number.isFinite(item.fps)?fmt(item.fps,1)+' FPS':'',Number.isFinite(item.mean)?fmt(item.mean,2)+' ms/帧':''].filter(Boolean).join(' · ')]]){
      const line=document.createElement(tag);line.textContent=value;text.append(line);
    }
    row.append(text);list.append(row);
  }
  main.before(workspace);workspace.append(archive,main);
  function highlight(){
    for(const row of list.children){
      if(row.dataset.archiveId===current())row.setAttribute('aria-current','page');
      else row.removeAttribute('aria-current');
    }
  }
  highlight();
  if(hosted){
    const active=items.find(item=>item.id===current());
    if(active)document.getElementById('crumbReport').textContent=active.title;
  }
  if(!hosted)new MutationObserver(highlight).observe(el('detail'),{childList:true});
  const redraw=()=>requestAnimationFrame(()=>{if(page==='detail'){paintChart();drawFlame();}});
  archive.addEventListener('toggle',redraw);redraw();
})();
