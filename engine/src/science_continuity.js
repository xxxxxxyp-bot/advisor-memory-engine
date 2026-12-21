'use strict';
const {createHash}=require('node:crypto');
const {createReadStream}=require('node:fs');
const {isDeepStrictEqual:equal}=require('node:util');
const {textMap}=require('./review_inquiry');
const {calibrate}=require('./plot_review');

// This ledger is local to one unchanged paper. It contains no mentor votes,
// historical prompts or permissions and never enters independent discovery.
async function fingerprint(paper,file){
  const hash=createHash('sha256');
  hash.update(JSON.stringify([paper.id,paper.lineageId,paper.pages.map(p=>[p.pageNumber,p.textBlocks])]));
  if(file)try{
    for await(const part of createReadStream(file))hash.update(part);
  }catch(error){
    if(['ENOENT','EACCES','EPERM'].includes(error.code))return null;
    throw error;
  }
  return hash.digest('hex');
}
const science=n=>['quantitative','science','reproducibility'].includes(n.category);
const normalize=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[-‐‑–—\s]+/gu,' ');
const overlap=t=>/\b(?:(?:also |already )?(?:occurred|appeared|included|used|seen|present|represented) (?:in|during)|(?:also|already) used for) (?:the )?(?:train\w*|validation)\b|也(?:曾)?(?:用于|出现于|出现在)训练/u.test(t)&&
  /\b(?:conditions?|examples?|cases?|tests?|evaluation|benchmark|assessment|validation|samples?)\b|工况|评估|测试/u.test(t);
const reference=t=>/\bindependent (?:\w+ )?reference(?: \w+)?\b|独立参考/u.test(t)&&
  /\b(?:angle\w*|angular|camera)\b|角度|相机/u.test(t);
const split=t=>overlap(t)||/held out|train(?:ing)? (?:data|set)|partition|leakage|\bsplit\b|留出|泄漏|划分/u.test(t);
function topic(body){
  const t=normalize(body);
  if(/markers?|标记点|散点/u.test(t)&&/aggregat|subset|observations|汇总|子集/u.test(t))return 'marker-population';
  if(split(t)){
    if(/estimator training|classifier training|估计器训练|分类器训练/u.test(t))return 'estimator-partition';
    if(/trajector|轨迹/u.test(t)&&/fitt|estimat|classifier|motion conditioned|拟合|估计器|分类/u.test(t))return 'estimator-partition';
    if(/polic|demonstration|策略|演示/u.test(t))return 'policy-partition';
    return 'data-partition';
  }
  if(reference(t))return 'camera-reference';
  if(/contact gat|接触门控/u.test(t))return 'contact-gating';
  if(/macro.?f1|宏平均/u.test(t)&&/accura|准确率/u.test(t))return 'metric-tradeoff';
  if(/reference governor|参考调节器/u.test(t))
    return /(?:component|present|residual|deployed|evaluated|归因|残差|部署)/u.test(t)?'hardware-scope':'reference-governor';
  if(/gain|feedback|增益|反馈/u.test(t)&&/force|load|力|负载/u.test(t))return 'feedback-parameters';
  if(/reference|参考/u.test(t)&&/camera|相机/u.test(t))return 'camera-reference';
  if(/denominator|分母/u.test(t))return 'denominator';
}
function anchor(n,m){
  return n.evidenceRefs?.find(k=>k.startsWith('p'+n.page+'#')&&m[k]?.includes(n.excerpt));
}
function eligible(n){
  return n.source==='ai'&&science(n)&&!n.memoryOnly&&!n.memoryIds?.length&&
    n.status==='pending'&&n.originalAiText===n.text&&!n.peerWarning&&!n.visualConflict&&
    !n.reviewTrack&&n.severity==='SHOULD_RAISE';
}
function plotEvidence(c,ref,manuscript){
  const plot=c.vision?.plots?.find(p=>p.caption===manuscript[ref]&&ref.startsWith('p'+p.page+'#'));
  if(!plot?.dual||!plot.geometry?.series||plot.reads?.length!==2||new Set(plot.reads.map(r=>r.model)).size!==2||
     !plot.reads.every(r=>r.model&&r.axesVerified&&r.summaryVerified&&!r.error))return;
  const s=plot.calibration?.summary;
  if(!s?.separated)return;
  try{if(!equal(calibrate(plot)?.summary,s))return;}catch{return;}
  return {label:plot.label,summary:s,models:plot.reads.map(r=>r.model).sort(),
    confirmations:plot.reads.filter(r=>r.separationVerified).length,
    sameDirection:plot.reads.every(r=>Number.isFinite(r.markerMax)&&
      Math.sign(r.markerMax-s.printedMax)===Math.sign(s.max-s.printedMax))};
}
function priorProof(old,n,ref,m,kind){
  const value=old.revisionValue?.decisions?.find(r=>r.id===n.valueReviewId&&r.anchor===ref&&r.comment===n.text);
  if(value?.status!=='retain'||value.basis==='unverified')return;
  if(kind==='marker-population'){
    const proof=plotEvidence(old,ref,m);
    const d=old.decisions?.find(d=>d.anchor===ref&&d.source==='visual'&&d.status==='keep'&&
      d.peerReview?.verified&&d.peerReview.residual===n.text);
    if(d&&proof?.confirmations===2&&m[d.peerReview.ref]?.includes(d.peerReview.quote))return proof;
  }
  if(kind==='estimator-partition'&&n.discoveryTrack==='independent'&&
    old.discoveryReview?.decisions?.some(r=>r.anchor===ref&&r.status==='keep'&&equal(r.refs,n.evidenceRefs)&&split(normalize(r.reason)))&&
    /held[ -]out|留出/iu.test(m[ref]))return {scope:'estimator-partition'};
}
// A verified quote about an aggregate is not necessarily a verified
// answer about the sample behind each marker. Treat a convention-based
// inference as disputed only with independent, repeated plot evidence.
function conventionOnly(d,m,ref,request){
  const p=d.peerReview;
  const printable=t=>String(t||'').replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu,'$1').replace(/\s+/gu,' ').trim();
  if(d.source!=='visual'||d.status!=='drop'||d.anchor!==ref||
    !p?.verified||p.status!=='answered'||p.request!==request||!p.quote||
    !printable(p.quote)||!printable(m[p.ref]).includes(printable(p.quote))||!m[ref])return false;
  const answer=normalize(p.answer);
  if(!/plotting conventions?|by convention|conventionally|implicitly|implied by|按惯例|绘图惯例/u.test(answer))return false;
  const evidence=normalize([m[p.ref],m[ref]].join(' '));
  return /rmse|mean square|均方根/u.test(evidence)&&
    !/markers?|points?\b|dots?\b|trials?\b|samples?\b|subsets?|aggregat|averag|binned|each\b|observations? (?:are|correspond|represent)|plotted|散点|数据点|各点|每个|样本|子集|汇总|平均|分箱/u.test(evidence);
}
function review(paper,c,hits,digest,force){
  const ledger=c.continuity={digest,issues:[]};
  const old=paper.reviewCoverage;
  if(!force||!digest||old?.continuity?.digest!==digest||old.unreadPages?.length||c.unreadPages?.length||c.scienceWarning)return;
  const m=textMap(paper.pages);
  for(const n of paper.annotations){
    if(!eligible(n)||n.continuity?.source==='prior'||!n.excerpt||!n.evidenceRefs?.every(k=>m[k]))continue;
    const ref=anchor(n,m),kind=topic(n.text);
    if(!ref||!kind)continue;
    const log={ref,kind,state:'not-rediscovered'};
    ledger.issues.push(log);
    const matches=hits.filter(h=>science(h)&&h.anchor===ref&&topic(h.comment)===kind);
    if(matches.length){
      log.state='rediscovered';
      if(matches.length===1&&matches[0].severity==='SHOULD_RAISE'&&!matches[0].reviewTrack&&!matches[0].peerWarning)
        matches[0].continuity={kind,ref,source:'current'};
      continue;
    }
    // Never infer resolution solely from absence. A later rebuttal wins.
    const concerns=[...(c.decisions||[]),...(c.discoveryReview?.decisions||[]),...(c.revisionValue?.decisions||[])];
    const inferred=kind==='marker-population'&&concerns.find(d=>conventionOnly(d,m,ref,n.text));
    if(concerns.some(d=>d!==inferred&&d.anchor===ref&&['drop','answered','hold','duplicate','resolved'].includes(d.status)&&
      (kind===topic([d.issue,d.comment,d.reason].join(' '))||d.source==='visual'&&kind==='marker-population'))){
      log.state='counterevidence';continue;
    }
    const proof=priorProof(old,n,ref,m,kind);
    if(!proof)continue;
    if(kind==='marker-population'){
      const now=plotEvidence(c,ref,m);
      if(!now?.confirmations||!now.sameDirection||!equal(now.summary,proof.summary)||now.label!==proof.label||
        !equal(now.models,proof.models))continue;
      if(inferred){
        if(now.confirmations!==2)continue;
        log.dispute='aggregate-only';
      }else if(!c.decisions.some(d=>d.anchor===ref&&d.status==='unverified'&&d.source==='visual'))continue;
    }else if(!c.discoveryReview||c.discoveryReview.decisions?.some(d=>d.anchor===ref&&d.status==='unverified'))continue;
    const block=paper.pages.find(p=>p.pageNumber===n.page).textBlocks[Number(ref.split('#')[1])];
    log.state='prior-pending';
    const rationale=inferred?
      '两轮读图均支持核对样本范围。本轮放行依据只引用总体统计量，并按绘图惯例推定点的含义。请确认各点与总体样本的关系，不据此判定统计错误。':
      kind==='marker-population'?
      '同稿上轮两模型均支持，本轮读点不一致。请核对图中可见点和统计量的样本范围，不据此认定计算错误。':
      '同稿上轮已核验，本轮未独立再次提出。请确认训练与评估样本的划分是否已有交代。';
    const comment='【上轮待核】'+n.text;
    hits.push({page:n.page,block,anchor:ref,quote:n.excerpt,refs:n.evidenceRefs,comment,rationale,
      category:n.category,severity:'SHOULD_RAISE',purpose:n.purpose,reviewTrack:'disputed',
      continuity:{kind,ref,source:'prior'}});
    // Review-local annotation UUIDs change on replay. Bind audit identity
    // to the verified request rather than to a mutable queue position.
    const id='prior-'+createHash('sha256').update(JSON.stringify([kind,ref,n.text])).digest('hex');
    c.decisions.push({id,source:'continuity',anchor:ref,refs:n.evidenceRefs,
      status:'pending',reason:rationale,comment});
  }
}
// Selection can trade a routine local insertion for an unresolved core
// question. No switch changes a mentor decision, a blocker or the draft plan.
function stabilize(ranked,notes){
  const ids=new Map(notes.map(a=>[a.id,a]));
  const note=r=>ids.get(r.annotationId);
  const moves=[];
  const stable=new Set(['estimator-partition','policy-partition','marker-population','feedback-parameters','contact-gating','camera-reference']);
  const rows=[...ranked.reserve].sort((a,b)=>Number(note(b).continuity?.source==='prior')-Number(note(a).continuity?.source==='prior'));
  for(const row of rows){
    const n=note(row);
    if(!n.continuity||row.protected||!stable.has(n.continuity.kind)||
      row.reasons.some(s=>['mentor-settled','check-release','check-existing-answer','edited','check-dispute'].includes(s)))continue;
    if(row.reasons.includes('similar-request')&&ranked.priority.some(r=>{
      const a=note(r);
      return science(a)&&(a.text===n.text||topic(a.text)===n.continuity.kind||
        a.evidenceRefs?.[0]===n.evidenceRefs?.[0]);
    }))continue;
    const candidates=ranked.priority.filter(r=>{
      const a=note(r);
      return !r.protected&&!r.reasons.includes('follow-up')&&a.category==='writing'&&!a.purpose&&!a.reviewTrack&&!a.peerWarning&&!a.memoryIds?.length;
    });
    if(ranked.priority.filter(r=>note(r).category==='writing').length<=2)break;
    const victim=candidates.sort((a,b)=>a.score-b.score)[0];
    if(!victim)break;
    ranked.reserve[ranked.reserve.indexOf(row)]=victim;
    ranked.priority[ranked.priority.indexOf(victim)]=row;
    moves.push({in:n.id,out:victim.annotationId});
  }
  return moves;
}
// A merged text rectangle can contain the value from row N and the label
// from row N+1. Linear text order then cannot prove a numerical conflict.
function tableAmbiguity(hit,pages){
  const t=hit.comment||'';
  if(hit.severity!=='SHOULD_RAISE'||hit.visualEvidence?.length||hit.category==='writing'||
     !/(?:table\s*\d+|表\s*\d+)/iu.test(t)||!/(?:disambiguate|reconcil|contradict|inconsisten|conflict|does not match|矛盾|不一致|核对)/iu.test(t)||
     (t.match(/\d+(?:\.\d+)?\s*[%％]/gu)||[]).length<2)return;
  const group=new Map();
  for(const ref of new Set(hit.refs||[])){
    const id=/^p(\d+)#(\d+)$/u.exec(ref);
    if(!id)continue;
    const b=pages.find(p=>p.pageNumber===Number(id[1]))?.textBlocks[Number(id[2])];
    if(!b||!b.w||!b.h)continue;
    if(!group.has(id[1]))group.set(id[1],[]);
    group.get(id[1]).push({ref,b});
  }
  for(const items of group.values())for(const {ref,b} of items){
    if(!/^\s*\d+(?:\.\d+)?\s*%?\s*\n[\s\S]*\p{L}[\s\S]*\d/u.test(b.text))continue;
    const inside=items.filter(v=>v.ref!==ref&&v.b.x>=b.x-0.001&&v.b.x+v.b.w<=b.x+b.w+0.001&&
      Math.abs(v.b.y-b.y)<0.1*b.h&&v.b.h<b.h*0.8);
    const label=inside.find(v=>/\p{L}/u.test(v.b.text)&&! /^\s*\d/u.test(v.b.text));
    const value=inside.find(v=>/^\s*\d/u.test(v.b.text));
    if(label&&value&&label.b.x+label.b.w<=value.b.x)return [ref,label.ref,value.ref];
  }
}
function verifyTables(hits,pages,coverage){
  return hits.filter(h=>{
    const refs=tableAmbiguity(h,pages);
    if(!refs)return true;
    (coverage.tableChecks??=[]).push({anchor:h.anchor,comment:h.comment,refs,status:'unverified',reason:'overlapping-table-cells'});
    return false;
  });
}
module.exports={conventionOnly,tableAmbiguity,verifyTables,overlap,reference,fingerprint,review,topic,stabilize,plotEvidence};
