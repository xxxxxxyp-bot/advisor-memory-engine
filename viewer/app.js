import {network} from './graph3d.js';
import {queue} from './ferris.js';
import {workspace} from './pdf-review.js';
async function readJson(res){
  const raw=await res.text();
  let data={};
  try{data=raw?JSON.parse(raw):{};}catch{}
  if(!res.ok)throw Error(data.error||('Request failed (HTTP '+res.status+')'));
  return data;
}
export async function api(path,body){
  const res=await fetch('/advisor-memory/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  return readJson(res);
}
let cleanup=()=>{},navigation=0;
function message(e,persistMs=6000){notice.textContent=typeof e==='string'?e:e.message;notice.hidden=false;if(persistMs>0)setTimeout(()=>notice.hidden=true,persistMs);}
window.addEventListener('unhandledrejection',e=>message(e.reason));
async function boot(){
  const current=++navigation;
  const [g,papers]=await Promise.all([api('graph'),api('papers')]);
  if(current!==navigation)return;
  useData(g,'Desktop');counts.textContent=g.nodes.length+' Nodes · '+g.nodes.filter(n=>n.nodeType==='criterion').length+' Criteria · '+g.nodes.filter(n=>n.nodeType==='episode').length+' Anchors';
  const targetId=location.hash.slice(1);
  const summary=targetId?papers.find(p=>p.id===targetId):null;
  overview.hidden=!!summary;review.hidden=!summary;cleanup();
  if(summary){
    const full=await api('papers?id='+encodeURIComponent(summary.id));
    if(current!==navigation)return;
    cleanup=workspace(full,api);
    return;
  }
  const teardown=network(g);
  const active=papers.filter(p=>p.reviewJob?.state==='running');
  let refresh;
  async function update(){
    if(current!==navigation)return;
    const results=await Promise.allSettled(active.map(p=>api('paper/review-status?id='+encodeURIComponent(p.id)+'&jobId='+encodeURIComponent(p.reviewJob.jobId))));
    if(current!==navigation)return;
    for(const [i,result] of results.entries()){
      if(result.status==='rejected')continue;
      if(result.value.state!=='running')return boot();
      const label=document.getElementById('review-'+active[i].id);
      if(label)label.textContent='Reviewing · '+result.value.calls+' calls';
    }
    refresh=setTimeout(update,3000);
  }
  if(active.length)refresh=setTimeout(update,3000);
  cleanup=()=>{clearTimeout(refresh);teardown();};
  const open=p=>location.hash=p.id;
  queues.replaceChildren(queue('Advisor review',papers.filter(p=>p.status==='waiting_for_check'),open),queue('To Do',papers.filter(p=>p.status==='todo'),open));
  if(papers.some(p=>p.status==='finalized'))queues.append(queue('Finalized',papers.filter(p=>p.status==='finalized'),open));
}
window.boot=boot;onhashchange=boot;propose.onclick=()=>drawer.showModal();
upload.onchange=async()=>{
  const file=upload.files[0];if(!file)return;
  message('Importing '+file.name+'…',0);
  try{
    const res=await fetch('/advisor-memory/papers?filename='+encodeURIComponent(file.name),{
      method:'POST',
      headers:{'Content-Type':'application/pdf','X-Filename':encodeURIComponent(file.name)},
      body:file
    });
    const p=await readJson(res);
    if(p.parseError) message('PDF imported, but page parsing failed: '+p.parseError,0);
    else notice.hidden=true;
    location.hash=p.id;
  }finally{upload.value='';}
};
boot();
