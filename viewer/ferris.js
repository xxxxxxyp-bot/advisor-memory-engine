export function edition(p){
  const span=document.createElement('span');span.className='edition e'+Math.min(4,p.edition);span.textContent='Edition '+String(p.edition).padStart(2,'0');return span;
}
export function queue(title,papers,open){
  const section=document.createElement('section');
  section.innerHTML='<div class="queuehead"><h2></h2><b></b><div class="arrows"><button aria-label="Previous">↑</button><button aria-label="Next">↓</button></div></div><div class="well"><div class="dots"></div></div>';
  section.querySelector('h2').textContent=title;section.querySelector('b').textContent=papers.length;
  const well=section.querySelector('.well'), dots=well.firstChild;let index=0,down=0,swiped=false,last=0;
  const cards=papers.map(p=>{const b=document.createElement('button');b.className='paper';const name=document.createElement('strong'),author=document.createElement('small');name.textContent=p.title;author.id='review-'+p.id;author.textContent=p.reviewJob?.state==='running'?'Reviewing · '+p.reviewJob.calls+' calls':p.firstAuthor;b.append(edition(p),name,author);b.onclick=()=>{if(!swiped)open(p);};well.append(b);dots.append(document.createElement('i'));return b;});
  function draw(){cards.forEach((b,i)=>{let pos=(i-index+cards.length)%cards.length;if(pos>2)pos-=cards.length;
    b.style.transform='translateY('+(24+pos*97)+'px) scale('+(pos===0||pos===1?1:.88)+')';b.style.opacity=pos===0||pos===1?1:.35;b.tabIndex=pos===0||pos===1?0:-1;
    dots.children[i].classList.toggle('on',i===index);dots.children[i].style.marginLeft=Math.sin(i/(cards.length||1)*Math.PI)*9+'px';});}
  function move(dir){index=(index+dir+cards.length)%cards.length;draw();}
  if(cards.length>2){const [up,dn]=section.querySelectorAll('.arrows button');up.onclick=()=>move(-1);dn.onclick=()=>move(1);
    well.onwheel=e=>{e.preventDefault();if(Date.now()-last>260){move(Math.sign(e.deltaY));last=Date.now();}};
    well.onpointerdown=e=>{down=e.clientY;swiped=false;};well.onpointerup=e=>{if(Math.abs(e.clientY-down)>24){swiped=true;move(Math.sign(down-e.clientY));}};
  }else{section.querySelector('.arrows').hidden=true;dots.hidden=true;}
  if(!cards.length)well.append('No manuscripts in this queue.');draw();return section;
}
