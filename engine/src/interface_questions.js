'use strict';
const {read}=require('./review_inquiry');
const text=v=>typeof v==='string'&&v.trim().length>0;
const grounded=(m,refs)=>Array.isArray(refs)&&refs.length&&refs.every(ref=>text(ref)&&Object.hasOwn(m,ref));
const propose=[
  'The opening reader identified a missing conceptual connection. A factual objection to a proposed answer may still leave a useful question. Check the full supplied document. Choose only unresolved interfaces where two independently documented components could share information in materially different ways and where the surrounding opening fails to explain which interpretation applies. Do not require a roadmap to repeat details.',
  'For each such dependency, use a single short author-facing question explicitly asking WHETHER the upstream output actually informs the downstream decision OR whether both operate separately with shared inputs. Name both quantities or operations in ordinary language. Leave both possibilities open. Do not assert a data path, invent a new mechanism or request results. Skip a question if a current suggestion fully answers it. Consolidate all repeated descriptions of that dependency into one question anchored where the opening reader first needs the explanation.',
  'Return [] or an array of {id,fromRef,toRef,question,impact}. Choose one of the supplied held ids per dependency. fromRef and toRef must be two different real manuscript block IDs documenting those roles independently. The question must contain a question mark and both alternatives. Give no replacement sentence proposing an answer.'
].join('\n');
const confirm=[
  'Inspect each question in context as a skeptical second reader. Both ends of the proposed interface must be independently established by the cited blocks. Search all supplied chapters for any explicit answer or reason for deferral. A shared input does not by itself establish that the upstream interpretation is consumed. Is this a useful conceptual clarification in the opening, and is the question genuinely neutral? Reject unsupported presuppositions, redundant suggestions, style and implementation details. Compare questions with each other and current requests.',
  'Return one {id,status,reason,refs} per candidate. Use "open" only for a distinct useful question whose answer is unclear and which makes no assumption about the dependency. Otherwise use "skip". Cite both source addresses for an open question.'
].join('\n');
async function restoreQuestions({coverage,hits,manuscript,pages,callLlm}){
  const audit=coverage.writingReview;
  if(!audit?.separated||!audit.writingGuard||!callLlm.peerModel||callLlm.peerModel===callLlm.model||callLlm.purposeReview===false)return;
  const refs=new Map(pages.flatMap(p=>p.textBlocks.map((block,i)=>['p'+p.pageNumber+'#'+i,{block,page:p.pageNumber}])));
  const held=(audit.decisions||[]).filter(d=>d.reader?.verdict==='bridge'&&d.reader.kind==='interface'&&d.status==='unverified'&&
    text(d.quote)&&manuscript[d.anchor]?.includes(d.quote)&&refs.has(d.anchor));
  if(!held.length)return;
  const existing=hits.filter(h=>h.writingRuleId).map(h=>({anchor:h.anchor,comment:h.comment}));
  const inputs=held.map((d,id)=>({id,anchor:d.anchor,issue:d.issue,expectation:d.expectation}));
  const log=audit.interfaceCheck={considered:held.length,status:'partial',decisions:[]};
  const matches=(rows,id)=>rows.filter(d=>d?.id===id||d?.id===String(id));
  try{
    const raw=await read(callLlm,'writing-open-questions',false,propose,{manuscript,held:inputs,existing});
    const work=[];
    for(const {id,anchor} of inputs){
      const found=matches(raw,id),r=found[0];
      if(found.length!==1||!text(r.impact)||!text(r.question)||!/[?？]/u.test(r.question)||
        !/\bor\b|还是|抑或|或者/iu.test(r.question)||/\bp\d+#\d+/iu.test(r.question)||
        r.fromRef===r.toRef||!grounded(manuscript,[r.fromRef,r.toRef]))continue;
      work.push({id,anchor,question:r.question,impact:r.impact,fromRef:r.fromRef,toRef:r.toRef});
    }
    const proof=work.length?await read(callLlm,'writing-question-proof',true,confirm,{manuscript,existing,questions:work}):[];
    const used=new Set();
    for(const r of work){
      const d=held[r.id],found=matches(proof,r.id),p=found[0];
      const check={id:r.id,anchor:d.anchor,status:'unverified'};
      log.decisions.push(check);
      if(found.length!==1||!text(p.reason)||!['skip','open'].includes(p.status))continue;
      check.reason=p.reason;
      check.proposed={...r,quote:d.quote,ruleId:d.ruleId,peerRefs:Array.isArray(p.refs)?
        p.refs.filter(k=>text(k)&&Object.hasOwn(manuscript,k)):[]};
      if(p.status==='skip'){check.status='skip';continue}
      if(!grounded(manuscript,p.refs)||![r.fromRef,r.toRef].every(k=>p.refs.includes(k)))continue;
      const key=[r.fromRef,r.toRef].sort().join('/');
      if(used.has(key))continue;
      used.add(key);
      const evidence=[...new Set([d.anchor,r.fromRef,r.toRef,...p.refs])];
      const grade={category:'writing',purpose:'interface',severity:'SHOULD_RAISE',writingRuleId:d.ruleId};
      const item={...refs.get(d.anchor),...grade,anchor:d.anchor,quote:d.quote,refs:evidence,comment:r.question,rationale:r.impact};
      const id=coverage.decisions.reduce((n,v)=>Math.max(n,v.id+1),0);
      coverage.decisions.push({id,source:'writing',status:'keep',issue:d.issue,anchor:d.anchor,refs:evidence,reason:p.reason,...grade});
      hits.push(item);
      Object.assign(check,{status:'open',decisionId:id,refs:evidence,previousReason:d.reason});
      Object.assign(d,{status:'keep',decisionId:id,refs:evidence,comment:r.question,impact:r.impact,reason:p.reason,asQuestion:true});
    }
    if(!log.decisions.some(d=>d.status==='unverified')&&work.length===raw.length)log.status='complete';
  }catch{log.status='failed'}
}
module.exports={restoreQuestions};
