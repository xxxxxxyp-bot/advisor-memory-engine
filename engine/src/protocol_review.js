'use strict';

// A comparison of learned policies raises a reproducibility question even
// when there is no generalisation claim or applicable mentor rule.
const clean=s=>s.replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu,'$1').replace(/\s+/g,' ').trim();
const policyFields={
  source:'Source of demonstrations used to fit the evaluated policies',
  count:'Number of policy demonstrations or trajectories used',
  split:'Partition unit and allocation for training, validation and evaluation',
  overlap:'Whether evaluation conditions also occur in policy training or validation',
  shared:'Whether compared policies used the same training demonstrations'
};
function policyProtocol(manuscript) {
  const entries=Object.entries(manuscript).map(([ref,text])=>[ref,clean(text)]);
  const match=re=>entries.filter(([,s])=>re.test(s));
  const learned=match(/\b(?:learn\w*|train\w*|imitation|behaviou?r(?:al)? clon\w*|BC)\b/i)
    .filter(([,s])=>/\b(?:polic(?:y|ies)|denoiser|actor)\b/i.test(s)&&/\bdemonstration/i.test(s)&&!/\[\d/.test(s));
  const comparison=match(/\b(?:evaluat\w*|compar\w*|paired|tested)\b/i)
    .filter(([,s])=>/\b(?:conditions?|tasks?|scenarios?|trials?)\b/i.test(s)&&/\b(?:polic(?:y|ies)|baseline|BC|imitation)\b/i.test(s));
  if(!learned.length||!comparison.length)return null;
  const selection=match(/\b(?:checkpoints?|validation (?:loss|set|error|action|metric|trajectory|trajectories))\b/i);
  return {anchor:learned[0][0],refs:[...new Set([...learned,...comparison,...selection].map(([ref])=>ref))]};
}
// Each question has an independent source predicate. Ignore ambiguous
// cohorts: a schedule in one task cannot support a request in another.
function protocolLeads(manuscript,facts) {
  const all=Object.entries(manuscript).map(([ref,raw])=>({ref,text:clean(raw)}));
  const result={};
  const study=policyProtocol(manuscript);
  if(study)for(const [key,question] of Object.entries(policyFields))result[key]={...study,question};
  function probe(key,question,anchors,support=[]) {
    if(anchors.length!==1)return;
    const anchor=anchors[0].ref;
    result[key]={question,anchor,refs:[...new Set([anchor,...support.map(a=>a.ref)])]};
  }
  const simulated=facts.filter(f=>f.role==='evaluation'&&f.platform==='simulation'&&f.controller);
  const cycles=all.filter(p=>/\d+(?:\.\d+)?\s*(?:ms|s) policy (?:cycle|period)/i.test(p.text));
  if(simulated.length===1){
    const method=all.filter(p=>p.text.includes(simulated[0].controller)&&/denois|diffusion|inference|DDIM/i.test(p.text));
    if(method.length)probe('latency','Measured inference duration for the simulated policy cycle, if materially relevant. A schedule alone is not a measurement.',cycles,[...simulated,...method]);
  }
  const compared=facts.filter(f=>f.role==='command'&&f.dimension==='length'&&f.unit&&f.controller&&
    facts.some(t=>t.ref===f.ref&&t.role==='setpoint'&&t.unit&&t.dimension==='force'&&t.controller&&t.controller!==f.controller));
  probe('closure','Control law mapping the displacement reference to the resulting closure and contact load in this comparison. Distinguish the two controllers.',compared);
  probe('phases','Timing or transition rules for individual phases of the operation, beyond the two reported evaluation windows.',
    all.filter(p=>/loaded[- ]holding/i.test(p.text)&&/final evaluation/i.test(p.text)&&/withdrawal/i.test(p.text)&&/grasp/i.test(p.text)));
  probe('reference','How the independent angular reference used to validate the camera was established, excluding the plotted sample count and evaluation-camera role.',
    all.filter(p=>/camera.*angle.*RMSE.*independent reference/i.test(p.text)));
  return result;
}
const instruction=[
  'Reconstruct the experimental protocol from the whole manuscript. Answer each supplied question separately. Leads are search aids only. First identify the experiment, platform and controller. Search the full text, tables and captions for any answer. Do not infer absence from the suggested passages alone.',
  'For data questions, evaluate the actual learned policy comparison. Verify that each answer concerns the same task. Ignore tests of other estimators, plant identification, physical demonstrations and prior work. Sharing a frozen base or evaluation setup alone does not specify the training data. Do not assume overlap, disjointness, leakage, retraining, a hardware deployment or a generalization claim.',
  'Output a JSON array with one {field,status,ref,reason} per supplied key. Use reported if the question is answered and quote the answer in reason. Use missing if the question applies and the fact cannot be reconstructed from the complete manuscript. This includes cases where it is unknown whether datasets overlap because the paper never specifies it. Cite the best available methodological context in that case. Use external if a relevant supplement is unavailable, inapplicable for an immaterial field or different task, uncertain only if it is unclear which study the question refers to.',
  'ref must be one exact block ID. For missing use the relevant anchor or a supporting ID from that field. The original source block will be retrieved automatically. Give a concise factual reason. Do not issue revision requests.'
].join('\n');
async function inspectProtocol({manuscript,ask,failure,models,facts}) {
  const leads=protocolLeads(manuscript,facts);
  const keys=Object.keys(leads);
  if(!keys.length)return null;
  const readers=await Promise.all(models.map(async(model,index)=>{
    try {
      const rows=await ask(instruction,{leads},false,index?'peer-protocol':false);
      const checks={},repair={};
      function collect(field,answers,retry=false){
        const matches=answers.filter(r=>r?.field===field||r?.field===leads[field].question);
        const a=matches[0];
        if(matches.length!==1||typeof a.reason!=='string'||!a.reason.trim())return;
        const ref=Array.isArray(a.ref)&&a.ref.length===1?a.ref[0]:a.ref;
        if(typeof ref!=='string'||!Object.hasOwn(manuscript,ref))return;
        if(a.status==='missing'&&!leads[field].refs.includes(ref)&&
            !(field in policyFields && /demonstration (?:data|trajector)/i.test(clean(manuscript[ref])))){
          if(!retry)repair[field]=leads[field];
          return;
        }
        if(['reported','missing','external','inapplicable','uncertain'].includes(a.status))
          checks[field]={status:a.status,ref,quote:manuscript[ref],reason:a.reason};
      }
      for(const field of keys)collect(field,rows);
      // Repair a wrong citation with the same reader. A rejected citation
      // cannot become a vote just because another model found a gap.
      if(Object.keys(repair).length){
        try{
          const fixed=await ask(instruction+'\nRecheck only these fields. The earlier source was outside the relevant experiment. For missing, cite a supplied ref for the same field.',
            {leads:repair},false,index?'peer-protocol':false);
          for(const field of Object.keys(repair))collect(field,fixed,true);
        }catch{/* Retain every other validated answer. */}
        return {model,checks,rechecked:Object.keys(repair)};
      }
      return {model,checks};
    }catch(e){return {model,error:failure(e),checks:{}};}
  }));
  const missing=keys.filter(key=>readers.length===2&&models[0]&&models[1]&&models[0]!==models[1]&&
    readers.every(r=>r.checks[key]?.status==='missing'));
  const unresolved=keys.filter(key=>readers.some(r=>!r.checks[key]||r.checks[key].status==='uncertain')||
    new Set(readers.map(r=>r.checks[key]?.status)).size>1);
  return {leads,readers,missing,unresolved,covered:[],added:[]};
}

// Keep reproducibility separate from a claim of novelty. A shared evaluation
// protocol does not specify what either policy saw during fitting.
function applyPolicyData(state,audit) {
  if(!audit||state.unreadPages?.length)return;
  const {records,accepted,manuscript,blocks}=state;
  const {readers}=audit;
  const missing=audit.missing.filter(k=>Object.hasOwn(policyFields,k));
  const anchor=audit.leads.source?.anchor;
  if(!missing.length||!blocks.has(anchor))return;
  const refs=[...new Set([...audit.leads.source.refs,...readers.flatMap(r=>missing.map(k=>r.checks[k].ref))])];
  const mentions={
    source:/demonstration (?:data )?(?:source|provenance)|source of .*demonstration/i,
    count:/demonstration (?:data )?count|(?:number|count) of .*demonstration|how many .*demonstration/i,
    split:/(?:train|demonstration|validation).*?(?:split|partition)|(?:split|partition).*?(?:train|demonstration|validation)/i,
    overlap:/(?:overlap|held[- ]out|excluded|disjoint|seen during).*(?:train|evaluat)|(?:train|evaluat).*(?:overlap|held[- ]out|excluded|disjoint)/i,
    shared:/same (?:training |set of )?demonstration|shared .*training (?:set|data)/i
  };
  const covered=missing.filter(k=>[...accepted.values()].some(h=>h.refs.some(r=>refs.includes(r))&&mentions[k].test(h.comment)&&
    /polic(?:y|ies)|demonstration|denoiser/i.test(h.comment)));
  const ask=missing.filter(k=>!covered.includes(k));
  audit.covered.push(...covered);
  if(!ask.length)return;
  const parts=[];
  const what=[ask.includes('source')&&'source',ask.includes('count')&&'number'].filter(Boolean);
  if(what.length)parts.push('Report the '+what.join(' and ')+' of demonstrations used to train the policies.');
  if(ask.includes('split'))parts.push('Describe the training, validation and evaluation split, including the unit of partition.');
  if(ask.includes('overlap')){
    const cohorts=refs.flatMap(ref=>[...clean(manuscript[ref]).matchAll(/\b\d+ (?:prespecified |predefined )?(?:[\p{L}–-]+ )?conditions\b/gu)].map(m=>m[0]));
    const detailed=[...new Set(cohorts.filter(t=>/prespecified|predefined/.test(t)))];
    const conditions=detailed.length===1&&cohorts.every(t=>parseInt(t,10)===parseInt(detailed[0],10))
      ?'the '+detailed[0]:'the evaluation conditions';
    parts.push('For each learned policy, state whether any of '+conditions+' also occurred in training or validation.');
  }
  if(ask.includes('shared'))parts.push('Indicate whether the compared policies used the same demonstrations.');
  const reason='The data used to fit and select the policies determine how to interpret their comparison under the evaluation conditions.';
  const id=records.size,grade={category:'reproducibility',severity:'SHOULD_RAISE'};
  const comment=parts.join(' ');
  records.set(id,{id,anchor,refs,source:'policy-data',issue:comment,reason,status:'keep',...grade});
  accepted.set(id,{...blocks.get(anchor),anchor,refs,quote:manuscript[anchor],comment,rationale:reason,...grade});
  audit.added.push({id,fields:ask});
}
function applyProtocol(state,audit){
  if(!audit||state.unreadPages?.length||state.coverage.protocolReview===audit)return;
  state.coverage.protocolReview=audit;
  applyPolicyData(state,audit);
  const {records,accepted,blocks,manuscript,coverage}=state;
  for(const key of audit.missing){
    if(Object.hasOwn(policyFields,key))continue;
    const {anchor,refs}=audit.leads[key];
    const text=clean(manuscript[anchor]);
    const command=coverage.controllerFacts.find(f=>f.ref===anchor&&f.role==='command'&&f.unit);
    const period=text.match(/\d+(?:\.\d+)?\s*(?:ms|s) policy (?:cycle|period)/i)?.[0];
    const method=coverage.controllerFacts.find(f=>refs.includes(f.ref)&&f.platform==='simulation'&&f.role==='evaluation')?.controller;
    const prompts={
      latency:period&&method&&[
        /latency|wall[- ]clock|inference (?:time|duration)|computation time|duration of .*policy/i,
        'For the simulated '+method+' policy, distinguish the scheduled '+period+' from measured inference time. If timed, give the wall-clock duration per update and the compute platform.',
        'The simulated update interval alone does not establish the time needed to compute an action.'],
      closure:command&&[
        /(?:displacement|slider|closure).*(?:control law|track|force|load)|(?:force|load|track).*(?:displacement|slider)/i,
        'Describe how the '+command.controller+' tracked its '+command.value+' '+command.unit+' displacement reference and how that closure law affected contact load.',
        'A displacement command and a force target regulate different quantities. The closure law affects interpretation of the load comparison.'],
      phases:[
        /(?:phase|release|withdrawal).*(?:time|timing|transition|trigger)|(?:when|timing|trigger).*(?:release|withdrawal)/i,
        'Specify the release trigger or transition time after loaded holding.',
        'The reported evaluation windows locate the measurements. The release trigger determines the interval available for withdrawal.'],
      reference:[
        /(?:independent (?:angular |angle )?reference|ground truth).*(?:obtain|acquir|construct|establish|measur)|(?:obtain|construct|establish|acquir|how).*(?:independent (?:angular |angle )?reference|ground truth)/i,
        'Describe how the independent reference angles were obtained for the camera validation.',
        'The accuracy of the reference measurement determines how to interpret the reported camera error.']
    };
    const prompt=prompts[key];
    if(!prompt||!blocks.has(anchor))continue;
    if([...accepted.values()].some(h=>h.refs.some(r=>refs.includes(r))&&prompt[0].test(h.comment))){
      audit.covered.push(key);continue;
    }
    const id=records.size,grade={category:'reproducibility',severity:['phases','latency'].includes(key)?'TIER2_RADAR':'SHOULD_RAISE'};
    const [,comment,reason]=prompt;
    records.set(id,{id,anchor,refs,source:'protocol',issue:comment,reason,status:'keep',...grade});
    accepted.set(id,{...blocks.get(anchor),anchor,quote:manuscript[anchor],refs,comment,rationale:reason,...grade});
    audit.added.push({id,fields:[key]});
  }
}
module.exports={policyProtocol,protocolLeads,inspectProtocol,applyProtocol};
