'use strict';

// Private, per-child corrections. Neither proposals nor their reasons/quotes
// are projected into prompts, the public graph, or annotation status.
const {currentEntries}=require('./mentor_issues');
const {pendingHits}=require('./mentor_review');
const {sourceHash:digest}=require('./mentor_index');
const {evidence}=require('./mentor_memory');
const {targetKey}=require('./review');
const {textMap}=require('./review_inquiry');
const {isFormattingOnly}=require('./review_scope');

function targetValid(ws,a){
  const c=a.criterionId&&ws.publicStore?.getNode(a.criterionId);
  return c?.status==='active'&&c.severity!=='IGNORE'&&targetKey(c)===a.targetKey;
}
function inScope(ws,a,scope){
  // Old generated ordinal IDs have no public graph identity. Like an
  // unclassified question they may only be used inside the same lineage.
  if(scope==='revision'&&!a.targetKey&&(!a.criterionId||/^criterion:\d+$/u.test(a.criterionId)))return true;
  return targetValid(ws,a);
}
function uniqueSource(paper,a){
  if(paper.annotations.some(b=>b!==a&&b.source==='ai'&&b.excerpt===a.excerpt&&
    b.originalAiText===a.originalAiText))return false;
  const normalize=t=>t.normalize('NFKC').replace(/\s+/gu,' ').trim();
  const text=normalize(Object.values(textMap(paper.pages)).join('\n')),q=normalize(a.excerpt);
  const at=text.indexOf(q);
  return !!q&&at>=0&&text.indexOf(q,at+1)<0;
}
function find(ws,paper,annotationId,key){
  if(paper.status!=='waiting_for_check')throw Error('Expected a pending review');
  const a=paper.annotations.find(a=>a.id===annotationId);
  if(!a)throw Error('Missing annotation');
  const hits=pendingHits({...paper,annotations:[a]},{rust:ws.memory.rust});
  const [entry]=currentEntries(paper,hits);
  const issue=entry?.issues.find(i=>i.key===key);
  if(!issue)throw Error('Stale or unknown issue. Rebuild the index.');
  return {a,entry,issue};
}
function binding(paper,a){
  return digest([paper.issueEpochs?.[a.id],a.id,a.page,a.excerpt,a.text,a.originalAiText,a.evidenceRefs,
    a.criterionId,a.targetKey,a.category,a.severity,a.visualEvidence,a.visualConflict,a.peerWarning]);
}
function exactRequest(a,i){
  // Require the complete clause incl. any shared modifiers. A common
  // purpose, excerpt, criterion or ordinal position alone is insufficient.
  const normalize=t=>t.normalize('NFC').replace(/\s+/gu,' ').trim();
  const text=a.originalAiText;
  const start=text.lastIndexOf(i.context,i.start);
  const end=start+i.context.length;
  const tail=text.slice(end).trim();
  // Same-lineage reminders can survive a later independent question being
  // added or removed. Retain ALL preceding context and any conditional,
  // restrictive or scope-changing tail. Cross-paper matching is stricter.
  const independent=start>=0&&end>=i.end&&/[.?!。？！]$/u.test(i.context.trim())&&
    /^(?:Report|State|Provide|Describe|Specify|Confirm|Explain|Clarify)\b/u.test(tail)&&
    !/\b(?:only|except|unless|if|instead|above|previous|simulation|simulated|hardware|physical|real.world)\b/iu.test(tail);
  return digest([a.category,a.criterionId,a.targetKey,a.severity,a.visualConflict,a.peerWarning,
    !!a.visualEvidence,normalize(independent?text.slice(0,end):text),normalize(a.excerpt),i.purpose,i.object,
    normalize(i.text),normalize(i.context),i.facet,i.conditional,i.alternative]);
}
function states(rows){
  const state=new Map();
  for(const r of rows){
    if(r.type==='issueDecision')state.set(r.targetId,r.action);
    if(r.type==='issueRevocation')state.set(r.targetId,'revoke');
  }
  return state;
}
function propose(ws,paper,input){
  const {annotationId,key,outcome,reason,scope='revision'}=input;
  const {a,entry,issue}=find(ws,paper,annotationId,key);
  if(isFormattingOnly(issue)||isFormattingOnly(a))throw Error('Use a separate format policy for typesetting changes');
  if(!['resolved','open','dismissed'].includes(outcome)||!['project','revision'].includes(scope)||
    typeof reason!=='string'||!reason.trim()||input.allowModel||
    !inScope(ws,a,scope)||scope==='project'&&!issue.purpose)throw Error('Invalid issue correction or scope');
  const quotes=input.evidence??[];
  if(!Array.isArray(quotes)||(!quotes.length&&outcome!=='open')||
    quotes.some(q=>typeof q?.quote!=='string'||!/[\p{L}\p{N}]/u.test(q.quote)))throw Error('Expected current paper evidence');
  const proof=evidence(paper,quotes,ws.memory.rust);
  const rows=ws.memory.events();
  const state=states(rows);
  const prior=rows.filter(r=>r.type==='issueProposal'&&r.paperId===paper.id&&r.annotationId===annotationId&&
    r.key===key&&r.fingerprint===entry.fingerprint&&r.hash===paper.issueIndex.hash&&r.binding===binding(paper,a));
  const data={paperId:paper.id,lineageId:paper.lineageId,stage:paper.stage,annotationId,key,scope,
    fingerprint:entry.fingerprint,hash:paper.issueIndex.hash,binding:binding(paper,a),request:exactRequest(a,issue),
    parentHash:digest(a.originalAiText),
    unique:entry.issues.filter(i=>exactRequest(a,i)===exactRequest(a,issue)).length===1,
    outcome,reason,evidence:proof};
  const last=prior.at(-1);
  const active=last&&!['reject','revoke'].includes(state.get(last.id));
  const id=digest(['issueProposal',data,prior.length-(active?1:0)]);
  if(active&&last.id!==id)throw Error('Reject or revoke the previous correction first');
  return ws.memory.commit([{type:'issueProposal',id,...data}])[0];
}
function decide(ws,paper,targetId,action){
  const rows=ws.memory.events();
  const draft=rows.find(r=>r.type==='issueProposal'&&r.id===targetId&&r.paperId===paper.id);
  const state=states(rows).get(targetId);
  if(!draft||!['approve','reject','revoke'].includes(action)||
    (action==='revoke'?!['approve','revoke'].includes(state):state&&state!==action))
    throw Error('Invalid issue decision');
  if(action==='approve'&&!state){
    const {a,entry,issue}=find(ws,paper,draft.annotationId,draft.key);
    if(isFormattingOnly(issue)||isFormattingOnly(a))throw Error('Use a separate format policy for typesetting changes');
    if(draft.hash!==paper.issueIndex.hash||entry.fingerprint!==draft.fingerprint||
      binding(paper,a)!==draft.binding||draft.request!==exactRequest(a,issue)||
      !inScope(ws,a,draft.scope))throw Error('Stale issue proposal');
    evidence(paper,draft.evidence,ws.memory.rust);
  }
  const type=action==='revoke'?'issueRevocation':'issueDecision';
  return ws.memory.commit([{type,id:digest([type,targetId]),paperId:paper.id,targetId,action}])[0];
}

function project(ws,paper,hits,ancestors){
  const rows=ws.memory.events(),state=states(rows);
  const entries=currentEntries(paper,hits);
  const annotations=new Map(paper.annotations.map(a=>[a.id,a]));
  const counts=new Map(),byRequest=new Map();
  for(const e of entries)for(const issue of e.issues){
    const key=exactRequest(annotations.get(e.annotationId),issue);
    counts.set(key,(counts.get(key)||0)+1);
  }
  const drafts=rows.filter(r=>r.type==='issueProposal'&&state.get(r.id)==='approve'&&counts.has(r.request));
  const parents=new Set(ancestors.map(a=>a.id));
  const sources=new Map((drafts.some(d=>d.paperId!==paper.id)?ws.ensureSeeded():[]).map(p=>[p.id,p]));
  const hashes=new Map();
  for(const d of drafts){
    if(d.paperId!==paper.id){
      const src=sources.get(d.paperId);
      const a=src?.annotations.find(a=>a.id===d.annotationId);
      if(!d.unique||src?.status!=='finalized'||a?.source!=='ai'||!a.decisionId||binding(src,a)!==d.binding||
        !uniqueSource(src,a)||!inScope(ws,a,d.scope))continue;
      if(d.scope==='revision'?!parents.has(d.paperId):d.scope!=='project'||d.stage!==paper.stage||
        paper.lineageId===d.lineageId)continue;
      if(!hashes.has(src.id))hashes.set(src.id,digest(textMap(src.pages)));
      if(hashes.get(src.id)!==d.hash)continue;
    }
    if(!byRequest.has(d.request))byRequest.set(d.request,[]);
    byRequest.get(d.request).push(d);
  }
  const result=new Map();
  for(const entry of entries){
    const a=annotations.get(entry.annotationId);
    result.set(a.id,entry.issues.map(issue=>{
      if(isFormattingOnly(a)||isFormattingOnly(issue))return issue;
      const request=exactRequest(a,issue);
      const approvals=(byRequest.get(request)||[]).filter(d=>inScope(ws,a,d.scope)&&
        (d.scope==='revision'||d.parentHash===digest(a.originalAiText)));
      const current=approvals.find(d=>d.paperId===paper.id&&d.annotationId===a.id&&d.key===issue.key&&
        d.binding===binding(paper,a)&&d.fingerprint===entry.fingerprint&&d.hash===paper.issueIndex.hash);
      if(current)return {...issue,mentor:{id:current.id,outcome:current.outcome,evidence:current.evidence}};
      if(!issue.purpose||counts.get(request)!==1)return issue;
      const earlier=approvals.filter(d=>d.paperId!==paper.id);
      // Conflicting precedents and repeated requests stay undecided.
      if(!earlier.length||new Set(earlier.map(d=>d.outcome)).size!==1||!uniqueSource(paper,a))return issue;
      return {...issue,references:earlier.map(d=>({id:d.id,previousOutcome:d.outcome}))};
    }));
  }
  return result;
}
module.exports={project,propose,decide};
