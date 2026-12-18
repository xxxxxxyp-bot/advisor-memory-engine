'use strict';

const {reviewWithMemory,pendingHits,coarsePurpose}=require('./mentor_review');
const {randomUUID}=require('node:crypto');

// Capture grants before starting the general review. Do not pick up grants
// made while a paper is being evaluated. Re-check again under the commit lock.
function session(ws,paper,callLlm) {
  const model=callLlm?.modelKey??callLlm?.model;
  const ancestors=ws.ancestors(paper);
  const selected=()=>ws.memory.select(paper,ancestors,{forModel:true,model});
  const items=selected().filter(item=>item.task!=='writing'||callLlm?.writingReview!==false);
  function check(){
    if(!items.length)return;
    const current=new Set(selected().map(i=>i.id));
    if((callLlm?.modelKey??callLlm?.model)!==model||items.some(i=>!current.has(i.id)))
      throw Error('Mentor authorization changed. Discarded review, please rerun.');
  }
  return async function audit(hits,{keys,getImage,tables,sourceIndex}={}) {
    check();
    const lookup=hits.map(h=>h.annotationId?h:{...h,coarsePurpose:coarsePurpose(h)});
    const links=()=>ws.memory.localEvidence(paper,ws.publicStore,lookup,items,{ancestors,model,keys});
    const local=links();
    const {decisions}=await reviewWithMemory({pages:paper.pages,hits,items,callLlm,check,
      rust:ws.memory.rust,local,getImage,tables,sourceIndex});
    return function commit(p,coverage,annotationIds,mode) {
      check();
      if(JSON.stringify(links())!==JSON.stringify(local))throw Error('Mentor evidence changed. Please rerun.');
      const authorized=new Map(items.map(m=>[m.id,m]));
      const origin=new Map(ws.memory.events().filter(e=>e.type==='proposal').map(e=>[e.id,e.sourceId]));
      coverage.memory=decisions.flatMap(({hitIndex,...d})=>{
        const annotationId=annotationIds[hitIndex];
        if(!annotationId)return [];
        const correctionId=authorized.get(d.id)?.kind==='followup'?d.id:origin.get(d.id);
        return [{...d,annotationId,...(correctionId?{correctionId,match:d.local?.memoryIds.includes(d.id)?'linked':'preference'}:{})}];
      });
      p.reviewId=randomUUID();
      p.pendingEvents=[{type:'review',id:p.reviewId,paperId:p.id,lineageId:p.lineageId,stage:p.stage,
        model,mode,decisions:coverage.memory,occurredAt:Date.now()}];
    };
  };
}

// Rebuild this view from current permissions. A historical review event is
// immutable but cannot by itself enable a stale reminder or reviewed case.
function reviewPlan(ws,paper,hits=pendingHits(paper,{rust:ws.memory.rust})) {
  const review=ws.memory.events().find(r=>r.type==='review'&&r.paperId===paper.id&&r.id===paper.reviewId);
  const model=review?.model,ancestors=ws.ancestors(paper);
  const items=model?ws.memory.select(paper,ancestors,{forModel:true,model}):[];
  const active=new Set(items.map(m=>m.id));
  const links=ws.memory.localEvidence(paper,ws.publicStore,hits,items,{ancestors,model});
  const byId=new Map(hits.map((h,i)=>[h.annotationId,links[i]]));
  const issues=paper.issueIndex&&require('./mentor_issue_memory').project(ws,paper,hits,ancestors);
  const groups=new Map(),units=[];
  for(const a of paper.annotations){
    if(a.status!=='pending'||a.source!=='ai')continue;
    const local=byId.get(a.id);
    const decisions=local?(review?.decisions||[]).filter(d=>d.annotationId===a.id&&(!d.id||active.has(d.id))&&
      (!d.local||JSON.stringify(d.local)===JSON.stringify(local))).map(d=>
        ['pass','exception'].includes(d.status)&&
        (d.sufficiency!=='complete'||!d.verification?.answers?.length||!d.evidence?.length)?
          {...d,status:'reference',sufficiency:'unconfirmed'}:d):[];
    const member={annotationId:a.id,page:a.page,decisions};
    if(issues?.has(a.id)){
      member.issues=issues.get(a.id);
      // A prior whole-comment recommendation cannot override an open
      // correction or the remaining obligations in a composite request.
      if(member.issues.some(i=>i.mentor?.outcome==='open'||member.issues.length>1&&!i.mentor)){
        for(const [j,d] of decisions.entries())if(['pass','exception'].includes(d.status))
          decisions[j]={...d,status:'reference',sufficiency:'unconfirmed'};
      }
    }
    const group=decisions.find(d=>d.status==='group');
    if(group){
      const key=group.id+'/'+group.group;
      if(!groups.has(key)){
        const unit={kind:group.group,members:[]};
        groups.set(key,unit);
        units.push(unit);
      }
      groups.get(key).members.push(member);
    } else {
      const kind=decisions.some(d=>d.status==='contradicted')?'check-table':
        decisions.some(d=>d.local?.passIds.length||d.local?.exceptionIds.length)?'compare-cases':
        decisions.some(d=>d.status==='pass'||d.status==='exception')?'check-release':'individual';
      units.push({kind,members:[member]});
    }
  }
  return {paperId:paper.id,reviewId:paper.reviewId,baseUpdatedAt:paper.updatedAt,units,
    requiredDecisions:units.reduce((n,u)=>n+u.members.length,0)};
}

module.exports={session,reviewPlan};
