'use strict';
const {explicitAnswer,splitRequests}=require('./review_requests');
const {requestPurpose}=require('./review_purpose');

// A lead is eligible for a separate author reply, never for publication by
// this check alone. Work from the printed method, not the model's paraphrase.
const clean=s=>s.normalize('NFKC').replace(/(\p{L})-\s*\r?\n\s*(?=\p{L})/gu,'$1')
  .replace(/\s+/gu,' ').trim().toLowerCase();
const external=/\b(?:supplement(?:ary|al)?|supporting information|appendix|accompanying code)\b/i;
const methods=[
  {
    topic:/relative[- ]error/i,
    trigger:/\brelative[- ]error\b[^%.]*?\d+(?:\.\d+)?\s*%/i,
    answered:/denominator (?:is|was|of|for) (?:the )?(?:relative|measured|reference|true|actual)|relative[- ]error.*(?:denominator|defined as|divid|normali[sz]|ratio of|relative to|\beq\.|\/|=)/i,
    request:'What quantity normalizes the reported relative error, and over which observations is it aggregated?',
    reason:'A sample count and a percentage do not identify the reference quantity in a relative error.'
  },
  {
    topic:/reference[- ]governor/i,
    trigger:/\b(?:controllers?|trials?|hardware|experiments?)\b.*\breference[- ]governor\b/i,
    answered:/governor.*(?:updates?|law|algorithm|settings|gains?|defined|given by|equation|\beq\.|=|\[\d)|(?:update|law|parameters|settings|algorithm) (?:of|for) (?:the )?(?:reference )?governor/i,
    request:'How does the reference governor update the reference in the reported trials, and which constraints and settings determine that update?',
    reason:'Trial outcomes do not identify the governor update. A separate simulated controller can use different settings.'
  },
  {
    topic:/loss weights?|rotation weight/i,
    trigger:/\b(?:greater|more|higher|lower) (?:loss )?weight (?:on|for)\b/i,
    answered:/(?:loss|rotation|training) weights?\s*(?:[=:]|of |is |was |were |set to )?\s*\d|(?:weighted|loss|weights?).*\d+\s*:\s*\d+|(?:loss weights?|weighting schedule).*(?:defined|specified|given) (?:by|in)/i,
    request:'Which numerical loss weights or schedule, optimizer and learning rate were used for training?',
    reason:'A qualitative priority among loss terms and a checkpoint criterion do not specify the training objective.'
  },
  {
    topic:/reference labels|label generation|velocity thresholds|decision boundaries/i,
    trigger:/\b(?:samples?|observations?)\b.*\b(?:labe[l]+ed|classified)\b.*\bvelocity\b/i,
    answered:/(?:velocity|sliding|onset|labell?ing|reference labels?).*(?:threshold|cutoff|[<>≤≥]|\d+\s*(?:m|mm)\s*\/\s*s)|(?:threshold|cutoff) (?:of|for) (?:the )?(?:relative )?velocity/i,
    request:'What velocity thresholds and time scales determine the reference labels?',
    reason:'The signals used for labelling do not determine their decision boundaries.'
  }
];

function printedSentence(text,match){
  return text.split(/(?<=[.!?。！？])\s+/u).find(sentence=>match(clean(sentence)))?.trim();
}

// Only recover an ellipsis when every part occurs in order in the same
// printed passage. Never use the ellipsis itself as a citation.
function abbreviatedQuote(quote,text){
  const fold=s=>clean(s).replace(/[-\s]/gu,'');
  const parts=String(quote||'').split(/\.{3}|…/u).map(fold).filter(Boolean);
  if(parts.length<2)return false;
  const full=fold(text);
  let cursor=0;
  for(const part of parts){
    const index=full.indexOf(part,cursor);
    if(index<0)return false;
    cursor=index+part.length;
  }
  return true;
}

function methodEvidence(record,method,manuscript,passages){
  if(!record.editorAudit || record.answerAudit?.some(a=>a.verified&&['answered','dismiss'].includes(a.status)))return;
  if(passages.some(s=>method.answered.test(s) || (external.test(s)&&method.topic.test(s))))return;
  const refs=(record.refs||[]).filter(ref=>typeof manuscript[ref]==='string');
  // Prefer the detailed protocol over the abstract when both mention it.
  refs.sort((a,b)=>Number(/controllers? (?:were |was )?tested/i.test(manuscript[b]))-
    Number(/controllers? (?:were |was )?tested/i.test(manuscript[a])));
  for(const ref of refs){
    const quote=printedSentence(manuscript[ref],t=>method.trigger.test(t));
    if(!quote)continue;
    if(record.status==='unverified' && (record.editorAudit.status!=='keep' ||
        record.editorAudit.ref!==ref || !abbreviatedQuote(record.editorAudit.quote,quote)))continue;
    return {ref,quote,request:method.request,reason:method.reason};
  }
}

function scopeEvidence(record,manuscript){
  const scope=record.scopeAudit,editor=record.editorAudit;
  if(record.status!=='drop'||scope?.keep?.length!==0||editor?.status!=='keep'||editor.availability!=='unknown')return;
  // A failed rubric binding can coexist with a valid operational question.
  // Require both an independently verified open answer and an editorial keep.
  if(!/no (?:literal |direct |proof |tentative)*(?:trigger|criterion|rule|binding|quote)|without a criterion|not (?:tied|bound) to/i.test(scope.reason) ||
      /reconfirmation|explicit (?:answer|closed)|no distinct operational gap|not a distinct operational gap/i.test(scope.reason))return;
  for(const a of record.answerAudit||[]){
    if(!a.verified||a.availability!=='unknown'||!['missing','partial'].includes(a.status)||
       ![a.gap,a.impact,a.quote,a.residual].every(s=>typeof s==='string'&&s.trim()))continue;
    if(external.test(a.answer)||/\brecords?\b|\bcache\b|fixed evaluation camera/i.test(a.residual)||
       splitRequests(a.residual).some(q=>explicitAnswer(q,manuscript,record.refs||[])))continue;
    if(!manuscript[a.ref])continue;
    const quote=manuscript[a.ref].includes(a.quote)?a.quote:
      printedSentence(manuscript[a.ref],t=>t.replace(/-/g,'').includes(clean(a.quote).replace(/-/g,'')));
    if(quote)return {ref:a.ref,quote,request:a.residual,reason:a.impact};
  }
}

function flagPendingRestores({records,accepted,manuscript,blocks,unreadPages=[]}){
  const pending=[];
  if(unreadPages.length)return pending;
  const passages=Object.values(manuscript).flatMap(t=>clean(t).split(/(?<=[.!?])\s+/u));
  const candidates=[...records.values()].filter(r=>['drop','unverified'].includes(r.status)&&
    !r.restoreEvidence&&!accepted.has(r.id)&&!['local','visual'].includes(r.source)&&
    !['submission','writing'].includes(r.category)&&!external.test(r.reason));
  // One proposed question per operation and source. Prefer the independent
  // method lead, which excludes ancillary requests already closed elsewhere.
  candidates.sort((a,b)=>Number(b.source==='method-check')-Number(a.source==='method-check'));
  for(const r of candidates){
    const method=methods.find(m=>m.topic.test(r.issue)||m.topic.test(r.editorAudit?.action));
    const evidence=r.source==='method-check'?
      method&&methodEvidence(r,method,manuscript,passages):scopeEvidence(r,manuscript);
    if(!evidence||!blocks.has(evidence.ref))continue;
    const {ref,request}=evidence;
    if([...accepted.values()].some(h=>h.anchor===ref&&(clean(h.comment)===clean(request)||
        (method&&method.topic.test(h.comment))))||
        [...records.values()].some(row=>row.restoreEvidence?.ref===ref&&(row.restoreEvidence.request===request||
          (method&&method.topic.test(row.restoreEvidence.request)))))continue;
    r.restoreEvidence={...evidence,previousStatus:r.status,previousReason:r.reason};
    r.status='unverified';
    r.pendingRestore=true;
    pending.push(r);
  }
  return pending;
}

function requestKey(text){
  return clean(text).replace(/^(?:please )?(?:give|specify|report|state|provide|describe|define|indicate|clarify) (?:the )?/,'')
    .replace(/[.!?。！？]$/u,'').trim();
}

// A percentage is a statistic, not its normalization. Group different
// phrasings only when both request the same denominator AND aggregation of
// the same reported statistic. Never merge by a shared page or keyword.
function relativeMetric(hit,manuscript){
  const text=clean(hit.comment);
  if(!/relative[- ]error/.test(text)||!/(?:denominator|divid\w* by|normaliz|normalis)/.test(text)||
      !/(?:aggregat|per[- ](?:sample|condition)|pooled|averag|median (?:taken|computed))/.test(text))return;
  const values=s=>[...s.matchAll(/\d+(?:\.\d+)?(?=\s*%)/g)].map(m=>m[0]);
  const printed=clean(manuscript[hit.anchor]||'');
  const numbers=values(printed);
  if(numbers.length!==1||!methods[0].trigger.test(printed)||values(text).some(n=>n!==numbers[0]))return;
  if(/\b(?:mean|median|maximum|minimum) relative[- ]error/.test(text)&&
     !printed.includes(text.match(/\b(?:mean|median|maximum|minimum) relative[- ]error/)[0]))return;
  return numbers[0];
}

function sameRequest(a,b,manuscript,purposeReview){
  if(!a.anchor||!b.anchor||!a.comment||!b.comment)return false;
  if(a.rule&&b.rule&&a.rule.id!==b.rule.id)return false;
  if(purposeReview&&['purpose','revisionGoal','population','experiment'].some(k=>a[k]!==b[k]))return false;
  const sameAnchor=a.anchor===b.anchor;
  if(!sameAnchor&&!(a.quote&&a.quote===b.quote&&a.refs.includes(b.anchor)&&b.refs.includes(a.anchor)))return false;
  const key=purposeReview?requestPurpose:requestKey;
  const lhs=splitRequests(a.comment).map(key);
  const rhs=splitRequests(b.comment).map(key);
  if(lhs.length===rhs.length&&lhs.every(q=>rhs.includes(q))&&rhs.every(q=>lhs.includes(q)))return true;
  if(!sameAnchor||lhs.length!==1||rhs.length!==1)return false;
  const stat=relativeMetric(a,manuscript);
  return stat!==undefined && stat===relativeMetric(b,manuscript);
}

function mergeFindings(records,accepted,id,targetId){
  const hit=accepted.get(id),target=accepted.get(targetId);
  const record=records.get(id),owner=records.get(targetId);
  target.refs=[...new Set([...target.refs,...hit.refs])];
  owner.refs=target.refs;
  if(hit.visualConflict)target.visualConflict=true;
  if(hit.visualEvidence?.length){
    const observations=new Map();
    for(const obs of [...(target.visualEvidence||[]),...hit.visualEvidence]){
      const key=obs.id||JSON.stringify([obs.page,obs.kind,obs.label,obs.region,obs.detail]);
      if(!observations.has(key))observations.set(key,obs);
    }
    target.visualEvidence=[...observations.values()];
  }
  record.reconciliation={comment:hit.comment,reason:record.reason};
  Object.assign(record,{status:'merge',targetId,reason:'The same request and source are already covered by the retained finding.'});
  // Earlier merges point to the final keeper, even if their original owner
  // was merged in a later batch.
  for(const r of records.values())if(r.status==='merge'&&r.targetId===id)r.targetId=targetId;
  accepted.delete(id);
}

// A parameter request from another batch may name particular experiments
// already governed by the local parameter check. Keep the verified qualifier
// without assuming the same controller ran in each experiment.
function consolidateParameters(records,accepted,manuscript){
  for(const [owner,target] of accepted){
    if(records.get(owner).source!=='local'||target.category!=='reproducibility')continue;
    const symbols=[...target.comment.matchAll(/\(([^()\s]+)\)/g)].map(m=>m[1]);
    if(symbols.length<2)continue;
    for(const [id,hit] of accepted){
      if(id===owner||hit.rule||hit.severity==='MUST_BLOCK'||!hit.refs.includes(target.anchor)||
          hit.category!=='reproducibility'||records.get(id).source==='visual')continue;
      const m=hit.comment.match(/^(?:Report|Provide|Specify) (.+?) used (?:for|in) (?:the )?([^.?!]+)\.(?: (?:State|Specify|Explain) how (?:each was|they were) set\.)?$/i);
      if(!m||!clean(manuscript[hit.anchor]||'').includes(clean(m[2])))continue;
      const params=m[1].split(/,\s*(?:and\s+)?|\s+and\s+/i);
      if(params.length!==symbols.length||!symbols.every(s=>params.includes(s)))continue;
      const note='If this update was used for the '+m[2]+', identify any settings that differed across them.';
      if(!target.comment.includes(note))target.comment+=' '+note;
      mergeFindings(records,accepted,id,owner);
    }
  }
}

function reconcileFindings({records,accepted,manuscript,purposeReview=true}){
  consolidateParameters(records,accepted,manuscript);
  for(const r of records.values()){
    if(r.pendingRestore&&r.status!=='unverified')delete r.pendingRestore;
  }
  const priority={MUST_BLOCK:3,SHOULD_RAISE:2,TIER2_RADAR:1};
  const rank=([id,h])=>(priority[h.severity]||0)*4+Number(!!h.rule)*2+Number(records.get(id)?.source!=='method-check');
  const ordered=[...accepted].sort((a,b)=>rank(b)-rank(a));
  const kept=[];
  for(const [id,hit] of ordered){
    const duplicate=kept.find(([,other])=>sameRequest(hit,other,manuscript,purposeReview));
    if(duplicate)mergeFindings(records,accepted,id,duplicate[0]);
    else kept.push([id,hit]);
  }
}

module.exports={flagPendingRestores,reconcileFindings};
