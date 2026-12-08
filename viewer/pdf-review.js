import {edition} from './ferris.js';
const robot='<svg viewBox="0 0 32 32"><path d="M16 10V5m-2 0h4" fill="none" stroke="currentColor" stroke-width="2"/><rect x="4" y="10" width="24" height="18" rx="6" fill="currentColor"/><path d="M10 16v4m12-4v4m-9 3h6" stroke="white" stroke-width="2"/></svg>';
const face='<svg viewBox="0 0 32 32"><circle cx="16" cy="17" r="13" fill="#f4ce8c"/><path d="M4 14Q4 -3 21 4Q28 4 29 14L21 9 10 12Z" fill="#443532"/><g fill="none" stroke="#433"><circle cx="10" cy="16" r="4"/><circle cx="21" cy="16" r="4"/><path d="M14 16h3m-5 7q4 3 8-1"/></g></svg>';
function el(tag,text,cls){const n=document.createElement(tag);n.textContent=text||'';if(cls)n.className=cls;return n;}
export function workspace(p,api){
  review.innerHTML='<div class="reviewhead"><a href="#">← Overview</a><div><h2></h2><small></small></div><output></output><button id="rerun" hidden>Re-run Auto Review</button><button id="exportPdf" hidden>Export Reviewed PDF</button><button class="dark" id="finish">Finalize Review &amp; Update Memory</button></div><div id="textWarn" class="warnbar" hidden></div><div id="exportBar" class="exportbar" hidden></div><div class="panes"><div class="left"><div class="tools"><button>−</button><output></output><button>+</button><button>Fit Width</button><button>Drag Pan</button></div><div class="sheets"></div></div><div class="notes"></div><svg class="leader"><path fill="none" stroke-width="2"/></svg></div>';
  const $=s=>review.querySelector(s), sheets=$('.sheets'),notes=$('.notes'),panes=$('.panes'),line=$('.leader path'),finish=$('#finish'),rerun=$('#rerun'),exportBtn=$('#exportPdf'),exportBar=$('#exportBar'),textWarn=$('#textWarn');
  if(p.textWarning){textWarn.textContent=p.textWarning;textWarn.hidden=false;}
  const inner=el('div','','sheets-inner');sheets.append(inner);
  $('.reviewhead h2').textContent=p.title;$('.reviewhead small').append(edition(p),' · '+p.firstAuthor);
  const pages=[],markers=new Map(),cards=new Map();
  let selected,editing,layoutZoom=1,liveZoom=1,tx=0,ty=0,raf=0,commitTimer=0,gestureBase=1,touchState=null,lastFocal=null,pan=false,space=false,drag,menu,chain=Promise.resolve();
  const lock=p.status==='finalized';
  function save(){const annotations=structuredClone(p.annotations);chain=chain.catch(()=>{}).then(()=>api('paper/annotations',{id:p.id,annotations}));return chain;}
  function progress(){const done=p.annotations.filter(a=>a.status!=='pending').length;
    const kept=p.annotations.filter(a=>a.status==='accepted'||a.status==='saved').length;
    $('.reviewhead output').textContent=lock?'Finalized':done+' / '+p.annotations.length+' Reviewed';
    rerun.hidden=p.status!=='waiting_for_check';
    exportBtn.hidden=p.status==='todo';
    exportBtn.disabled=p.status!=='finalized'&&kept===0;
    exportBtn.title=exportBtn.disabled?'Accept or save at least 1 annotation to export':'Export reviewed PDF with unified Advisor annotations';
    exportBtn.classList.toggle('dark',p.status==='finalized'||(kept>0&&done===p.annotations.length));
    finish.hidden=p.status!=='waiting_for_check'||done!==p.annotations.length;}
  exportBtn.onclick=async()=>{
    exportBtn.disabled=true;
    try{
      await chain;
      const out=await api('paper/export',{id:p.id});
      const openBtn=el('button','Open PDF','dark');
      const finderBtn=el('button','Reveal in Finder');
      const dlLink=el('a','Download Copy');
      dlLink.href='/advisor-memory/paper/export?id='+encodeURIComponent(p.id);
      dlLink.download=out.filename||'Reviewed.pdf';
      const closeBar=el('button','×');
      openBtn.onclick=()=>api('paper/reveal',{savedPath:out.savedPath,action:'open'});
      finderBtn.onclick=()=>api('paper/reveal',{savedPath:out.savedPath,action:'reveal'});
      closeBar.onclick=()=>{exportBar.hidden=true;};
      exportBar.replaceChildren(el('span',`Exported ${out.annotationCount} advisor comment(s) → ${out.savedPath}`),openBtn,finderBtn,dlLink,closeBar);
      exportBar.hidden=false;
    }finally{exportBtn.disabled=false;}
  };
  rerun.onclick=async()=>{rerun.disabled=true;try{await chain;selected=null;p=await api('paper/auto-review',{id:p.id,force:true});renderNotes();}finally{rerun.disabled=false;}};
  finish.onclick=async()=>{finish.disabled=true;try{await chain;await api('paper/finalize',{id:p.id});await window.boot();}finally{finish.disabled=false;}};
  function connect(){
    const m=markers.get(selected),c=cards.get(selected);line.setAttribute('d','');if(!m||!c)return;
    const a=m.getBoundingClientRect(),b=c.getBoundingClientRect(),r=panes.getBoundingClientRect();
    const x=a.left+a.width/2-r.left,y=a.top+a.height/2-r.top,xx=b.left-r.left,yy=b.top+b.height/2-r.top;
    if(y<40||y>r.height||yy<0||yy>r.height)return;
    line.setAttribute('d','M'+x+' '+y+' C'+(x+90)+' '+y+' '+(xx-90)+' '+yy+' '+xx+' '+yy);
    line.setAttribute('stroke',m.classList.contains('manual')?'#ca8a04':'#2563eb');
  }
  function select(id,from){selected=id;
    for(const map of [markers,cards])for(const [k,n] of map)n.classList.toggle('selected',k===id);
    (from==='marker'?cards:markers).get(id)?.scrollIntoView({block:'center',behavior:'smooth'});connect();}
  function renderNotes(focus){
    notes.replaceChildren();cards.clear();for(const m of markers.values())m.remove();markers.clear();
    if(p.status==='todo'){const start=el('button','Start Auto Review','dark');notes.append(start);start.onclick=async()=>{start.disabled=true;try{p=await api('paper/auto-review',{id:p.id});renderNotes();}finally{start.disabled=false;}};progress();return;}
    p.annotations.sort((a,b)=>a.page-b.page||a.y-b.y);
    if(!p.annotations.length)notes.append(el('p','No annotations. Right-click a page to add a note.'));
    p.annotations.forEach((a,i)=>{
      const manual=a.source==='manual',marker=el('button',String(i+1),'pin '+a.source),card=el('article','','note '+a.source+' '+a.status);
      marker.style.left=a.x*100+'%';marker.style.top=a.y*100+'%';pages[a.page-1].append(marker);
      markers.set(a.id,marker);cards.set(a.id,card);notes.append(card);
      marker.onclick=()=>select(a.id,'marker');card.onclick=()=>{select(a.id,'card');if(manual&&!lock){
        for(const [id,n] of cards){if(n.classList.contains('manual')){n.querySelector('textarea').readOnly=id!==a.id;n.querySelector('.decisions').hidden=id!==a.id;}}
        editing=a.id;input.focus({preventScroll:true});
      }};
      const head=el('div','','notehead');head.innerHTML=manual?face:robot;head.append(el('strong',manual?'Advisor note':'AI annotation'),el('small','P.'+a.page+' · '+(i+1)));
      const input=el('textarea');input.value=a.text;input.placeholder='Write your annotation…';input.readOnly=lock||(manual&&editing!==a.id);input.setAttribute('aria-label','Annotation text');
      card.append(head,input);const size=()=>{input.style.height='auto';input.style.height=input.scrollHeight+3+'px';};size();
      input.oninput=()=>{card.lastElementChild.textContent='pending';a.text=input.value;size();a.status='pending';card.className='note '+a.source+' pending selected';progress();if(!manual)save();};
      const actions=el('div','','decisions');actions.hidden=manual&&editing!==a.id;card.append(actions,el('small',a.status));
      if(!lock)for(const [label,title,status] of manual?[['✓','Save','saved'],['✕','Remove','remove']]:[['✓','Accept','accepted'],['✕','Reject','rejected'],['↻','Reset','pending']]){
        const b=el('button',label);b.title=title;b.setAttribute('aria-label',title);actions.append(b);
        b.onclick=e=>{e.stopPropagation();if(!a.text.trim()&&['saved','accepted'].includes(status)){input.focus();return;}
          if(status==='remove')p.annotations=p.annotations.filter(v=>v!==a);else {a.status=status;if(status==='pending')a.text=a.originalAiText;}
          editing=null;save();renderNotes();};
      }
    });
    progress();for(const m of [markers,cards])m.get(selected)?.classList.add('selected');connect();
    if(focus){select(focus,'marker');cards.get(focus).querySelector('textarea').focus({preventScroll:true});}
  }
  function close(){menu?.remove();menu=null;}
  for(const page of p.pages){
    const sheet=el('section','','sheet');pages.push(sheet);inner.append(sheet);sheet.style.aspectRatio=page.width+'/'+page.height;
    if(p.pdfPath){const src='/advisor-memory/paper/page?id='+encodeURIComponent(p.id)+'&page='+page.pageNumber;
      const img=el('img');img.loading='lazy';img.alt='Page '+page.pageNumber;img.src=src;sheet.append(img);
      img.onerror=async()=>{img.remove();sheet.classList.add('fallback');if(!page.textBlocks.length){
        let detail=p.parseError||'';
        if(!detail){try{const r=await fetch(src);if(!r.ok){const d=await r.json();detail=d.error||'';}}catch{}}
        const retry=el('button','Retry Render');retry.onclick=()=>window.boot();
        const link=el('a','Open original PDF');link.href='/advisor-memory/paper/pdf?id='+encodeURIComponent(p.id);link.target='_blank';link.rel='noopener';
        sheet.append(el('p','Page preview unavailable'),detail?el('pre',detail):el('small','请在 DSH 对话中让 Agent 执行 advisor_install_pack({ setupPython: true })，或终端运行 npm run setup:advisor -- --setup-python'),retry,link);
      }};
      for(const b of page.textBlocks){const t=el('span',b.text,'block');Object.assign(t.style,{left:b.x*100+'%',top:b.y*100+'%',width:b.w*100+'%',height:b.h*100+'%'});sheet.append(t);}
    }else{
      sheet.classList.add('demo');sheet.append(el('small','ROBOTICS RESEARCH  /  MANUSCRIPT'),el('h2',page.pageNumber===1?p.title:page.title),el('i',p.firstAuthor));
      page.sections.forEach((s,i)=>{
        const block=page.textBlocks[i],section=el('div','','manuscript-section');
        section.style.top=block.y*100+'%';section.style.left=block.x*100+'%';
        section.style.width=block.w*100+'%';section.append(el('h3',s.heading),el('p',s.text));sheet.append(section);
      });
      const fig=el('figure');fig.innerHTML='<svg viewBox="0 0 320 64"><g fill="#dbe5e3" stroke="#547066"><rect x="8" y="15" width="78" height="32" rx="5"/><rect x="119" y="15" width="80" height="32" rx="5"/><rect x="234" y="15" width="78" height="32" rx="5"/><path d="M86 31h33m80 0h35"/></g><g text-anchor="middle" font-size="12"><text x="47" y="35">Sensor</text><text x="159" y="35">Encoder</text><text x="273" y="35">Policy</text></g></svg>';fig.append(el('figcaption','Figure '+page.pageNumber+'. Contact feedback pathway.'));sheet.append(fig);
    }
    sheet.oncontextmenu=e=>{if(p.status!=='waiting_for_check')return;e.preventDefault();close();const r=sheet.getBoundingClientRect(),excerpt=getSelection().toString(),x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;
      menu=el('div','','menu');const add=el('button','+ Add Annotation'),copy=el('button','Copy Excerpt');menu.append(add,copy);document.body.append(menu);
      menu.style.left=Math.min(innerWidth-menu.offsetWidth,e.clientX)+'px';menu.style.top=Math.min(innerHeight-menu.offsetHeight,e.clientY)+'px';
      add.onclick=()=>{const id=crypto.randomUUID();editing=id;p.annotations.push({id,source:'manual',page:page.pageNumber,x,y,excerpt,text:'',status:'pending'});renderNotes(id);close();};
      copy.onclick=()=>{navigator.clipboard.writeText(excerpt);close();};};
  }
  const tools=$('.tools').querySelectorAll('button'), zoomOut=$('.tools output');
  const clampZoom=n=>Math.max(.5,Math.min(3.5,n));
  function centerFocal(){const r=sheets.getBoundingClientRect();return {clientX:r.left+r.width/2,clientY:r.top+r.height/2};}
  function syncBaseWidth(){sheets.style.setProperty('--base-w',Math.max(240,sheets.clientWidth-32)+'px');connect();}
  function findAnchorSheet(fx,fy){
    const hit=document.elementFromPoint(fx,fy)?.closest?.('.sheet');
    if(hit && inner.contains(hit)) return hit;
    let best=pages[0],bestDist=Infinity;
    for(const pg of pages){const r=pg.getBoundingClientRect();const cy=r.top+r.height/2;const d=Math.abs(cy-fy);if(d<bestDist){bestDist=d;best=pg;}}
    return best;
  }
  function flushTransform(){
    raf=0;
    const s=liveZoom/layoutZoom;
    inner.style.transform=Math.abs(s-1)<1e-4 && Math.abs(tx)<.25 && Math.abs(ty)<.25?'':`translate3d(${tx}px,${ty}px,0) scale(${s})`;
    zoomOut.textContent=Math.round(liveZoom*100)+'%';
    connect();
  }
  function commitZoom(){
    clearTimeout(commitTimer);commitTimer=0;
    if(raf){cancelAnimationFrame(raf);raf=0;}
    const focal=lastFocal||centerFocal(),rView=sheets.getBoundingClientRect();
    const fx=Math.max(rView.left,Math.min(rView.right,focal.clientX));
    const fy=Math.max(rView.top,Math.min(rView.bottom,focal.clientY));
    const anchor=findAnchorSheet(fx,fy),rBefore=anchor?.getBoundingClientRect();
    const u=rBefore&&rBefore.width?(fx-rBefore.left)/rBefore.width:.5;
    const v=rBefore&&rBefore.height?(fy-rBefore.top)/rBefore.height:.5;
    layoutZoom=liveZoom;tx=0;ty=0;
    sheets.style.setProperty('--pdf-zoom',String(layoutZoom));
    inner.style.transform='';
    if(anchor){
      const rAfter=anchor.getBoundingClientRect();
      sheets.scrollLeft+=(rAfter.left+u*rAfter.width)-fx;
      sheets.scrollTop+=(rAfter.top+v*rAfter.height)-fy;
    }
    zoomOut.textContent=Math.round(layoutZoom*100)+'%';
    connect();
  }
  function zoomAt(target,clientX,clientY,immediate=false){
    const r=sheets.getBoundingClientRect(),fx=clientX??r.left+r.width/2,fy=clientY??r.top+r.height/2;
    lastFocal={clientX:fx,clientY:fy};
    const mx=fx-r.left,my=fy-r.top,sCur=liveZoom/layoutZoom;
    const ox=(sheets.scrollLeft+mx-tx)/sCur,oy=(sheets.scrollTop+my-ty)/sCur;
    liveZoom=clampZoom(target);
    const sNext=liveZoom/layoutZoom;
    tx=sheets.scrollLeft+mx-ox*sNext;ty=sheets.scrollTop+my-oy*sNext;
    if(immediate){commitZoom();return;}
    if(!raf)raf=requestAnimationFrame(flushTransform);
    clearTimeout(commitTimer);commitTimer=setTimeout(commitZoom,120);
  }
  tools[0].onclick=()=>{const c=centerFocal();zoomAt(liveZoom-.15,c.clientX,c.clientY,true);};
  tools[1].onclick=()=>{const c=centerFocal();zoomAt(liveZoom+.15,c.clientX,c.clientY,true);};
  tools[2].onclick=()=>{const c=centerFocal();zoomAt(1,c.clientX,c.clientY,true);};
  tools[3].onclick=()=>{pan=!pan;tools[3].classList.toggle('active',pan);};
  function onWheel(e){
    if(!e.ctrlKey && !e.metaKey)return;
    e.preventDefault();
    const scaleStep=e.deltaMode===1?.08:.006;
    const factor=Math.max(.75,Math.min(1.35,Math.exp(-e.deltaY*scaleStep)));
    zoomAt(liveZoom*factor,e.clientX,e.clientY);
  }
  function onGestureStart(e){e.preventDefault();gestureBase=liveZoom;lastFocal={clientX:e.clientX,clientY:e.clientY};}
  function onGestureChange(e){e.preventDefault();zoomAt(gestureBase*e.scale,e.clientX,e.clientY);}
  function onGestureEnd(e){e.preventDefault();commitZoom();}
  function touchPair(t){const dx=t[0].clientX-t[1].clientX,dy=t[0].clientY-t[1].clientY;return{dist:Math.hypot(dx,dy),x:(t[0].clientX+t[1].clientX)/2,y:(t[0].clientY+t[1].clientY)/2};}
  function onTouchStart(e){if(e.touches.length===2){e.preventDefault();const p=touchPair(e.touches);touchState={dist:p.dist,base:liveZoom};}}
  function onTouchMove(e){if(e.touches.length===2&&touchState){e.preventDefault();const p=touchPair(e.touches);zoomAt(touchState.base*(p.dist/Math.max(1,touchState.dist)),p.x,p.y);}}
  function onTouchEnd(e){if(touchState&&e.touches.length<2){touchState=null;commitZoom();}}
  function key(e){
    if(['TEXTAREA','INPUT','BUTTON'].includes(e.target.tagName))return;
    if(e.code==='Space'){space=e.type==='keydown';e.preventDefault();return;}
    if(e.type==='keydown'&&(e.metaKey||e.ctrlKey)){
      const c=centerFocal();
      if(e.key==='='||e.key==='+'){e.preventDefault();zoomAt(liveZoom+.15,c.clientX,c.clientY,true);}
      else if(e.key==='-'||e.key==='_'){e.preventDefault();zoomAt(liveZoom-.15,c.clientX,c.clientY,true);}
      else if(e.key==='0'){e.preventDefault();zoomAt(1,c.clientX,c.clientY,true);}
    }
  }
  sheets.addEventListener('wheel',onWheel,{passive:false});
  sheets.addEventListener('gesturestart',onGestureStart,{passive:false});
  sheets.addEventListener('gesturechange',onGestureChange,{passive:false});
  sheets.addEventListener('gestureend',onGestureEnd,{passive:false});
  sheets.addEventListener('touchstart',onTouchStart,{passive:false});
  sheets.addEventListener('touchmove',onTouchMove,{passive:false});
  sheets.addEventListener('touchend',onTouchEnd,{passive:false});
  sheets.onpointerdown=e=>{if((pan||space)&&e.button===0){drag=[e.clientX,e.clientY,sheets.scrollLeft,sheets.scrollTop];sheets.setPointerCapture(e.pointerId);e.preventDefault();}};
  sheets.onpointermove=e=>{if(drag){sheets.scrollLeft=drag[2]+drag[0]-e.clientX;sheets.scrollTop=drag[3]+drag[1]-e.clientY;}};
  sheets.onpointerup=()=>drag=null;const outside=e=>{if(!menu?.contains(e.target))close();};
  document.addEventListener('pointerdown',outside);onkeydown=onkeyup=key;notes.onscroll=sheets.onscroll=connect;
  const observer=new ResizeObserver(syncBaseWidth);observer.observe(sheets);observer.observe(panes);
  sheets.style.setProperty('--pdf-zoom','1');syncBaseWidth();zoomOut.textContent='100%';renderNotes();
  return ()=>{clearTimeout(commitTimer);if(raf)cancelAnimationFrame(raf);observer.disconnect();sheets.removeEventListener('wheel',onWheel);sheets.removeEventListener('gesturestart',onGestureStart);sheets.removeEventListener('gesturechange',onGestureChange);sheets.removeEventListener('gestureend',onGestureEnd);sheets.removeEventListener('touchstart',onTouchStart);sheets.removeEventListener('touchmove',onTouchMove);sheets.removeEventListener('touchend',onTouchEnd);document.removeEventListener('pointerdown',outside);onkeyup=onkeydown=null;close();};
}
