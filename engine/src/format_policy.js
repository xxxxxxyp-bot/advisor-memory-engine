'use strict';

// Local configuration only. No free-text notes, model grants, scientific
// criterion IDs or training examples belong in this journal.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {replace}=require('./mentor_memory');
const {defaults,validatePolicy}=require('./paper_linter');

const layers=['institution','venue','mentor','project','paper'];
function replay(rows,paperId) {
  const proposals=new Map(),approved=[];
  for(const row of rows){
    if(row.type==='proposal'){
      if(!layers.includes(row.layer)||!row.id||proposals.has(row.id)||
        (row.layer==='paper'?!row.paperId:row.paperId!==null))throw Error('Invalid format proposal');
      const overrides=validatePolicy(row.overrides);
      if(!Object.keys(overrides).length)throw Error('Missing format overrides');
      proposals.set(row.id,{...row,overrides,status:'pending'});
      continue;
    }
    const target=proposals.get(row.targetId);
    if(!target||!['approve','reject','revoke'].includes(row.type)||
      target.status!==(row.type==='revoke'?'approved':'pending'))throw Error('Invalid format decision');
    target.status={approve:'approved',reject:'rejected',revoke:'revoked'}[row.type];
    if(row.type==='approve')approved.push(target);
  }
  const applicable=p=>p.layer!=='paper'||p.paperId===paperId;
  const policy={...defaults},origin={};
  // Last approved value per field within a layer. A withdrawal reveals
  // the previous value independently for each affected field.
  for(const layer of layers)for(const p of approved){
    if(p.status!=='approved'||p.layer!==layer||!applicable(p))continue;
    Object.assign(policy,p.overrides);
    for(const key of Object.keys(p.overrides))origin[key]={layer,id:p.id};
  }
  return {policy,origin,proposals:[...proposals.values()].filter(applicable)};
}

function policyFor(ws,paperId,change){
  if(!ws.memory){
    if(change)throw Error('A mentor and project are required');
    return replay([],paperId);
  }
  return ws.withPaper(paperId,()=>{
    const file=path.join(ws.dir,'format-policies.jsonl');
    const rows=fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(JSON.parse):[];
    const current=replay(rows,paperId);
    if(!change)return current;
    const {type,targetId,layer='project',overrides}=change;
    const event={id:randomUUID(),type,at:Date.now()};
    if(type==='proposal'){
      Object.assign(event,{layer,paperId:layer==='paper'?paperId:null,overrides:validatePolicy(overrides)});
    }else{
      if(!current.proposals.some(p=>p.id===targetId))throw Error('Unknown format proposal for this scope');
      event.targetId=targetId;
    }
    rows.push(event);
    const next=replay(rows,paperId);
    replace(file,rows.map(r=>JSON.stringify(r)+'\n').join(''));
    return next.proposals.find(p=>p.id===(type==='proposal'?event.id:targetId));
  });
}
module.exports={policyFor};
