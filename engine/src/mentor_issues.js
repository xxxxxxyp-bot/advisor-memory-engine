'use strict';

// An index of existing requests, scoped to this exact manuscript. This module
// has no model interface. A hit on a word (or an old decision) cannot close a
// question. Only the mentor can mark an individual request resolved.
const {textMap}=require('./review_inquiry');
const {sourceHash,conditionRefs,taskFor}=require('./mentor_index');
const {expandContexts}=require('./mentor_context');
const {splitPurposes}=require('./mentor_parts');
const {searchEvidence}=require('./mentor_search');
const version=1; // bump when splitting, retrieval or evidence semantics change
const eligible=h=>h.annotationId&&!h.writingRuleId&&!h.localOnly&&!h.memoryOnly&&
  ['science','reproducibility','quantitative'].includes(h.category);
const unique=xs=>[...new Set(xs)];
const norm=s=>s.normalize('NFKC').replace(/(\p{L})-\s+(?=\p{Ll})/gu,'$1').toLowerCase().replace(/\s+/gu,' ').trim();
const fingerprint=h=>sourceHash([version,h.annotationId,h.anchor,h.refs,h.quote,h.sourceRefs,h.comment,
  h.purpose,h.category,h.severity,h.rule?.id,h.targetKey,h.visualEvidence,h.visualConflict,h.peerWarning]);

// Shared predicates stay attached to all their objects. Only split an
// enumeration of independently checkable subjects, never a choice of fixes.
// The focus is a literal substring, not a newly written request.
function facets(p){
  if(p.conditional||p.alternative)return [p];
  const roles={
    'split-size':{train:/\btrain(?:ing)?\b/i,validation:/\bvalidation\b/i,test:/\btest(?:ing)?\b/i},
    'test-independence':{fit:/\bfitting\b/i,selection:/\bmodel selection\b/i},
    'metric-population':{rmse:/\bRMSE\b/i,maximum:/\bmaximum absolute error\b/i},
    'damage-description':{component:/\bwhich (?:part|component)\b/i,damage:/\bspecific damage\b/i},
    'data-split':{development:/\btraining,? (?:and )?validation\b/i,evaluation:/\bevaluation\b/i,
      unit:/\b(?:unit of partition|partition(?:ing)? unit)\b/i}
  };
  // "Did any X or Y leak?" requires checking both groups. "Use X or Y"
  // offers alternatives and must not be interpreted as two requirements.
  if(p.purpose==='split-overlap'&&/\b(?:any|whether)\b/i.test(p.text))
    roles['split-overlap']=/\btraining or validation\b/i.test(p.text)?
      {train:/\btraining\b/i,validation:/\bvalidation\b/i}:
      {trajectory:/\btrajector(?:y|ies)\b/i,scene:/\bscenes?\b/i};
  const patterns=roles[p.purpose];
  if(!patterns)return [p];
  const fields=Object.entries(patterns).map(([facet,re])=>[facet,p.text.match(re)?.[0]]);
  if(!fields.every(([,text])=>text))return [p];
  return fields.map(([facet,focus])=>({...p,key:p.key+'/'+facet,facet,focus}));
}

// Direct answers are deliberately narrow. A number must count the requested
// object in the stated population. An explicitly stated assumption is not a
// validation of its fidelity or a bound on label error.
const count=/\b(?:\d[\d,]*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+teen|[a-z]+ty) (?:held[ -]out|test) (?:simulation |simulated |experimental )?trajector(?:y|ies)\b/gu;
function direct(part,s){
  if(/\b(?:not|never|no|may|might|could|would|assume that|unknown|unclear|expected|planned|approximately|fewer than|more than|at least|at most)\b|[?？]/u.test(s))return;
  if(part.purpose==='sample-count'&&part.object==='trajectory'&&/held[ -]out|test/iu.test(part.text)&&
     !/\bper\b|each|by class/iu.test(part.text)){
    const matches=s.match(count)||[];
    if(matches.length===1&&/held[ -]out/u.test(matches[0])===/held[ -]out/iu.test(part.text)&&
      !/\b(?:subset|example|out of|only show|selected from)\b/u.test(s))return 'explicit-count';
  }
  if(part.purpose==='model-assumption'&&/linear/iu.test(part.text)&&/interpolat/iu.test(part.context)&&
    /\baccelerat\w*\b[^.!?]*\b(?:remain\w*|assum\w*|is|was) (?:to be )?linear\b[^.!?]*\binterpolat\w*/u.test(s))
    return 'explicit-assumption';
  if(part.purpose==='damage-description'&&part.facet==='component'&&
    /\b(?:damaged|broke|fractured) (?:the |a |an )?(?:\w+ )?(?:hand|sensor|connector|actuator|finger|motor|cable)\b/u.test(s))
    return 'explicit-component';
}

// Related evidence, including a definition, a marginal distribution or a
// result on a named "test" set, is kept distinct from a direct answer.
const related={
  'data-split':/\b(?:training|test|held[ -]out|split|partition)\b/u,
  'split-overlap':/\b(?:training|train|excluded|partition|independent)\b/u,
  'test-independence':/\btest (?:data|set)/u,
  'trial-allocation':/\btrials? (?:per|for each|across)\b/u,
  'parameter-bounds':/\b(?:interval|clip|bounds?)\b/u,
  'controller-parameters':/\b(?:gain|reference force|force reference)\b/u,
  'impact-conditions':/\b(?:impact|thick\w*)\b/u,
  'metric-population':/\b(?:rmse|maximum absolute error)\b/u,
  'operating-scope':/\b(?:static|regime|plateau|operating|increment\w*|perturbation)\b/u,
  'sample-count':/\b(?:samples?|specimens?|trials?|trajectories|demonstrations?)\b/u,
  'validation-scope':/\b(?:velocity command\w*|commanded velocit\w*|validated)\b/u
};

// An evaluation cohort can be described in a different paragraph from
// training. Require the precise quoted cohort and its dimensions, and an
// explicit link to evaluation. No inference about how it was held out.
function evaluationGroup(hit,candidates){
  const cohort=norm(hit.comment).match(/\b\d+ (?:prespecified |predefined )?[\p{L}–-]+ conditions\b/gu);
  if(cohort?.length!==1)return;
  const cited=candidates.filter(c=>hit.sourceRefs?.includes(c.anchor));
  const matches=cited.filter(c=>{
    const s=norm(c.quote);
    return s.includes(cohort[0])&&/\b(?:compared|paired|evaluated|tested)\b/u.test(s)&&
      /\b\d+ (?:targets?|levels?|values?) per\b/u.test(s)&&!/\b(?:not|would|could|planned)\b/u.test(s);
  });
  const evaluation=cited.filter(c=>/\bduring evaluation\b/u.test(norm(c.quote)));
  if(matches.length===1&&evaluation.length)return unique([...matches,...evaluation].flatMap(c=>c.refs));
}

function assess(hit,part,candidates){
  const anchor=candidates.find(c=>c.anchor===hit.anchor);
  // Only continuous text at the verified anchor can support a direct
  // extraction. Remote retrieval never transfers observations between setups.
  const allowed=anchor&&!hit.visualEvidence&&!hit.visualConflict&&!hit.peerWarning&&
    hit.severity!=='MUST_BLOCK'&&!part.conditional;
  if(allowed&&part.purpose==='data-split'&&part.facet==='evaluation'){
    const refs=evaluationGroup(hit,candidates);
    if(refs)return {finding:'answer-candidate',rule:'evaluation-cohort',refs};
  }
  const rule=allowed&&direct(part,norm(anchor.quote));
  if(part.purpose==='split-overlap'&&part.facet==='trajectory'&&anchor&&
     /\bheld[ -]out (?:simulation |simulated |experimental )?trajector/u.test(norm(anchor.quote)))
    return {finding:'partial',rule:'declared-holdout',refs:anchor.refs};
  const evidence=rule?[anchor]:candidates.filter(c=>
    (c.anchor===hit.anchor||hit.sourceRefs?.includes(c.anchor))&&related[part.purpose]?.test(norm(c.quote)));
  return {finding:rule?'answer-candidate':evidence.length?'partial':'unverified',
    ...(rule?{rule}:{}),refs:unique(evidence.flatMap(c=>c.refs))};
}

function queryEvidence(visible,queries,{rust=true}={}){
  if(!queries.length)return [];
  const ranked=searchEvidence(visible,queries,{rust});
  const cache=new Map();
  return ranked.map(({refs},i)=>{
    const {kind}=queries[i];
    if(!cache.has(kind))cache.set(kind,conditionRefs(visible,kind));
    return {refs:unique([...refs,...cache.get(kind)])};
  });
}

function buildIssueIndex(pages,hits,{rust=true,previous}={}){
  const visible=textMap(pages),hash=sourceHash(visible);
  const cache=new Map(previous?.version===version&&previous.hash===hash?
    previous.entries.map(e=>[e.fingerprint,e]):[]);
  const selected=hits.filter(eligible);
  const missing=selected.filter(h=>!cache.has(fingerprint(h)));
  const parts=missing.length?splitPurposes(missing,{rust}).map(ps=>ps.flatMap(facets)):[];
  const queries=missing.flatMap((h,i)=>parts[i].map(p=>({
    anchor:h.anchor,quote:h.quote,comment:p.text,purpose:p.purpose,kind:taskFor(h,p.purpose),
    refs:unique([...h.refs,...h.sourceRefs||[]]).filter(k=>Object.hasOwn(visible,k))
  })));
  const rows=queryEvidence(visible,queries,{rust});
  const spans=unique(rows.flatMap(r=>r.refs)).map(anchor=>({anchor,refs:[anchor],quote:visible[anchor]}));
  const contexts=expandContexts(visible,spans,{rust});
  const passages=new Map(spans.map((s,i)=>[s.anchor,{...s,...contexts[i]}]));
  let at=0;
  missing.forEach((h,i)=>{
    const key=fingerprint(h);
    const issues=parts[i].map(part=>{
      const candidates=rows[at++].refs.map(k=>passages.get(k));
      return {...part,...assess(h,part,candidates),candidates:unique(candidates.flatMap(c=>c.refs))};
    });
    cache.set(key,{annotationId:h.annotationId,fingerprint:key,issues});
  });
  const entries=selected.map(h=>cache.get(fingerprint(h)));
  return {index:{version,hash,entries},built:missing.length,reused:selected.length-missing.length};
}

function localSource(index){
  const byAnnotation=new Map(index.entries.map(e=>[e.annotationId,
    unique(e.issues.flatMap(i=>i.candidates)).map(ref=>({refs:[ref]}))]));
  const refs=unique([...byAnnotation.values()].flatMap(facts=>facts.map(f=>f.refs[0])));
  return {hash:index.hash,facts:refs.map(ref=>({refs:[ref]})),byAnnotation};
}

function currentEntries(paper,hits){
  const index=paper.issueIndex;
  if(!index||index.version!==version||index.hash!==sourceHash(textMap(paper.pages)))return [];
  const keys=new Set(hits.filter(eligible).map(fingerprint));
  return index.entries.filter(e=>keys.has(e.fingerprint));
}

module.exports={buildIssueIndex,localSource,currentEntries,queryEvidence};
