'use strict';
const {classify,explicitAnswer,splitRequests,withinRecordScope}=require('./review_requests');

// These phrases point at a question worth testing. None establishes an
// omission: a definition may occur elsewhere, or in cited external material.
function methodLeads(manuscript) {
  const probes=[
    [/\brelative error\b[^.]*?\d+(?:\.\d+)?\s*%/i,
      'Can the reader reconstruct the denominator and aggregation used for the relative error? A different error metric need not agree.'],
    [/\b(?:controller|trials?|hardware|experiments?)\b.*\breference governor\b/i,
      'Is the reference governor used in the reported trials defined well enough to reproduce its update, constraints and settings? Do not assume the simulated controller was used on hardware.'],
    [/\b(?:greater|more|higher|lower) (?:loss )?weight (?:on|for)\b/i,
      'Are relative loss weights and optimization settings specified for the trained model? Do not ask again for a known checkpoint criterion.'],
    [/\b(?:sustained.contact|training samples|observations|samples)\b.*\b(?:labeled|classified)\b.*\b(?:velocity|threshold|distance|pressure)\b/i,
      'Could another researcher regenerate the reference labels from the stated measurements and decision boundaries?'],
    [/\b(?:without|ablat(?:ed|ion))\b.*\b(?:conditioning|feedback|projection|regularization)\b/i,
      'Can the reader tell exactly which operations were removed for the ablation? Do not question shared settings already stated.']
  ];
  const passages=Object.entries(manuscript).map(([ref,t])=>[ref,t.replace(/(\p{L})-\s*\n\s*(?=\p{L})/gu,'$1').replace(/\s+/g,' ')]);
  return probes.flatMap(([pattern,question])=>{
    const refs=passages.filter(([,t])=>pattern.test(t)).map(([ref])=>ref);
    return refs.length?[{refs,question}]:[];
  });
}

// A final cross-batch read removes overlaps. Historical cases are guidance,
// never sources for a missing measurement. A new method lead must pass a
// separate author-reply audit and a local quote check before it can be added.
async function editReview({ask,manuscript,records,accepted,local,rules,locate,canCheckAbsence}) {
  const opinions=Array.from(accepted,([id,hit])=>({id,anchor:hit.anchor,quote:hit.quote,
    refs:hit.refs,request:hit.comment,impact:hit.rationale}));
  const leads=canCheckAbsence?methodLeads(manuscript):[];
  const start=records.size;
  for (const [i,lead] of leads.entries()) opinions.push({...lead,id:start+i});
  if (!opinions.length) return;
  const english=Object.values(manuscript).join('').match(/[a-zA-Z]/g)?.length||0;
  const chinese=Object.values(manuscript).join('').match(/\p{Script=Han}/gu)?.length||0;
  const language=english>chinese*2?'English':'the manuscript language';
  const instruction=[
    'Resolve overlapping findings across sections as a final editor. Read the full manuscript. Write every action and impact in '+language+', regardless of the draft language. Answer each question from the paper first. Do not repeat any already checked item, even when a different name or language is used.',
    'For a request, trim answered clauses, combine duplicate questions by keeping one, and retain only the verified outstanding revision. Do not add new requests, claim an experiment failed or require new experiments. Preserve useful method detail. Distinguish a stated count of records from the spacing of observations within each record. If a protocol is explicitly shared, never request reconfirmation. A numerical error summary alone does not specify normalization.',
    'A question without a request is an independent method check. It is only a lead. Locate the strongest existing answer. Only propose a concrete action if the detail matters to implementation and remains unknown after searching the entire manuscript. Drop external or answered requests. Avoid repeating a question covered by another item. Do not assume unavailable supplements are missing information.',
    'Reconsider every final action against the mentor criteria and examples. Use a criterionId ONLY when the specific trigger is met and no pass or exemption applies. A shared keyword is insufficient. Prefer null when unsure. Use MUST_BLOCK only for a mandatory rule invalidating the central claim with blockingReason, SHOULD_RAISE for material gaps, TIER2_RADAR for minor points. Do not assign a scientific rule to a writing edit.',
    'Return one JSON object per supplied id in a single array. For a drop: {id,status:"drop",answer}. For a keep: {id,status:"keep",answer,availability:"unknown",ref,quote,action,impact,category,severity,criterionId,criterionReason}. ref must be a real relevant block ID, quote an exact contiguous substring of it. answer describes what is already known. impact is a concise reason why the remaining question matters. category is science, quantitative, reproducibility, writing or submission. No renumbering.'
  ].join('\n');
  const rows=[];
  // Different output contracts have to be kept in separate calls: a model
  // may otherwise adjudicate existing requests and silently omit the leads.
  for(const group of [opinions.filter(o=>o.request),opinions.filter(o=>o.question)]) {
    if (!group.length) continue;
    const task=group[0].request?'Translate all surviving requests and their implications into '+language+'. Never copy the input language if it differs.':'Assess every method question below independently. Each requires an explicit disposition.';
    // Some providers return the supplied integer IDs as JSON strings. Bind
    // only canonical decimals from this batch. A string and a number for
    // the same ID remain duplicates and must take the normal repair path.
    const resolve=async work=>{
      const ids=new Map(work.map(o=>[String(o.id),o.id]));
      const result=await ask(instruction+'\n'+task+' Return exactly one object per ID: '+work.map(o=>o.id).join(', ')+'.',
        {rules,checkedItems:local,opinions:work},false);
      return result.map(row=>typeof row?.id==='string'&&ids.has(row.id)
        ? {...row,id:ids.get(row.id)} : row);
    };
    const first=await resolve(group);
    const retry=group.filter(o=>first.filter(d=>d?.id===o.id).length!==1);
    const fixes=retry.length?await resolve(retry):[];
    for (const item of group) {
      const source=retry.includes(item)?fixes:first;
      rows.push(...source.filter(d=>d?.id===item.id));
    }
  }
  for (const item of opinions) {
    const candidates=rows.filter(d=>d?.id===item.id);
    const d=candidates[0];
    const old=accepted.get(item.id);
    const record=records.get(item.id)||{id:item.id,issue:item.question,anchor:item.refs[0],source:'method-check',refs:item.refs};
    records.set(item.id,record);
    const fail=reason=>{
      record.editorWarning=reason;
      if (!old) {record.status='unverified';record.reason=reason;}
    };
    if (candidates.length!==1 || typeof d?.answer!=='string' || !d.answer.trim()) {
      fail('Missing or ambiguous editorial decision.');continue;
    }
    record.editorAudit=d;
    if (d.status==='drop') {
      record.status='drop';record.reason=d.answer;accepted.delete(item.id);continue;
    }
    // A free rewrite could reintroduce an unverified sibling. In a
    // partially audited comment, let the deletion-only scope pass trim
    // the verified clauses without adding any new ones.
    if (old && record.answerAudit?.some(a=>a.auditError)) {
      record.editorWarning='Kept the verified wording while another request awaits manual review.';
      continue;
    }
    if (d.status!=='keep' || d.availability!=='unknown' || ![d.action,d.impact].every(t=>typeof t==='string'&&t.trim())) {
      fail('The final revision lacks an unresolved question or consequence.');continue;
    }
    const ref=locate(manuscript,d.ref,d.quote);
    if (!ref) {fail('The final reviewer could not establish the source of this question.');continue;}
    const refs=[...new Set([...item.refs,ref])];
    const action=splitRequests(d.action).filter(t=>!explicitAnswer(t,manuscript,refs)).map(t=>/[.!?。！？]$/u.test(t)?t:t+'.').join(' ');
    if (!action) {
      record.status='drop';record.reason='The requested quantity is explicit in the manuscript.';accepted.delete(item.id);continue;
    }
    const rule=rules.find(r=>r.id===d.criterionId && typeof d.criterionReason==='string' && d.criterionReason.trim() &&
      !/not applicable|does not apply|does not trigger|no (?:applicable |matching )?(?:rule|criterion)/i.test(d.criterionReason));
    const grade=classify({...d,rule});
    const binding=['writing','submission'].includes(grade.category)?undefined:rule;
    if (old) {
      Object.assign(old,grade,{rule:binding,refs,comment:action,rationale:d.impact});
      Object.assign(record,grade,{criterionId:binding?.id,refs,reason:d.impact});
    } else {
      Object.assign(record,grade,{status:'check',anchor:ref,refs,reason:d.impact,
        draft:{id:item.id,rule:binding,action,ref,quote:d.quote}});
    }
  }
}


// The last reader has deletion rights only. A rewrite can accidentally restore
// an answered sibling. Never allow this step to generate another request.
async function verifyFinalScope({ask,accepted,records,manuscript,rules,locate}) {
  if (!accepted.size) return;
  const opinions=Array.from(accepted,([id,hit])=>{
    const record=records.get(id);
    const closed=(record.answerAudit||[]).filter(a=>a.verified && ['answered','dismiss'].includes(a.status)).map(a=>a.request);
    return {id,anchor:hit.anchor,refs:hit.refs,closed,clauses:splitRequests(hit.comment).map((text,index)=>({index,text})),
      tentativeRule:hit.rule?.id||null, proposedImpact:hit.rationale};
  });
  const rows=await ask([
    'Check only the supplied clauses and proposed rule bindings against the entire paper. This is a deletion and grading pass. Do not generate new requests. For each opinion keep only clause indices that survive the author reply. Remove requests to reconfirm an explicit answer or a closed request, including newly introduced variants. Shared settings, denominators, evaluation-only signals and stated measurement scope count as answers. Keep distinct operational gaps. Do not require statistical independence for a purely descriptive evaluation, or claims about retraining when only a fixed policy is evaluated.',
    'Test the literal trigger of the tentativeRule, not a thematic analogy. If no tentativeRule, or no direct trigger, return criterionId:null. A data split alone does not establish a claim about unseen entities, an ablation is not automatically a sensing-fusion claim, a grid is not a worst-case guarantee, a condition-level comparison is not a retraining claim. A PASS or exemption overrides the trigger. To retain a binding, supply proof:{ref,quote} with an exact manuscript quote demonstrating the trigger. Never invent a new binding.',
    'Return exactly one {id,keep,criterionId,proof,reason,impact,severity} per opinion. keep is an array of original clause indices, empty if fully answered or unwarranted. reason explains the scope judgment. impact must be a short factual consequence in the language of the manuscript with no speculative quantities, measurements or claims of failure. Use SHOULD_RAISE for material gaps, TIER2_RADAR for secondary clarifications, MUST_BLOCK only for a previously established mandatory blocker.'
  ].join('\n'),{rules,opinions},false);
  for(const item of opinions) {
    const record=records.get(item.id), hit=accepted.get(item.id);
    const matches=rows.filter(row=>row?.id===item.id);
    const d=matches[0];
    if (matches.length!==1 || !Array.isArray(d?.keep) || !d.keep.every(i=>Number.isInteger(i)&&item.clauses[i]) ||
        typeof d.reason!=='string' || !d.reason.trim()) {
      record.scopeWarning='No complete final scope decision. Kept the last verified request without a rule binding.';
      delete hit.rule;delete record.criterionId;
      if (hit.severity==='MUST_BLOCK') record.severity=hit.severity='SHOULD_RAISE';
      continue;
    }
    record.scopeAudit=d;
    if (!d.keep.length) {
      record.status='drop';record.reason=d.reason;accepted.delete(item.id);continue;
    }
    const proof=!/\b(?:approximated|by analogy|only analogous|does not apply|not triggered)\b/i.test(d.reason) && d.criterionId && d.criterionId===item.tentativeRule && d.proof &&
      locate(manuscript,d.proof.ref,d.proof.quote);
    if (!proof) {delete hit.rule;delete record.criterionId;}
    else if (!hit.refs.includes(proof)) hit.refs.push(proof);
    const grade=classify({category:hit.category,rule:hit.rule,severity:d.severity,
      blockingReason:hit.severity==='MUST_BLOCK'?d.reason:null,impact:hit.rationale});
    const remaining=item.clauses.filter(c=>d.keep.includes(c.index));
    hit.comment=remaining.map(c=>/[.!?。！？]$/u.test(c.text)?c.text:c.text+'.').join(' ');
    if(typeof d.impact==='string' && d.impact.trim()) hit.rationale=d.impact.trim();
    Object.assign(hit,grade);
    const scope=withinRecordScope(hit.comment,manuscript[hit.anchor]||'');
    if (scope && !hit.rule) Object.assign(hit,scope);
    Object.assign(record,{category:hit.category,severity:hit.severity,reason:hit.rationale,refs:hit.refs});
  }
}
module.exports={editReview,methodLeads,verifyFinalScope,...require('./reconcile_review')};
