export function network({nodes,edges}){
  const stage=document.querySelector('#stage'),canvas=stage.querySelector('canvas'),ctx=canvas.getContext('2d');
  const inspect=stage.querySelector('#inspect'),hud=stage.querySelector('#hud');
  const layers=['concept','stance','criterion','episode'], colors=['#57d3cc','#a798f7','#70adff','#e7b76e'];
  let yaw=.3,pitch=.28,zoom=1,filter=-1,selected=null,points=[],drag;
  const groups=layers.map((_,i)=>nodes.filter(n=>Math.max(0,layers.indexOf(n.nodeType))===i));
  const positions=groups.flatMap((group,i)=>group.map((n,j)=>{
    const angle=j*2.4+i, r=.13+.86*Math.sqrt((j+.5)/group.length);
    return {n,i,x:r*Math.cos(angle),z:r*Math.sin(angle),y:(1.5-i)*.23};
  }));
  // Keep layer heights fixed while relaxing connected nodes within each plane.
  const indexed=new Map(positions.map(p=>[p.n.id,p]));
  const links=edges.map(e=>[indexed.get(e.sourceId),indexed.get(e.targetId)]).filter(([a,b])=>a&&b);
  for(let step=0;step<18;step++){
    const cells=new Map();
    for(const p of positions){
      const col=Math.floor(p.x/.12),row=Math.floor(p.z/.12);
      for(let dx=-1;dx<=1;dx++)for(let dz=-1;dz<=1;dz++){
        for(const q of cells.get([p.i,col+dx,row+dz].join(','))||[]){
          const x=p.x-q.x,z=p.z-q.z,d=Math.hypot(x,z)||.001;
          if(d<.12){const push=(.12-d)*.22/d;p.x+=x*push;p.z+=z*push;q.x-=x*push;q.z-=z*push;}
        }
      }
      const key=[p.i,col,row].join(',');if(!cells.has(key))cells.set(key,[]);cells.get(key).push(p);
    }
    for(const [a,b] of links){
      const x=b.x-a.x,z=b.z-a.z;
      if(Math.hypot(x,z)>.65){a.x+=x*.003;b.x-=x*.003;a.z+=z*.003;b.z-=z*.003;}
    }
  }
  function select(p){
    selected=p;inspect.hidden=!p;
    if(p){const n=p.n,neighbors=edges.filter(e=>[e.sourceId,e.targetId].includes(n.id)).map(e=>nodes.find(v=>v.id===(e.sourceId===n.id?e.targetId:e.sourceId)));
      inspect.textContent=['L'+p.i+' · '+(n.nodeType||'concept').toUpperCase(),n.content,n.severity||n.verdict,n.triggerCondition&&'Trigger · '+n.triggerCondition,n.passCondition&&'Pass · '+n.passCondition,neighbors.length?'Neighbors':'',...neighbors.map(v=>v?.content)].filter(Boolean).join('\n');}
    draw();
  }
  function draw(){
    const w=stage.clientWidth,h=stage.clientHeight,d=devicePixelRatio;
    if(!w||!h)return;
    canvas.width=w*d;canvas.height=h*d;ctx.scale(d,d);
    function project(x,y,z){
      const xx=x*Math.cos(yaw)-z*Math.sin(yaw),zz=x*Math.sin(yaw)+z*Math.cos(yaw);
      const depth=3.8/(3.8+zz*Math.cos(pitch)-y*Math.sin(pitch));
      return {x:w/2+xx*depth*Math.min(w*.39,h*.95)*zoom,y:h*.49+(y*Math.cos(pitch)+zz*Math.sin(pitch))*depth*h*.68*zoom,depth};
    }
    function line(a,b,color){ctx.strokeStyle=color;ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();}
    for(let j=-12;j<=12;j++){const t=j/5;line(project(t,.64,-2),project(t,.64,2),'#222832');line(project(-2,.64,t),project(2,.64,t),'#222832');}
    points=positions.filter(p=>filter<0||filter===p.i).map(p=>({...p,...project(p.x,p.y,p.z)})).sort((a,b)=>a.depth-b.depth);
    const byId=new Map(points.map(p=>[p.n.id,p]));
    for(const e of edges){const a=byId.get(e.sourceId),b=byId.get(e.targetId);if(a&&b)line(a,b,selected&&[a.n,b.n].includes(selected.n)?'#a4cfff':'#44516c');}
    for(const p of points){ctx.fillStyle=colors[p.i];ctx.beginPath();ctx.arc(p.x,p.y,p.n===selected?.n?8:Math.min(5.5,3.6*p.depth),0,2*Math.PI);ctx.fill();
      if(p.n===selected?.n){ctx.fillStyle='white';ctx.fillText((p.n.content||p.n.id).slice(0,50),p.x+12,p.y);}}
    if(!points.length){ctx.fillStyle='#a7afbb';ctx.textAlign='center';ctx.fillText('No memory nodes in this view',w/2,h/2);}
    hud.querySelector('output').value=Math.round(zoom*100)+'%';
  }
  function scale(v){zoom=Math.max(.45,Math.min(3,v));draw();}
  const filters=document.querySelector('#layers');filters.replaceChildren();
  ['All','L0 Concept','L1 Stance','L2 Criteria','L3 Anchor'].forEach((s,i)=>{const b=document.createElement('button');b.textContent=s;b.classList.toggle('active',i===0);b.onclick=()=>{filter=i-1;filters.querySelector('.active').classList.remove('active');b.classList.add('active');select(null);};filters.append(b);});
  const [minus,plus,reset]=hud.querySelectorAll('button');minus.onclick=()=>scale(zoom-.1);plus.onclick=()=>scale(zoom+.1);reset.onclick=()=>{yaw=.3;pitch=.28;scale(1);};
  canvas.onwheel=e=>{e.preventDefault();scale(zoom*Math.exp(-e.deltaY*.001));};
  canvas.onpointerdown=e=>{drag={x:e.clientX,y:e.clientY,yaw,pitch};canvas.setPointerCapture(e.pointerId);};
  canvas.onpointermove=e=>{if(drag){yaw=drag.yaw+(e.clientX-drag.x)*.008;pitch=Math.max(-1,Math.min(1,drag.pitch+(e.clientY-drag.y)*.006));draw();}};
  canvas.onpointerup=e=>{if(drag&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<5)select(points.slice().reverse().find(p=>Math.hypot(p.x-e.offsetX,p.y-e.offsetY)<10));drag=null;};
  inspect.hidden=true;const observer=new ResizeObserver(draw);observer.observe(stage);draw();return ()=>observer.disconnect();
}
