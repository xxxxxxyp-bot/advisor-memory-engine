'use strict';
const {read,bind,attach,verify}=require('./review_inquiry');
const text=s=>typeof s==='string'&&!!s.trim();

// An invalid secondary citation never becomes evidence. To reconsider a
// candidate, retain the original question and *only* real source addresses.
// A fresh reading and independent verification must both succeed.
function repairLead(row,role,manuscript){
  if(!text(row?.anchor)||!Object.hasOwn(manuscript,row.anchor)||!Array.isArray(row.refs)||
    !text(row.action)||!text(row.issue)||!text(row.impact))return;
  const valid=row.refs.filter(k=>text(k)&&Object.hasOwn(manuscript,k));
  if(!valid.length||valid.length===row.refs.length)return;
  return {purpose:role,anchor:row.anchor,refs:[...new Set([row.anchor,...valid])],issue:row.issue,
    action:row.action,invalidCount:row.refs.length-valid.length};
}
const narrow=[
  'A methodological request can be disproportionate even when the underlying author decision needs one sentence of rationale. Revisit the following provisional questions. Prefer a narrower, defensible question to a demand for new tests. Do not assume any observation, outcome or instrument not present in the text. Respect the stated scope, prior answers and alternative explanations. Skip redundant, speculative, purely numerical or style requests.',
  'For mechanism, test whether the simplification is materially consequential in the claimed regime. Ask what assumption or boundary justifies a single-valued mapping, without presupposing the result. Rebuild the citations from scratch. Keep a physically meaningful question separate from an alleged measurement error.',
  'For a feedback design decision, reconstruct what quantity is regulated, what observation is available at each tick, and whether there is a meaningful target error. Where the author chose a direct feedback or switching law without explaining why, consider the most elementary textbook error regulator that uses the same measurements, including history of tracking error if feasible. Name the concrete conventional alternative, and ask briefly why it was or was not suitable on the task time scale. Do not demand implementation, a new comparison, tuning or stability proofs. Do not assume that regulation is the right objective. If no plausible objective exists or the rationale is already clear, skip.',
  'For structure compare the actual order of parallel chapters using their headings and cited first uses. Preserve a coherent preview. Identify the concrete subsection whose evidence arrives late and cite both that subsection and a counterpart from another chapter. Give a small move or a signpost that preserves the chosen narrative. Avoid saying something is missing when presented elsewhere.',
  'Return only restored items in a JSON array of {id,anchor,refs,issue,action,impact}, one per supplied id at most. Cite a short passage by exact block ID at the suggested editing location, and other necessary block IDs in refs. Write a single focused request per item. Never mention the review process or internal source IDs to the author.'
].join('\n');
async function recheckInquiry({callLlm,manuscript,coverage,hits}){
  const audit={status:'complete',decisions:[]};
  const leads=(coverage.inquiry?.sources||[]).flatMap(v=>v.repairable||[]);
  const feedback=/\b(?:control(?:ler)?s?|actuat\w*|feedback|servo\w*|deceleration|closed.loop)\b|控制|反馈|伺服|执行器/iu;
  for(const d of coverage.inquiry?.decisions||[]){
    const record=coverage.decisions.find(r=>r.id===d.decisionId);
    if(!record)continue;
    if(d.purpose==='structure'&&d.status==='uncertain'||d.purpose==='alternative'&&
        ['answered','uncertain'].includes(d.status)&&feedback.test(record.issue)){
      leads.push({anchor:record.anchor,refs:record.refs,purpose:d.purpose,issue:record.issue,objection:d.reason});
    }
  }
  audit.considered=leads.length;
  if(!leads.length)return {candidates:[],audit};
  let rows;
  try{rows=await read(callLlm,'inquiry-repair',false,narrow,{manuscript,leads:leads.map((v,id)=>({...v,id})),
    existing:hits.map(({anchor,comment})=>({anchor,comment}))})}
  catch{return {candidates:[],audit:{...audit,status:'failed'}}}
  const candidates=[];
  for(const [id,lead] of leads.entries()){
    const found=rows.filter(r=>r?.id===id||r?.id===String(id));
    const c=found.length===1&&bind(found[0],manuscript,lead.purpose);
    if(!c||!c.refs.some(k=>lead.refs.includes(k)))continue;
    if(c.purpose==='structure'&&coverage.chapters?.length>1){
      const chapterCount=coverage.chapters.filter(g=>c.refs.some(k=>{
        const n=Number(k.slice(1).split('#')[0]);return n>=g.start&&n<=g.end;
      })).length;
      if(chapterCount<2)continue;
    }
    candidates.push(c);
  }
  return {candidates,audit};
}
async function recheckDocument({callLlm,coverage,hits,manuscript,pages,getImage}){
  if(!coverage.inquiry||callLlm.purposeReview===false)return;
  const {guardPlots}=require('./plot_guard');
  const {consolidateWriting}=require('./writing_consolidation');
  const {recheckFigures}=require('./figure_recheck');
  const ctx={callLlm,coverage,hits,manuscript,pages,getImage};
  const audit=coverage.secondReview={};
  const recorded=async (name,fn)=>{
    try{await fn(ctx);audit[name]='complete'}
    catch{audit[name]='incomplete'}
  };
  const visual=getImage&&coverage.figureReview?.observations?.length?
    recheckFigures(ctx).catch(()=>({candidates:[],audit:{status:'failed'}})):null;
  const inquiry=recheckInquiry(ctx);
  await recorded('plots',guardPlots);
  await recorded('opening',consolidateWriting);
  const records=new Map(coverage.decisions.map(d=>[d.id,d]));
  const blocks=new Map(pages.flatMap(p=>p.textBlocks.map((block,i)=>['p'+p.pageNumber+'#'+i,{page:p.pageNumber,block}])));
  const [v,m]=await Promise.all([visual,inquiry]);
  // Inspect the original question, complete document and objections again.
  // An unverified recheck cannot replace any retained comment.
  for(const [name,result,peer] of [['design',m,true],['figures',v,true]]){
    if(!result)continue;
    const {candidates}=result;
    const decisions=await verify({callLlm,manuscript,peer,candidates,existing:hits,stage:'recheck-'+name});
    const accepted=new Map();
    attach({candidates,decisions,blocks,records,accepted});
    hits.push(...accepted.values());audit[name]={...result.audit,decisions};
  }
  coverage.decisions=[...records.values()];
  await recorded('interfaces',require('./interface_questions').restoreQuestions);
  require('./review_disputes').mentorDisputes(ctx);
  coverage.unverifiedCandidates=coverage.decisions.filter(d=>d.status==='unverified').map(d=>d.id);
}
module.exports={repairLead,recheckInquiry,recheckDocument};
