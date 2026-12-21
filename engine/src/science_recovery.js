'use strict';
// A second discovery channel gets the manuscript before seeing any proposed
// edits. Only the verifier sees existing edits, to avoid anchoring discovery.
const {read,bind,verify,attach}=require('./review_inquiry');
const schema='Return only an array of {anchor,refs,issue,action,impact}. Use the manuscript language. anchor is the exact block ID where clarification is needed. refs must include other exact block IDs supporting both endpoints. Ask a single specific question or minimal edit with a concrete consequence. Never assert an unknown answer or require new tests. Skip requests already answered at the relevant point. Return [] if none.';
const trace=[
  'Read as a systems scientist checking independently reproducible claims. Trace the path from acquisition and calibration through inference to downstream use, and from intervention to reported outcome. Which measurement or reference underlies each estimated quantity? For each comparison identify who saw what information, what feedback or action transformations were applied, and whether settings and sampling windows were comparable. Audit selection versus independent evaluation at the level of the actual experimental unit. Distinguish simulated, physical, fitted and held-out evidence.',
  'At a dynamic measurement or control boundary, identify the specific model and ask whether rates, path history or different phases can affect the same reported state. If a custom regulator has a target and error signal, examine why a conventional P, PI or PID law may or may not fit the same objective and constraints. Ask only for the relevant rationale. Different models must be evaluated separately. Follow concrete evidence, avoid a checklist.'
].join('\n');
const bridge=[
  'Use only this opening, in reading order. Follow quantities from sensing or inference through decisions to the claimed outcome. Consider especially a named intermediate estimate presented alongside an action or control policy. Does the estimate actually enter the downstream decision, or are the two separate outputs with shared inputs? Do not guess. If the text leaves both interpretations viable, ask the author to disambiguate at the first transition. No general overview, implementation, definitions or numeric corrections.',
  'Each action must itself be a neutral question ending with a question mark, containing both alternatives joined by "or" (or 还是 in Chinese), and naming both operations. No request to add a method. Skip already clear contributions. Anchor and refs must identify distinct passages in this opening.'
].join('\n');
const sequence=[
  'Your sole task is to compare prerequisite order in parallel chapters. Trace where a reader first needs an apparatus, construction detail, calibration or label definition to interpret a demonstration or result, then locate the later section that supplies it. Check whether analogous chapters introduce these prerequisites before using them. Distinguish deliberate overview and evidence needed for a detailed demonstration. Do not ask about omitted chapters, cross references to absent chapters, equations, wording or figure layout.',
  'Only return consequential inversions. Anchor the edit at the earlier use, cite the later defining section and the parallel chapter by block IDs. Give the specific section numbers or names. Propose a minimal move or a short preview clarifying the dependency. Do not prescribe a uniform outline.'
].join('\n');
const contracts=[
  'Audit only this chapter. Work backwards from each major conclusion to its supporting experiment. Test the strongest interpretation against the local methods, formulas, algorithms and figure captions. Look for discrepancies that would change what a result means. Prefer an unresolved conflict between two exact passages over requests to report more numbers.',
  'Reconstruct how the same physical quantity is measured, inferred and used across different regimes and control branches. Compare the pseudocode with the prose, including direction, thresholds, saturation and units. Verify labels and independence from model selection, and what information an ablation changes. Do not treat text extraction artifacts as errors. Do not request missing parts of the dissertation or arbitrary extra baselines.',
  'Write a question that cites two specific facts and asks for the minimal clarification. No raw block IDs in author-facing text.'
].join('\n');
const tasks={reader:bridge,sequence,causal:trace,contracts};
const kinds={reader:'interface',sequence:'structure',causal:'science',contracts:'science'};
async function independent(callLlm,manuscript,role,chapters,focus){
  const work=[],audit={role,status:'complete',invalid:0};
  const local=focus?{focus}:{};
  if(focus)audit.start=focus.start;
  try{
    const prompt=tasks[role]+(focus&&role==='sequence'?' Only propose edits to the focus chapter. Start with its last methods section and check for dependencies backwards from there.':'');
    const rows=await read(callLlm,'independent-'+role,false,prompt+'\n'+schema,{chapters,manuscript,...local});
    const seen=new Set();
    for(const r of rows){
      const purpose=kinds[role];
      const c=bind(r,manuscript,purpose);
      if(!c||/\bp\d+#\d+\b/iu.test(c.action)||
         purpose==='interface'&&(!/[?？]/u.test(c.action)||!(/\bor\b|还是|或者|抑或/iu.test(c.action)))||
         purpose==='structure'&&(!validSequence(c,chapters,focus))){
        audit.invalid++;continue;
      }
      if(!seen.has(c.action))work.push(c);
      seen.add(c.action);
    }
    if(audit.invalid)audit.status='partial';
  }catch{audit.status='failed';}
  return {work,audit:{...audit,count:work.length}};
}
function validSequence(c,chapters,focus){
  const page=k=>Number(k.split('#')[0].slice(1));
  const chapter=k=>chapters.find(g=>page(k)>=g.start&&page(k)<=g.end);
  const own=chapter(c.anchor);
  return own&&(!focus||focus===own)&&!own.overview&&c.refs.some(k=>chapter(k)===own&&page(k)>page(c.anchor))&&
    c.refs.some(k=>chapter(k)&&chapter(k)!==own&&!chapter(k).overview);
}
function begin(callLlm,manuscript,chapters){
  const work=[independent(callLlm,manuscript,'causal',chapters)];
  const body=chapters.filter(g=>!g.overview);
  const within=chapter=>Object.fromEntries(Object.entries(manuscript).filter(([k])=>{
    const page=Number(k.split('#')[0].slice(1));
    return page>=chapter.start&&page<=chapter.end;
  }));
  if(body.length>1)for(const chapter of body){
    work.push(independent(callLlm,within(chapter),'contracts',[chapter],chapter));
    if(callLlm.writingReview!==false)
      work.push(independent(callLlm,manuscript,'sequence',chapters,chapter));
  }
  if(callLlm.writingReview!==false){
    const {readingStages}=require('./writing_sections');
    for(const chapter of chapters.length?chapters:[null]){
      const part=chapter?within(chapter):manuscript;
      const refs=readingStages(part).flatMap(stage=>stage.refs);
      if(refs.length)work.push(independent(callLlm,Object.fromEntries(refs.map(k=>[k,part[k]])),'reader',[]));
    }
  }
  return Promise.all(work);
}
async function recover(ctx,pending,blocks){
  const {callLlm,manuscript,coverage,hits}=ctx;
  const result=await pending;
  const candidates=result.flatMap(r=>r.work);
  const decisions=await verify({callLlm,peer:true,manuscript,candidates,existing:hits,stage:'science-recovery'});
  const accepted=new Map(),records=new Map(coverage.decisions.map(d=>[d.id,d]));
  const seen=new Set(hits.map(h=>h.comment));
  for(const [i,c] of candidates.entries()){
    const d=decisions[i];
    if(d.status!=='keep')continue;
    if(seen.has(c.action))d.status='duplicate';
    else seen.add(c.action);
  }
  attach({candidates,decisions,blocks,accepted,records});
  for(const [id,h] of accepted){
    h.discoveryTrack='independent';
    if(h.purpose==='interface')h.category=records.get(id).category='writing';
    hits.push(h);
  }
  coverage.decisions=[...records.values()];
  coverage.discoveryReview={sources:result.map(r=>r.audit),decisions,added:accepted.size};
  coverage.unverifiedCandidates=coverage.decisions.filter(r=>r.status==='unverified').map(r=>r.id);
}
module.exports={begin,recover};
