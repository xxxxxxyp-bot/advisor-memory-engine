'use strict';

// Resolve only contested fields and contested deletions. Neither an
// experiment-wide answer nor two matching labels prove field availability.
const weakAnswer={
  shared:/\b(?:shared|matched|same)\b.*\b(?:seed|scene|initial state)|validation action error|frozen .*policy/i,
  overlap:/prespecified|predefined|paired|shared the scene|checkpoint|validation action error/i,
  split:/\b(?:checkpoint|validation action error)/i,
  closure:/displacement reference/i,
  phases:/final evaluation/i
};
const direct={
  shared:/demonstration(?! residual)|training (?:set|data)|trained (?:on|with)|(?:training|shared) trajector/i,
  overlap:/held[- ]?out|disjoint|overlap|excluded|unseen|used (?:in|for) training|train(?:ing)? (?:set|data|conditions)/i,
  split:/partition|split|disjoint|held[- ]?out|train(?:ing)? (?:data|set|and|conditions)|validation set/i,
  closure:/gain|proportional|feedback|control law|mapped|converted|torque|tracking controller/i,
  phases:/phase duration|began|\bended|release (?:at|time)|rotation (?:at|from|lasted)|approach (?:at|lasted)/i
};
const normalize=text=>text.replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu,'$1').replace(/\s+/g,' ');
function contested(audit){
  if(!audit)return [];
  return Object.keys(audit.leads).filter(key=>{
    const checks=audit.readers.map(r=>r.checks[key]);
    if(checks.length!==2||checks.some(a=>!['reported','missing'].includes(a?.status)))return false;
    const reported=checks.filter(a=>a.status==='reported');
    return reported.length && reported.every(a=>weakAnswer[key]?.test(normalize(a.quote))&&!direct[key].test(normalize(a.quote)));
  });
}
function ambiguousPlots({coverage,records}) {
  const result=[];
  for(const plot of coverage.vision?.plots||[]){
    const record=records.get(plot.decisionId);
    const peer=record?.peerReview;
    if(!plot.dual||!plot.calibration?.summary?.separated||record?.source!=='visual'||record.status!=='drop'||
       !peer?.verified||peer.status!=='answered'||peer.availability!=='known'||
       plot.reads?.length!==2||new Set(plot.reads.map(r=>r.model)).size!==2||!plot.reads.every(r=>r.summaryVerified&&r.axesVerified&&r.separationVerified))continue;
    // A positive statement about selection, aggregation or sample count
    // prevails over any speculative account of the printed statistics.
    if(/subset|aggregat|averag|sampled|observations?|measurements? (?:were|per)|\d+ (?:points|samples|trials|measurements)/i.test(normalize(peer.quote)))continue;
    if(!/may |might |suggest|likely|possibly|perhaps|could |presum|assum/i.test(peer.answer))continue;
    result.push(record);
  }
  return result;
}
async function resolveProtocol(state,audit,{ask,sourceQuote,failure}){
  const {coverage,manuscript,blocks,accepted}=state;
  const plots=ambiguousPlots(state);
  const work=contested(audit).map(key=>({key,...audit.leads[key],citations:audit.readers.map(r=>r.checks[key].ref)}));
  for(const record of plots)work.push({key:'plot-'+record.id,question:record.peerReview.request,anchor:record.anchor,
    refs:[...record.refs,record.peerReview.ref],measurement:record.issue});
  if(!work.length)return;
  const review=coverage.protocolResolution={checks:[]};
  let results;
  try{
    results=await ask([
      'Resolve disputed protocol fields against the entire manuscript. For each question, try to supply the exact answer. Do not accept an answer to a related but different field. Review each task separately. Consider figures, captions, appendices and limitations. Do not use historical examples as evidence.',
      'For dataset sharing, identify the actual training demonstrations used across methods. A shared base model does not identify the demonstrations. For partitioning, identify the unit and allocation to each set. Compare evaluation conditions with those seen in training or validation. Prespecification, evaluation pairing, validation criterion and frozen weights alone cannot establish disjointness. For a command, distinguish the requested setpoint from the rule mapping it to actuation or force. For phase timing, check whether transitions such as release and withdrawal can be reconstructed from any supplied conditions or events. A post-release acceptance criterion is not a release trigger. A full interval schedule is unnecessary when transitions are already reproducible.',
      'For plot populations, look for an explicit link between visible marks and the samples used for the printed statistics. The instrument, error definition, and printed values alone cannot answer it. Do not infer a calculation error or a sampling scheme from the plot.',
      'Return a JSON array, one {key,status,ref,quote,reason} per supplied key. status is reported if you can reconstruct the requested answer, missing for a material unresolved detail, external for unavailable evidence, or uncertain. Name the answer or the precise unresolved field in reason. Cite a verbatim contiguous short quote without ellipses in one manuscript block. For missing choose a supporting block in refs. Never request a new experiment.'
    ].join('\n'),{work},false);
  }catch(e){review.error=failure(e);return;}
  for(const item of work){
    const rows=results.filter(r=>r?.key===item.key),a=rows[0];
    // A caption and its printed label often occupy adjacent PDF blocks.
    // Repair a wrong address only within this question's evidence, uniquely.
    const refsToSearch=rows.length===1?[...new Set([a.ref,...item.refs])]:[];
    const hits=refsToSearch.filter(ref=>Object.hasOwn(manuscript,ref)&&sourceQuote(manuscript[ref],a.quote));
    const ref=hits.includes(a?.ref)?a.ref:hits.length===1?hits[0]:undefined;
    const quote=ref&&sourceQuote(manuscript[ref],a.quote);
    if(!quote||typeof a.reason!=='string'||!a.reason.trim()){
      review.checks.push({key:item.key,verified:false});
      continue;
    }
    const check={key:item.key,status:a.status,reason:a.reason,ref,originalRef:a.ref,quote,verified:true};
    review.checks.push(check);
    if(!item.refs.includes(ref))continue;
    // Sometimes a model labels a partial answer 'reported' while explicitly
    // naming an unresolved field. Require a narrow contextual citation, the
    // stated gap and a search for contrary evidence before using that gap.
    if(a.status==='reported'&&direct[item.key]&&!direct[item.key].test(normalize(manuscript[ref]))){
      const text=Object.values(manuscript).map(normalize).join(' ');
      if(item.key==='shared'&&/demonstration|training (?:set|data)/i.test(a.reason)&&
          /not (?:asserted|reported|stated|specified|identify|name|say|state)|never (?:states|specifies|identifies)|unspecified|unresolved/i.test(a.reason)&&
          !/(?:same|common|different|shared|identical|separate|distinct) (?:set of |training )?(?:demonstration|dataset|training data)|(?:trained|fitted) (?:on|with) (?:a |the )?(?:same|different|shared)/i.test(text))
        check.residual='training data comparability';
      // A reference plus a speed limit does not link this comparison to
      // an equation in a different controller. Require a paper-side link.
      const citedEquation=/\b(?:eq(?:uation)?\.?|formula)\s*\(?\d+/i;
      const borrowedLaw=item.key==='closure'&&citedEquation.test(a.reason)&&
        /(?:feedback|gain|tracking|control law)/i.test(a.reason)&&
        /displacement reference/i.test(normalize(quote))&&/speed limit/i.test(normalize(quote))&&
        audit.readers.some(r=>r.checks.closure?.status==='missing')&&
        !citedEquation.test(normalize(manuscript[ref]))&&
        !Object.values(manuscript).map(normalize).some(t=>
          /(?:displacement reference|closure (?:reference|controller)|slider (?:reference|displacement)).*(?:follow|track|using|gain|control law|according to|servo|feedback|supplement)|(?:follow|track|servo|control law|feedback).*displacement reference/i.test(t));
      if(item.key==='closure'&&(borrowedLaw||/(?:law|mapping|rule)[^.]*?(?:not given|not (?:specified|described)|unspecified|missing|unreported)/i.test(a.reason))&&
          !/(?:displacement|slider|closure) (?:to (?:force|load)|tracking (?:law|controller)|control law|servo gain)|(?:load|force) (?:as a function of|derived from) (?:slider|displacement)/i.test(text))
        check.residual='mapping from command to load';
      // A distance or a grasp criterion is not a release trigger. Do not
      // demand an entire phase chart when only one transition is unresolved.
      const inferredRelease=/release.{0,40}timing (?:follows|is inferred|can be inferred)/i.test(a.reason)&&
        /(?:limit|speed|rate)/i.test(a.reason)&&/closure speed limit/i.test(text);
      if(item.key==='phases'&&(inferredRelease||audit.readers.some(r=>r.checks.phases?.status==='missing'&&/release/i.test(r.checks.phases.reason)))&&
          /post[- ]release/i.test(manuscript[ref])&&!/(?<!post[- ])\breleas(?:e|ed|ing)\b[^.,;]*\b(?:when|if|once|after|began|trigger|starts?|at|upon|until|initiated)\b|(?:trigger|initiat|start|timing of |when to )\w* (?:the )?release\b/i.test(text))
        check.residual='release transition';
    }
    if(a.status!=='missing'&&!check.residual)continue;
    const record=plots.find(r=>item.key==='plot-'+r.id);
    if(!record){
      audit.missing.push(item.key);
      audit.unresolved=audit.unresolved.filter(k=>k!==item.key);
      continue;
    }
    const plot=coverage.vision.plots.find(p=>p.decisionId===record.id);
    const {anchor,peerReview}=record;
    if(!blocks.has(anchor)||manuscript[anchor]!==plot.caption)continue;
    if([...accepted.values()].some(h=>h.refs.includes(anchor)&&/markers|plotted points/i.test(h.comment)&&/RMSE/i.test(h.comment)))continue;
    const refs=[...new Set([...item.refs,ref])];
    const grade={severity:'SHOULD_RAISE',category:'quantitative'};
    const visualEvidence=[{page:plot.page,label:plot.label,kind:'chart',detail:record.issue,
      region:'Vector plot within '+plot.label,models:plot.reads.map(r=>r.model)}];
    Object.assign(record,{status:'keep',reason:record.issue,refs,protocolCheck:check,...grade});
    accepted.set(record.id,{...blocks.get(anchor),anchor,quote:plot.caption,refs,
      comment:peerReview.request,rationale:record.issue,visualEvidence,...grade});
    check.restored=record.id;
  }
}
module.exports={resolveProtocol,contested,ambiguousPlots};
