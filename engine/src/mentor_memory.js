'use strict';
// Edition 14. The host chooses the principal. A paper, a model response and
// a request body can never select the archive that will be searched.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { projectMemory } = require('./mentor_projection');
const { targetKey } = require('./review');
const { caseChoice, caseView, linkEvidence } = require('./mentor_l2');
const { verifySpans } = require('./mentor_spans');
const { textMap } = require('./review_inquiry');
const {isFormattingOnly}=require('./review_scope');

function formatReminder(row){
  return isFormattingOnly([row.attention,row.trigger,row.pass,row.exception].filter(Boolean).join(' '));
}
function academicOnly(guard){
  if(guard)throw Error('Use a separate format policy for typesetting changes');
}
// Keep the full audit trail and allow revocation. Old format decisions and
// downstream grants cannot authorize an academic reminder or a release.
function academicRows(rows){
  const blocked=new Set();
  for(const row of rows){
    if((row.type==='decision'&&isFormattingOnly({...row,text:row.final}))||
       (['correction','proposal'].includes(row.type)&&formatReminder(row))||
       blocked.has(row.sourceId)||blocked.has(row.correctionId)||blocked.has(row.targetId))
      blocked.add(row.id);
  }
  return rows.filter(r=>!blocked.has(r.id));
}

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function required(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw Error('Missing ' + name);
  return value;
}
function identity(dir, {mentorId, projectId}) {
  if (mentorId === undefined && projectId === undefined) return null;
  const scope = Object.freeze({
    mentorId:required(mentorId,'mentorId'), projectId:required(projectId,'projectId')
  });
  return {scope, root:path.join(dir,'projects',digest(scope))};
}
function replace(file, data) {
  const tmp = file + '.' + randomUUID();
  const fd = fs.openSync(tmp,'wx',0o600);
  try {
    fs.writeFileSync(fd,data);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp,file);
}
function evidence(paper,rows,rust) {
  if(!rows.length)return [];
  const queries=rows.map(row=>({anchor:row?.ref,quote:required(row?.quote,'evidence quote')}));
  return verifySpans(textMap(paper.pages),queries,{rust}).map(span=>{
    if(!span)throw Error('Evidence must quote this paper at its cited block');
    // Keep single-block journal entries backward compatible. For a span
    // retain every block and the actual text, including PDF line breaks.
    return {ref:span.anchor,quote:span.quote,...(span.refs.length>1?{refs:span.refs}:{})};
  });
}
function authorization(input) {
  const {allowModel=false,model}=input;
  if (typeof allowModel !== 'boolean') throw Error('allowModel must be boolean');
  return allowModel ? {allowModel,model:required(model,'authorized model')} : {allowModel};
}
function reminder(input) {
  if (!['writing','science'].includes(input.task)) throw Error('Unknown review task');
  return {task:input.task,attention:required(input.attention,'attention'),trigger:required(input.trigger,'trigger'),
    pass:required(input.pass,'pass'),exception:required(input.exception,'exception')};
}
function source(paper) {
  return {paperId:paper.id,lineageId:paper.lineageId,edition:paper.edition};
}
function decision(paper,a,previous) {
  const reviewed=['accepted','rejected','saved'].includes(a.status);
  if (!reviewed && !previous?.decisionId) return;
  if (previous?.decisionId && previous.status===a.status && previous.text===a.text &&
      previous.criterionId===a.criterionId && previous.targetKey===a.targetKey && previous.writingRuleId===a.writingRuleId &&
      previous.page===a.page && previous.excerpt===a.excerpt && previous.x===a.x && previous.y===a.y) {
    a.decisionId=previous.decisionId;
    return;
  }
  const id=randomUUID();
  if (reviewed) a.decisionId=id;
  else delete a.decisionId;
  return {type:'decision',id,...source(paper),annotationId:a.id,previousId:previous?.decisionId,
    reviewId:paper.reviewId,origin:a.source,original:a.originalAiText??null,final:a.text,decision:a.status,
    anchor:{page:a.page,x:a.x,y:a.y,excerpt:a.excerpt},criterionId:a.criterionId,targetKey:a.targetKey,writingRuleId:a.writingRuleId,
    category:a.category,purpose:a.purpose,
    memoryIds:a.memoryIds,occurredAt:Date.now()};
}

class MentorMemory {
  constructor(dir,scope,rust) {
    this.dir=dir;
    this.scope=scope;
    this.file=path.join(dir,'mentor-events.jsonl');
    this.rust=rust;
  }

  // Serialize short, synchronous read/modify/write sections, never LLM/PDF work.
  // Link a fully written owner file so a reader never sees an empty PID.
  exclusive(fn) {
    if (this.locked) return fn();
    fs.mkdirSync(this.dir,{recursive:true,mode:0o700});
    const lock=path.join(this.dir,'.mentor.lock');
    const owner=lock+'.'+randomUUID();
    fs.writeFileSync(owner,String(process.pid),{flag:'wx',mode:0o600});
    try {
      try { fs.linkSync(owner,lock); }
      catch (err) {
        if (err.code!=='EEXIST') throw err;
        const pid=Number(fs.readFileSync(lock,'utf8'));
        try { process.kill(pid,0); }
        catch (e) {
          if (e.code!=='ESRCH') throw e;
          fs.unlinkSync(lock);
          fs.linkSync(owner,lock);
        }
        if (fs.statSync(owner).ino!==fs.statSync(lock).ino) throw Error('Mentor archive busy. Retry.');
      }
      this.locked=true;
      try { return fn(); }
      finally { this.locked=false; fs.unlinkSync(lock); }
    } finally { fs.unlinkSync(owner); }
  }

  events() {
    if (!fs.existsSync(this.file)) return [];
    const rows=fs.readFileSync(this.file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
    const seen=new Set();
    for (const row of rows) {
      if (row.mentorId!==this.scope.mentorId || row.projectId!==this.scope.projectId ||
          !row.id || seen.has(row.id)) throw Error('Invalid mentor event log');
      seen.add(row.id);
    }
    return rows;
  }

  // Immutable rows. Commit a complete batch by rename to avoid a partial
  // split or (more importantly) silently skipping a torn revocation record.
  commit(batch) {
    return this.exclusive(()=>{
      const rows=this.events(), byId=new Map(rows.map(row=>[row.id,row]));
      const saved=batch.map(input=>{
        const row={...input,...this.scope};
        const prior=byId.get(row.id);
        if (prior) {
          const {recordedAt,...data}=prior;
          if (digest(data)!==digest(row)) throw Error('Conflicting mentor operation');
          return prior;
        }
        row.recordedAt=Date.now();
        rows.push(row);
        byId.set(row.id,row);
        return row;
      });
      if (batch.length) replace(this.file,rows.map(row=>JSON.stringify(row)+'\n').join(''));
      return saved;
    });
  }

  record(paper,{annotationId,issues,reason}) {
    const annotation=paper.annotations.find(a=>a.id===annotationId);
    if (!annotation?.decisionId || !['saved','accepted','rejected'].includes(annotation.status))
      throw Error('Review the annotation before recording a correction');
    if (!Array.isArray(issues) || !issues.length) throw Error('Missing issues');
    academicOnly(isFormattingOnly(annotation)||issues.some(formatReminder));
    const sourceId=annotation.decisionId;
    const keys=new Set();
    const proofs=evidence(paper,issues.flatMap(i=>i.evidence??[]),this.rust);
    let nextProof=0;
    const batch=issues.map(issue=>{
      const key=required(issue.key,'issue key');
      if (keys.has(key)) throw Error('Duplicate issue key');
      keys.add(key);
      if (!['open','dismissed','resolved','unknown'].includes(issue.outcome)) throw Error('Invalid outcome');
      const grant=authorization(issue);
      if (grant.allowModel && issue.outcome!=='open') throw Error('Only open issues can be sent for follow-up');
      const issueId=digest([paper.lineageId,sourceId,key]);
      return {type:'correction',id:issueId,...source(paper),sourceId,annotationId,issueId,key,
        outcome:issue.outcome,reason:issue.reason??reason??null,
        evidence:(issue.evidence||[]).map(()=>proofs[nextProof++]),...grant,
        ...(issue.attention || grant.allowModel ? reminder(issue) : {})};
    });
    const prior=this.events().filter(row=>row.type==='correction' && row.sourceId===sourceId);
    if (prior.length && (prior.length!==batch.length || prior.some(row=>!keys.has(row.key))))
      throw Error('Correction already split. Review the decision again before replacing it.');
    return this.commit(batch);
  }

  // Cases refer back to the local decision. Neither the public graph nor the
  // model receives a copy of the excerpt, even after the association is approved.
  caseDrafts(paper,store) {
    const drafts=[],queries=[];
    for(const a of paper.annotations) {
      if(isFormattingOnly(a))continue;
      if(!a.criterionId || !a.targetKey || !a.decisionId || !a.excerpt?.trim() ||
          !['accepted','saved'].includes(a.status))continue;
      const target=store?.getNode(a.criterionId);
      if(isFormattingOnly(target))continue;
      if(target?.status!=='active' || targetKey(target)!==a.targetKey)throw Error('stale target');
      const id=digest(['case',paper.id,a.decisionId,a.targetKey]);
      const draft={type:'case',id,...source(paper),action:'append',sourceId:a.decisionId,
        targetCriterionId:a.criterionId,targetKey:a.targetKey,excerptVerified:false};
      drafts.push(draft);
      const page=paper.pages.find(p=>p.pageNumber===a.page);
      page?.textBlocks.forEach((_,i)=>{
        const anchor='p'+a.page+'#'+i;
        if(!a.evidenceRefs?.length || a.evidenceRefs.includes(anchor))
          queries.push({draft,anchor,quote:a.excerpt});
      });
    }
    const matches=new Map();
    if(queries.length)verifySpans(textMap(paper.pages),queries,{rust:this.rust}).forEach((span,i)=>{
      if(!span)return;
      const {draft}=queries[i];
      // Multiple possible anchors cannot establish which passage was reviewed.
      matches.set(draft,matches.has(draft)?null:span.refs);
    });
    for(const [draft,refs] of matches)if(refs)Object.assign(draft,{excerptVerified:true,excerptRefs:refs});
    return drafts;
  }

  // A rejection alone is ambiguous. A mentor can explicitly nominate one
  // evidenced correction, even after finalization. Approval is separate.
  proposeRelease(paper,correctionId,relation,store) {
    const issue=academicRows(this.events()).find(r=>r.id===correctionId&&r.type==='correction'&&r.paperId===paper.id);
    const a=issue&&paper.annotations.find(a=>a.decisionId===issue.sourceId&&a.id===issue.annotationId);
    if(paper.status!=='finalized'||a?.source!=='ai'||a.status!=='rejected'||!a.excerpt?.trim()||
       typeof issue.reason!=='string'||!issue.reason.trim()||!issue.evidence.length||
       issue.evidence.some(e=>!/[\p{L}\p{N}]/u.test(e.quote))||
       !(relation==='SATISFIES_PASS'&&issue.outcome==='resolved'||relation==='IGNORED_WHEN'&&issue.outcome==='dismissed'))
      throw Error('Expected a finalized, explicitly explained rejection with evidence and matching relation');
    const revisionOnly=!a.criterionId&&!a.targetKey;
    if(!revisionOnly){
      const target=store?.getNode(a.criterionId);
      academicOnly(isFormattingOnly(target));
      if(target?.status!=='active'||targetKey(target)!==a.targetKey)throw Error('stale target');
    }
    const spans=evidence(paper,issue.evidence,this.rust);
    const id=digest(['release',paper.id,correctionId,relation]);
    return this.commit([{type:'case',id,...source(paper),action:'append',sourceId:a.decisionId,
      correctionId,requestedRelation:relation,revisionOnly,
      ...(!revisionOnly?{targetCriterionId:a.criterionId,targetKey:a.targetKey}:{}),
      excerptVerified:true,excerptRefs:[...new Set(spans.flatMap(s=>s.refs??[s.ref]))]}])[0];
  }

  decideCase(targetId,input,store) {
    return this.exclusive(()=>{
      const choice=caseChoice(input);
      const rows=this.events();
      const draft=rows.find(r=>r.type==='case' && r.id===targetId);
      if(!draft)throw Error('Unknown case proposal');
      if(choice.relation==='revoke') {
        const prior=rows.find(r=>r.type==='caseDecision' && r.targetId===targetId);
        if(!prior || prior.relation==='reject')throw Error('Invalid case transition');
        return this.commit([{type:'caseRevocation',id:digest(['caseRevocation',targetId]),
          targetId,paperId:draft.paperId}])[0];
      }
      if(rows.some(r=>r.type==='caseRevocation' && r.targetId===targetId))throw Error('Case revoked');
      if(choice.relation!=='reject')academicOnly(!academicRows(rows).includes(draft));
      const target=draft.revisionOnly?null:store?.getNode(draft.targetCriterionId);
      if(draft.requestedRelation && !['reject',draft.requestedRelation].includes(choice.relation))
        throw Error('Release relation does not match correction');
      if(choice.relation!=='reject' && !draft.revisionOnly && (target?.status!=='active' || targetKey(target)!==draft.targetKey))
        throw Error('stale target');
      return this.commit([{type:'caseDecision',id:digest(['caseDecision',targetId]),targetId,
        paperId:draft.paperId,...choice}])[0];
    });
  }

  cases(store) {
    return caseView(this.events(),store);
  }

  // Recheck grants and L2 decisions on the same immutable journal snapshot.
  // The result is local provenance only, never evidence about this manuscript.
  localEvidence(paper,store,hits,items=[],{ancestors=[],model,keys}={}) {
    if(!hits.length)return [];
    const rows=academicRows(this.events());
    const current=model && items.length?this.#select(rows,paper,ancestors,{forModel:true,model}):[];
    return linkEvidence({rust:this.rust,rows,paper,store,hits,items,current,ancestors,keys,scope:this.scope});
  }

  propose(paper,sourceId,input) {
    academicOnly(formatReminder(input));
    const rows=academicRows(this.events());
    const issue=rows.find(r=>r.id===sourceId && r.type==='correction');
    if (!issue || paper.status!=='finalized' || issue.paperId!==paper.id ||
        !paper.annotations.some(a=>a.decisionId===issue.sourceId)) throw Error('Expected a current correction on a finalized paper');
    const body={...reminder(input),stage:required(input.stage,'stage')};
    // Local prioritization is a separate, explicit opt-in. Do not infer
    // importance from an exception, dismissal or past model permission.
    if(input.prioritize!==undefined&&typeof input.prioritize!=='boolean')throw Error('Invalid priority flag');
    if(input.prioritize)body.prioritize=true;
    // Identity includes the exact approved declaration. A new version requires
    // a new proposal. Repeating the original operation cannot undo a revoke.
    const id=digest([this.scope,sourceId,input.operationId??body]);
    return this.commit([{type:'proposal',id,...source(paper),sourceId,...body}])[0];
  }

  decide(targetId,type,input={}) {
    if(!['approve','reject','revoke'].includes(type))throw Error('Invalid preference action');
    return this.exclusive(()=>{
      const rows=this.events();
      const proposal=rows.find(e=>e.type==='proposal' && e.id===targetId);
      if (!proposal) throw Error('Unknown project preference');
      if(type==='approve')academicOnly(!academicRows(rows).includes(proposal));
      const decision=rows.find(e=>e.targetId===targetId && ['approve','reject'].includes(e.type));
      const revoked=rows.some(e=>e.targetId===targetId && e.type==='revoke');
      if (type==='revoke' ? decision?.type!=='approve' : revoked || decision && decision.type!==type)
        throw Error('Invalid preference transition');
      const id=digest([targetId,type]);
      return this.commit([{type,id,targetId,paperId:proposal.paperId,reason:input.reason??null,
        ...(type==='approve'?authorization(input):{})}])[0];
    });
  }

  select(paper,ancestors,options) {
    return this.#select(academicRows(this.events()),paper,ancestors,options);
  }

  #select(rows,paper,ancestors,{forModel=false,model}={}) {
    const byId=new Map(rows.map(r=>[r.id,r]));
    const active=new Set(ancestors.flatMap(p=>p.annotations.map(a=>a.decisionId).filter(Boolean)));
    const split=new Set(rows.filter(r=>r.type==='correction').map(r=>r.sourceId));
    const projection=[];
    for (const row of rows) {
      if (['review','case','caseDecision','caseRevocation','reconfirm','issueProposal','issueDecision','issueRevocation'].includes(row.type))continue;
      if (row.type==='decision') {
        // Unsplit reviews stay local. A rejection with no reason cannot
        // become a PASS, and a re-edited decision loses its follow-up.
        if (active.has(row.id) && !split.has(row.id) && ['saved','accepted'].includes(row.decision))
          projection.push({...row,type:'correction',outcome:'open',issueId:row.id,allowModel:false});
        continue;
      }
      if (row.type==='correction' && row.lineageId===paper.lineageId && !active.has(row.sourceId)) continue;
      projection.push(forModel && row.allowModel && row.model!==model ? {...row,allowModel:false} : row);
    }
    const query={...this.scope,...source(paper),stage:paper.stage,ancestors:ancestors.map(a=>a.id),forModel};
    if (!projection.length)return forModel?[]:{followups:[],preferences:[]};
    const ids=projectMemory(projection,query,{rust:this.rust});
    const lookup=id=>byId.get(id);
    if (!forModel) return {followups:ids.followups.map(id=>{
      const row=lookup(id);
      return {id,issue:row.type==='correction'?row:null,decision:row.type==='decision'?row:lookup(row.sourceId)};
    }),preferences:ids.preferences.map(lookup)};
    const approvals=new Map(rows.filter(r=>r.type==='approve').map(r=>[r.targetId,r]));
    const allowed=(id,kind)=>{
      const row=lookup(id);
      const grant=kind==='preference'?approvals.get(id):row;
      if (!model || !grant?.allowModel || grant.model!==model) throw Error('Invalid model authorization');
      // Do not forward reasons, source paper identifiers, excerpts or images.
      return {id,kind,...reminder(row)};
    };
    return [...ids.followups.map(id=>allowed(id,'followup')),...ids.preferences.map(id=>allowed(id,'preference'))];
  }

  resolve(paper,ancestors,targetId,input) {
    const id=digest([paper.id,targetId,'resolve']);
    if (!this.events().some(e=>e.id===id) && !this.select(paper,ancestors).followups.some(f=>f.id===targetId))
      throw Error('Not an open issue in this revision');
    return this.commit([{type:'resolve',id,...source(paper),targetId,evidence:evidence(paper,[input],this.rust)[0],
      reason:required(input.reason,'reason')}])[0];
  }
}
module.exports={MentorMemory,identity,decision,replace,evidence};
