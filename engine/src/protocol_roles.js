'use strict';

// Check that an apparently answered method question wasn't assigned to
// a different experiment, instrument or statistical unit.
const clean=text=>text.replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu,'$1').replace(/\s+/g,' ');
function roleQuestions({manuscript,records,accepted}) {
  const all=Object.entries(manuscript).map(([ref,t])=>({ref,text:clean(t)}));
  const questions=[];
  const observer=all.filter(p=>/calibrated (?:onboard|on-board) (?:angle|angular|position) estimate/i.test(p.text));
  const evaluation=all.filter(p=>/camera.*(?:for evaluation|evaluation only)/i.test(p.text));
  if(observer.length===1&&evaluation.length){
    const p=observer[0];
    const refs=[p,...all.filter(r=>/calibrated observer/i.test(r.text)),...evaluation].map(r=>r.ref);
    if(![...accepted.values()].some(h=>/observer|on[- ]?board|angle estimat|θ̂/i.test(h.comment)&&/calibrat|sensing/i.test(h.comment))){
      questions.push({key:'observer',anchor:p.ref,refs,request:'Identify the sensor and calibration used for the onboard estimate that drives the control update.',
        impact:'A calibration for an evaluation camera does not describe the measurement driving the control law.'});
    }
  }
  const fits=/independent[- ]fit|independently (?:trained|fitted)|executions per fit|training[- ]run/i;
  for(const r of records.values()){
    if(r.status!=='drop'||!fits.test(r.issue)||!/overlap|duplicate/i.test(r.reason)||
       !/unanswered|not answered|distinct|retain/i.test(r.reason)||!r.refs?.includes(r.anchor)||
       !r.refs.every(k=>Object.hasOwn(manuscript,k)))continue;
    const sources=r.refs.map(k=>clean(manuscript[k]));
    if(!sources.some(t=>/paired comparisons?|adjusted p\b/i.test(t))||!sources.some(t=>/polic(?:y|ies)|checkpoints?/i.test(t)))continue;
    if([...accepted.values()].some(h=>fits.test(h.comment)&&h.refs.some(k=>r.refs.includes(k))))continue;
    if(questions.some(q=>q.anchor===r.anchor&&q.key.startsWith('fits-')))continue;
    questions.push({key:'fits-'+r.id,previous:r.id,anchor:r.anchor,refs:r.refs,
      request:'Specify the number of independently trained policies and executions per fit in the paired comparison. If one fixed fit was evaluated per method, make that scope explicit.',
      impact:'A comparison across evaluation conditions and variability across independently trained policies have different units of inference.'});
  }
  return questions;
}
async function verifyRoles(state,{ask,sourceQuote,failure}) {
  const {coverage,records,accepted,blocks,manuscript}=state;
  const questions=roleQuestions(state);
  if(!questions.length)return;
  const audit=coverage.roleReview={questions,checks:[]};
  let rows;
  try{
    rows=await ask([
      'Examine each method question against the complete manuscript. Treat drafts as fallible. Trace the instrument, controller, platform and independent statistical unit of each relevant measurement. An evaluation-only instrument may differ from a sensor used inside the controller. A count of evaluation cases per policy is not by itself the number of training runs. Do not demand repeated training, new experiments or new claims. Consider explicit answers in other sections, prior methods incorporated by reference, and statements about supplementary materials.',
      'Return an array of {key,status,ref,quote,reason}. status is reported, missing, external or uncertain. Use missing only if a specific material gap remains in the supplied information and this question applies. Do not infer missing data in unavailable supplements. Cite a contiguous exact short quotation in one manuscript block. For missing use an applicable block in refs. Explain the finding briefly.'
    ].join('\n'),{questions},false,'peer-roles');
  }catch(e){audit.error=failure(e);return;}
  for(const q of questions){
    const matches=rows.filter(r=>r?.key===q.key),r=matches[0];
    const ref=Array.isArray(r?.ref)&&r.ref.length===1?r.ref[0]:r?.ref;
    const quote=matches.length===1&&typeof ref==='string'&&Object.hasOwn(manuscript,ref)&&sourceQuote(manuscript[ref],r.quote);
    if(!quote||typeof r.reason!=='string'||!r.reason.trim()){
      audit.checks.push({key:q.key,verified:false});continue;
    }
    const check={key:q.key,status:r.status,verified:true,reason:r.reason,quote,ref};
    audit.checks.push(check);
    if(!q.refs.includes(ref)||!blocks.has(q.anchor))continue;
    // A claimed answer may only identify the variable or test schedule.
    // Expose this as a qualified local query, never as peer agreement.
    if(r.status==='reported'){
      const all=Object.values(manuscript).map(clean);
      if(q.key==='observer'&&/calibrated onboard/i.test(clean(quote))&&
         /likely|imply|suggest|assum|sensor (?:type|identity).*(?:not (?:detailed|specified|identified)|unspecified)|calibration.*(?:word|term) ['"‘’“”]?calibrated/i.test(r.reason)&&
         !all.some(t=>/(?:onboard|observer|angle estimate).*(?:measured by|obtained from|derived from|calibrated (?:using|by|with)|encoder|supplement)|(?:sensor|encoder|camera).*(?:provides|measures|estimates).*angle/i.test(t)))
        check.residual='Instrument and calibration inferred from the name of an input.';
      if(q.key.startsWith('fits-')&&/fixed during evaluation/i.test(clean(quote))&&
         !all.some(t=>/(?:single|one|multiple|several|\d+) (?:independent(?:ly)? |trained |training |fixed )*(?:fits?|seeds?|checkpoints?|model instances?|training runs?)\b|training seeds|trained once|retrain/i.test(t)))
        check.residual='Constant weights during evaluation do not count independently fitted models.';
    }
    if(r.status!=='missing'&&!check.residual)continue;
    const {anchor,refs,request:comment,impact:rationale}=q;
    const id=records.size,grade={category:'reproducibility',severity:check.residual?'TIER2_RADAR':'SHOULD_RAISE'};
    records.set(id,{id,source:'protocol-role',issue:comment,reason:rationale,anchor,refs,status:'keep',...grade,previousId:q.previous});
    accepted.set(id,{...blocks.get(anchor),anchor,refs,comment,rationale,peerWarning:check.residual,quote:manuscript[anchor],...grade});
    check.added=id;
  }
}
module.exports={roleQuestions,verifyRoles};
