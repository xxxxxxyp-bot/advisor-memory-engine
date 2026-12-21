'use strict';

// Only a newly generated, untouched pool may be reduced. A reserve entry
// is never a vote or an annotation in the mentor's approval workflow.
const defaultLimit=12;
function validateLimit(limit){
  if(limit!==null&&(!Number.isSafeInteger(limit)||limit<1))
    throw Error('Expected a positive candidate limit or null for the full pool');
}

// Prefer decisions that change the interpretation of a result. No paper,
// page, model, historical outcome or evaluation label enters these rules.
function compactFeatures(a,t,f){
  const has=re=>re.test(t);
  const {overlap,reference}=require('./science_continuity');
  const set=(lane,topic,value)=>Object.assign(f,{lane,topic,value});
  if(a.purpose==='interface'&&has(/\b(?:policy|control\w*|actions?|decision\w*|commands?)\b|控制|决策|动作/u)){
    // The question is about what the reader can infer at the opening.
    // Preserve the disagreement marker on the original candidate.
    set('argument','interface',82);
  }else if(a.purpose==='figure-duplication'){
    set('figure','provenance',68);
  }else if(a.category==='writing'||a.category==='organization'){
    if(!a.purpose&&has(/\b(?:insert|rewrite|replace)\b|改写|替换/u))f.value-=12;
  }else if(a.category==='visual'||a.category==='submission'){
    if(a.purpose==='figure-layout')f.value-=10;
  }else if(has(/\bhigher\b.*\blower\b|\blower\b.*\bhigher\b|升高.*下降|下降.*升高/u)&&has(/\d/u)){
    set('validity','inconsistency',82);
  }else if(has(/\b(?:identifiab\w*|not independent|error propagation|contribution from|contribution of)\b|可辨识|误差传播|非独立/u)&&
     has(/\b(?:interpolat\w*|inver\w*|estimat\w*|inferred|predicted|derived)\b|反演|插值|推算/u)){
    set('method','propagation',has(/\b(?:identifiab\w*|not independent|inverted)\b|可辨识|非独立|反演/u)?84:61);
  }else if(has(/\b(?:train\w*|validation|model selection)\b|训练|选模/u)&&
     (overlap(t)||has(/\b(?:partition\w*|overlap\w*|split|unseen|not seen|leakage|held out|disjoint)\b|划分|独立|重叠|隔离|泄漏/u))){
    set('validity','partition',overlap(t)||has(/\b(?:not seen|overlap\w*|partition\w*|leakage|train test)\b|重叠|划分|泄漏/u)?79:63);
  }else if(has(/\b(?:ablation|mismatch|decimat\w*|downsampl\w*)\b|消融|降采样/u)&&
     has(/\b(?:sampling|frequency|sequence|window|rate|hz)\b|频率|时窗|采样/u)){
    set('validity','ablation',has(/\b(?:window|sequence|duration)\b|窗口|时长/u)?77:60);
  }else if(has(/\b(?:confound\w*|isolates?|attribut\w*|comparable|equivalent|same inputs|same .* inputs)\b|归因|可比|混杂|等效/u)&&
     has(/\b(?:polic\w*|baselines?|control\w*|feedback|conditions|intervention\w*)\b|基线|控制|反馈|工况/u)){
    set('validity','comparison',has(/\b(?:isolates?|equivalent|baselines?|confound\w*)\b|基线|等效|混杂/u)?76:58);
  }else if(reference(t)&&has(/\b(?:established|obtained|derived|measured|calibrated)\b|来源|测得/u)){
    set('method','measurement',72);
  }else if(has(/\b(?:interpolat\w*|inver\w*|measured|independent reference)\b|插值|反演|实测|独立基准/u)&&
     has(/\b(?:identifiab\w*|error\w*|assum\w*|uncertainty|obtained|prediction)\b|可辨识|误差|不确定|测量/u)){
    set('method','measurement',has(/\bindependent reference\b|独立基准/u)?72:54);
  }else if(has(/\b(?:normaliz(?:es?|ation)|denominator|aggregat\w*|markers?)\b|分母|归一化|汇总|散点/u)){
    set('validity','population',has(/\b(?:normaliz(?:es?|ation)|denominator|markers?)\b|分母|归一化|散点/u)?72:60);
  }else if(has(/\b(?:labeling|labelling|classific\w*)\b|标注|分类/u)&&
     has(/\b(?:thresholds?|criteria|criterion|windows?)\b|阈值|窗口|标准/u)){
    set('method','labels',69);
  }else if(has(/\b(?:gain\w*|gating|activates?|activation|feedback law)\b|增益|门控|控制律/u)&&
     a.category==='reproducibility'){
    set('method','parameters',69);
  }
  // Numerical contradictions are more actionable when both sides are
  // stated. Naming a difference alone does not establish a contradiction.
  if(f.topic==='inconsistency'){
    if(has(/\b(?:pseudocode|algorithm|prose|caption|table)\b|伪代码|正文|图注|表格/u)||
       has(/\bhigher\b.*\blower\b|升高.*降低/u))f.value+=7;
    else if(!has(/\d/u))f.value-=14;
  }
  if(has(/\b(?:add|run|perform|conduct|report whether)\b.*\b(?:comparisons?|baselines?|control condition|ablation)\b|新增对照|补充实验/u))f.cost+=7;
  if(has(/\b(?:replace .* with|rewrite as)\b|直接改为|明确写成/u))f.cost+=10;
  if(has(/\bp\d+#\d+\b/u))f.cost+=6;
  if(has(/\b(?:pseudocode|algorithm)\b.*\b(?:prose|text|description)\b|伪代码.*正文/u))f.value+=4;
  if(has(/\b(?:and if not|if generalization|if feasible|if available)\b|如果可行/u))f.cost+=3;
  if(has(/\bstate explicitly that\b|明确指出/u)&&!has(/\b(?:identifiab\w*|not independent)\b|可辨识|非独立/u))f.cost+=10;
  return f;
}

// New structural edits should compete with local writing advice first.
// Reproduce the same ranking without the structural pass to identify
// exactly which substantive requests were displaced, without a topic quota.
function protectScience(p,plan,ranked,notes,limit,rust){
  const byId=new Map(notes.map(n=>[n.id,n]));
  const note=r=>byId.get(r.annotationId);
  const structural=n=>n.category==='writing'&&/^draft-/.test(n.purpose);
  if(!ranked.priority.some(r=>structural(note(r))))return [];
  const old=notes.filter(n=>!structural(n)).map(n=>({...n,draftRepeat:false}));
  const ids=new Set(old.map(n=>n.id));
  const members=plan.units[0].members.filter(m=>ids.has(m.annotationId));
  const prior=require('./mentor_focus').focusCandidates({...p,annotations:old},
    {...plan,units:[{members}]},{route:'bounded',limit,rust,reviewFocus:-2});
  const swaps=[];
  for(const r of prior.priority){
    const n=note(r);
    if(!['science','reproducibility','quantitative'].includes(n.category)||n.severity==='TIER2_RADAR')continue;
    const slot=ranked.reserve.findIndex(v=>v.annotationId===n.id);
    if(slot<0||ranked.reserve[slot].protected)continue;
    const choices=ranked.priority.filter(v=>!v.protected&&note(v).category==='writing'&&!structural(note(v)));
    // Preserve the stronger interface question over a generic local insertion.
    const cost=v=>note(v).draftRepeat?-Infinity:v.score;
    const victim=choices.sort((a,b)=>cost(a)-cost(b))[0];
    if(!victim)break;
    ranked.priority[ranked.priority.indexOf(victim)]=ranked.reserve[slot];
    ranked.reserve[slot]=victim;
    swaps.push({kept:n.id,deferred:victim.annotationId});
  }
  return swaps;
}

function applyBudget(p,coverage,limit=defaultLimit,rust=true,preferences=[],reviewFocus=0){
  validateLimit(limit);
  const pending=p.annotations.filter(a=>a.source==='ai'&&a.status==='pending');
  if(limit===null||pending.length<=limit)return;
  const decisions=new Map();
  for(const row of coverage.memory||[]){
    if(!decisions.has(row.annotationId))decisions.set(row.annotationId,[]);
    decisions.get(row.annotationId).push(row);
  }
  // Freeze today's independent selection before considering prior-only leads.
  // A recalled question must not silently push fresh science out of the pool.
  const carried=pending.filter(a=>a.continuity?.source==='prior'&&a.originalAiText===a.text&&!decisions.has(a.id));
  const pool=carried.length?pending.filter(a=>!carried.includes(a)):pending;
  const current=carried.length?{...p,annotations:pool}:p;
  const members=pool.map(a=>({annotationId:a.id,decisions:decisions.get(a.id)||[]}));
  const plan={paperId:p.id,baseUpdatedAt:p.updatedAt,reviewId:p.reviewId,units:[{members}]};
  const {focusCandidates,terms}=require('./mentor_focus');
  const ranked=focusCandidates(current,plan,{route:'bounded',limit,rust,reviewFocus});
  // Limit new machine suggestions to twelve even on blocker overflow.
  // Keep a separate, explicit record of any deferred protected items.
  const overflowIds=[];
  if(limit===defaultLimit&&ranked.priority.length>limit){
    // Never put a mentor's pending edit into the machine reserve,
    // even if the manuscript already has more than twelve edits.
    const edited=r=>r.reasons.includes('edited');
    ranked.priority.sort((a,b)=>Number(edited(b))-Number(edited(a)));
    const extra=ranked.priority.splice(Math.max(limit,ranked.priority.filter(edited).length));
    overflowIds.push(...extra.map(x=>x.annotationId));
    ranked.reserve.unshift(...extra);
  }
  const swaps=reviewFocus===-2?protectScience(current,plan,ranked,pool,limit,rust):[];
  const influence=require('./mentor_priority').prioritize(ranked,pool,preferences,terms,rust);
  for(const a of carried){
    const row={annotationId:a.id,page:a.page,protected:false,reasons:['previous-review']};
    (ranked.priority.length<limit?ranked.priority:ranked.reserve).push(row);
  }
  if(coverage.continuity?.issues?.length)
    coverage.continuity.moves=require('./science_continuity').stabilize(ranked,pending);
  const ids=new Map(pending.map(a=>[a.id,a]));
  const reserve=ranked.reserve.map(r=>({...ids.get(r.annotationId),status:'deferred'}));
  const hidden=new Set(reserve.map(a=>a.id));
  p.annotations=p.annotations.filter(a=>!hidden.has(a.id));
  p.candidateReserve=reserve;
  coverage.candidateBudget={limit,initial:pending.length,backend:ranked.backend,
    ...(swaps.length?{scienceProtection:swaps}:{}),protectedCount:ranked.protectedCount,overflow:ranked.overflow,overflowIds,influence,
    selected:ranked.priority.map(r=>r.annotationId),restored:[]};
}
// A table and its prose can ask for the same reconciliation on different
// pages. Require both shared evidence and the same named discrepancy.
function sameMetricQuestion(a,b){
  if(![a,b].every(n=>['quantitative','science','reproducibility'].includes(n.category)&&
    n.severity==='SHOULD_RAISE'&&!n.reviewTrack&&!n.memoryIds?.length&&
    n.text===n.originalAiText&&/relative[-\s]+error|相对误差/iu.test(n.text)&&
    /denominator|reconcile|normaliz|relation|same sample|分母|口径|归一化/iu.test(n.text)))return false;
  if(new Set(a.evidenceRefs?.filter(k=>b.evidenceRefs?.includes(k))).size<2)return false;
  const signature=n=>{
    const t=n.text.normalize('NFKC').toUpperCase().replace(/\s+%/gu,'%');
    const rates=[...new Set(t.match(/\d+(?:\.\d+)?%/gu))];
    const metrics=[...new Set(t.replace(/\b(RMSE|MSE|MAE|MAPE)S\b/gu,'$1').match(/\b(?:RMSE|MSE|MAE|MAPE)\b/gu))];
    if(rates.length===1&&metrics.length===1)return rates[0]+'-'+metrics[0];
  };
  return !!signature(a)&&signature(a)===signature(b);
}
module.exports={sameMetricQuestion,compactFeatures,defaultLimit,validateLimit,applyBudget};
