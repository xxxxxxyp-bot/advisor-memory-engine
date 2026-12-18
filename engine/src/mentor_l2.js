'use strict';

const {targetKey}=require('./review');
const {requestPurpose}=require('./review_purpose');
const {inferPurposes,coarsePurpose}=require('./mentor_purpose');

const poles=new Map([['TRIGGERS_BLOCK','blockIds'],['SATISFIES_PASS','passIds'],['IGNORED_WHEN','exceptionIds']]);
const text=value=>typeof value==='string' && !!value.trim();
const empty=()=>({caseIds:[],blockIds:[],passIds:[],exceptionIds:[],correctionIds:[],memoryIds:[]});

// Preserve the original string form (including its idempotency key). A scoped
// decision is deliberately closed to other fields, including model grants.
function caseChoice(input) {
  if(poles.has(input) || input==='reject' || input==='revoke')return {relation:input};
  if(!poles.has(input?.relation))throw Error('Choose an explicit case relation or reject');
  const {relation,task,stage,purpose}=input;
  if(!['science','writing'].includes(task) || !text(stage) ||
      (purpose!==undefined && !text(purpose)) ||
      Object.keys(input).some(k=>!['relation','task','stage','purpose'].includes(k)))
    throw Error('Invalid case scope');
  return {relation,scope:{task,stage,...(purpose===undefined?{}:{purpose})}};
}

function caseView(rows,store,byId=new Map(rows.map(r=>[r.id,r]))) {
  const decisions=new Map(rows.filter(r=>r.type==='caseDecision').map(r=>[r.targetId,r]));
  const revoked=new Set(rows.filter(r=>r.type==='caseRevocation').map(r=>r.targetId));
  const targets=new Map();
  return rows.filter(r=>r.type==='case').map(draft=>{
    const id=draft.targetCriterionId;
    if(id&&!targets.has(id)){
      const target=store?.getNode(id);
      targets.set(id,target?.status==='active'?targetKey(target):null);
    }
    const verdict=decisions.get(draft.id);
    const current=draft.revisionOnly ? !!draft.correctionId : !!draft.targetKey && targets.get(id)===draft.targetKey;
    return {...draft,decision:byId.get(draft.sourceId),relation:verdict?.relation,
      ...(verdict?.scope?{scope:verdict.scope}:{}),
      status:revoked.has(draft.id)?'revoked':!verdict?'pending':verdict.relation==='reject'?'rejected':
        current && verdict.paperId===draft.paperId && poles.has(verdict.relation)?'approved':'historical'};
  });
}

// A rule number by itself can point to an entirely different pack. Verify a
// pinned finding or the live review's rule snapshot before attaching any IDs.
function findingKey(hit,store,keys) {
  const id=hit.rule?.id??hit.criterionId;
  if(!id || (hit.criterionId && hit.criterionId!==id) || (hit.annotationId && !hit.targetKey))return;
  const target=store?.getNode(id);
  if(target?.status!=='active' || target.severity==='IGNORE')return;
  const key=targetKey(target);
  if(keys && keys.get(id)!==key || hit.targetKey && hit.targetKey!==key)return;
  if(hit.rule?.content!==undefined) {
    // global_review projects just the declaration, without pack metadata.
    if(targetKey({...hit.rule,metadata:hit.rule.metadata??target.metadata})!==key)return;
  } else if(!keys && !hit.targetKey)return;
  return key;
}

function taskOf(hit) {
  return hit.writingRuleId || hit.category==='writing'?'writing':'science';
}

// A revision may refer to an unclassified old request. Require both the
// original passage and the concrete edit. A repeated anchor is ambiguous.
function sameRequest(hit,decision,hits,paper) {
  const quote=decision.anchor?.excerpt;
  if(!text(quote) || hit.quote!==quote || !text(hit.comment))return false;
  const goal=requestPurpose(hit.comment);
  if(![decision.original,decision.final].some(t=>text(t) && requestPurpose(t)===goal) ||
      hits.some(other=>other!==hit && other.quote===quote && text(other.comment) && requestPurpose(other.comment)===goal))
    return false;
  let anchor;
  for(const page of paper.pages)for(const [i,block] of page.textBlocks.entries()) {
    if(!block.text?.includes(quote))continue;
    if(anchor || block.text.indexOf(quote)!==block.text.lastIndexOf(quote))return false;
    anchor='p'+page.pageNumber+'#'+i;
  }
  return !!anchor && (!hit.anchor || hit.anchor===anchor);
}

// Only the already-authorized abstract items are eligible for correction
// links. A local case has independent permission and never unlocks a reminder.
function linkEvidence({rows,paper,store,hits,items,current,ancestors,keys,scope,rust}) {
  if(!text(paper.id)||!text(paper.lineageId)||!text(paper.stage)||
      Object.keys(scope).some(k=>paper[k]!==undefined && paper[k]!==scope[k]))return hits.map(empty);
  const byId=new Map(rows.map(row=>[row.id,row]));
  const replaced=new Set(rows.filter(r=>r.type==='decision' && r.previousId).map(r=>r.previousId));
  const prior=new Map(ancestors.map(p=>[p.id,new Set(p.annotations.map(a=>a.decisionId))]));
  function live(row,origin) {
    return row?.type==='decision' && row.paperId===origin.paperId && row.lineageId===origin.lineageId &&
      row.paperId!==paper.id && !replaced.has(row.id) &&
      (row.lineageId!==paper.lineageId || prior.get(row.paperId)?.has(row.id));
  }
  const cases=new Map();
  for(const c of caseView(rows,store,byId)) {
    const d=c.decision;
    if(c.status!=='approved' || c.excerptVerified!==true || !live(d,c) ||
        d.targetKey!==c.targetKey ||
        d.criterionId!==c.targetCriterionId || !text(d.anchor?.excerpt))continue;
    if(c.correctionId){
      const issue=byId.get(c.correctionId);
      if(d.decision!=='rejected'||issue?.type!=='correction'||issue.sourceId!==d.id||
          c.requestedRelation!==c.relation||!issue.evidence.length)continue;
      if(c.revisionOnly&&!prior.get(c.paperId)?.has(d.id))continue;
    } else if(!['accepted','saved'].includes(d.decision))continue;
    if(!cases.has(c.targetKey))cases.set(c.targetKey,[]);
    cases.get(c.targetKey).push(c);
  }
  const wanted=new Map(items.map(i=>[i.id,i]));
  const sources=[];
  for(const item of current) {
    const supplied=wanted.get(item.id);
    if(!supplied || Object.keys(item).some(k=>supplied[k]!==item[k]))continue;
    const row=byId.get(item.id);
    const issue=item.kind==='preference'?byId.get(row.sourceId):row;
    if(issue?.type!=='correction' || issue.paperId!==row.paperId || issue.lineageId!==row.lineageId)continue;
    const d=byId.get(issue.sourceId);
    if(live(d,issue) && d.annotationId===issue.annotationId)sources.push({item,issue,d});
  }
  // The legacy AI category "alternative" can refer to several quite
  // different edits. Interpret it only on an unedited machine suggestion.
  // Old free text stays within this process. The worker receives cue IDs.
  const originals=sources.map(({d})=>({
    comment:d.final,quote:d.anchor?.excerpt,category:d.category,purpose:d.purpose,
    coarsePurpose:d.origin==='ai' && d.original===d.final?coarsePurpose(d):undefined
  }));
  const scoped=originals.length || [...cases.values()].some(group=>group.some(c=>c.scope?.purpose));
  const purposes=scoped?inferPurposes([...hits,...originals],{rust}):[];
  return hits.map((hit,index)=>{
    const result=empty(),task=taskOf(hit),key=findingKey(hit,store,keys);
    const goal=purposes[index];
    if((hit.rule?.id || hit.criterionId || hit.targetKey) && !key)return result;
    for(const c of cases.get(key) || []) {
      if(c.revisionOnly&&(hit.writingRuleId!==c.decision.writingRuleId||!sameRequest(hit,c.decision,hits,paper)))continue;
      const limits=c.scope??{stage:'*',task:taskOf(c.decision)};
      if(limits.task!==task || (limits.stage!=='*' && limits.stage!==paper.stage) ||
          (limits.purpose!==undefined && limits.purpose!==hit.purpose && limits.purpose!==goal?.purpose))continue;
      result.caseIds.push(c.id);
      result[poles.get(c.relation)].push(c.id);
    }
    const issues=new Set();
    for(const [i,{item,issue,d}] of sources.entries()) {
      if(task!==item.task)continue;
      const old=purposes[hits.length+i];
      // An explicitly approved broad case can still match its broad scope.
      // A single correction has a narrower meaning and needs the same edit.
      if(originals[i].coarsePurpose || d.purpose || old.purpose) {
        if(!old.purpose || old.purpose!==goal.purpose)continue;
      } else if(old.reason==='ambiguous' || goal.reason==='ambiguous')continue;
      if(d.criterionId || d.targetKey) {
        if(!key || d.criterionId!==(hit.rule?.id??hit.criterionId) || d.targetKey!==key)continue;
      } else if(d.writingRuleId) {
        if(d.writingRuleId!==hit.writingRuleId)continue;
      } else if(key || hit.writingRuleId || item.kind!=='followup' || !sameRequest(hit,d,hits,paper))continue;
      issues.add(issue.id);
      result.memoryIds.push(item.id);
    }
    result.correctionIds=[...issues];
    return result;
  });
}

module.exports={caseChoice,caseView,linkEvidence};
