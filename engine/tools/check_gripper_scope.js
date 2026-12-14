'use strict';
// Read-only, gripper study probes for the reviewer. These English wording
// indicators flag suggestions for inspection. They never edit or grade a review.
const fs=require('node:fs');
const normalize=text=>String(text||'').normalize('NFKC').toLowerCase()
  .replace(/[-–—‑_/]/gu,' ').replace(/\s+/gu,' ').trim();

function signals(text){
  const t=normalize(text);
  const clauses=t.split(/[;!?]|\.(?=\s|$)/u);
  const policy=/ddim|denois|\bpolicy\b|inference|simulation cycle/.test(t);
  const latency=/latency|run ?time|wall (?:clock )?time|(?:processing|execution|comput(?:e|ation)|inference) time|duration|deadline|time (?:taken|needed)|how long/.test(t);
  const hardware=clauses.some(s=>/\bhardware\b|real (?:robot|world)|physical platform/.test(s)&&
    !/comput(?:ing|e) hardware|inference hardware|if .*(?:executed|used|deployed|applicable|measured)|(?:not|never) (?:on |run on )?hardware/.test(s));
  const gripper=/gripper|slider|closure controller/.test(t);
  const mapping=/slider|displacement/.test(t)&&/load|force/.test(t)&&
    /how|relat|map|translat|determin|convert|resulting|achieved/.test(t);
  const law=/closure (?:control|law|gain)|displacement (?:control|law|gain)|slider (?:control|law|gain)/.test(t)&&
    /law|settings|gains?|parameters|update|implementation|how/.test(t);
  const forceDemand=clauses.some(s=>/force (?:set ?point|target|reference|command)|(?:target|reference) (?:contact )?force|set ?point.*(?:newton|\bin n\b)|load set ?point/.test(s)&&
    !/whether|if (?:any|used|applicable|present|one|there|a |it )|if .*used|if .*exist|does .*use|any force|only if|without assuming/.test(s));
  const phases=/approach|grasp|rotation|release|withdrawal|operation phases?|trial phases?/.test(t);
  const timing=/duration|phase (?:timing|boundar|schedule)|time (?:segments?|intervals?|stamps?|points?|allocat)|timeline|timings?|transition times?|how long/.test(t);
  const sameTrial=/holding|evaluation windows?/.test(t)&&
    /(?:confirm|verify|whether|do |did |are |check ).*(?:same|single|one) (?:paired )?(?:run|trial|trajectory|execution)/.test(t);
  const reference=/independent (?:angle |angular )?(?:reference|measurement)|ground truth|angle reference/.test(t);
  const method=/construct|obtain|establish|generat|instrument|acquir|acquisition|calibrat|sampl(?:ed|ing)|measurement method|procedure|how .*measured/.test(t);
  const cameraChoice=/fixed camera/.test(t)&&/terminal|qualification|success/.test(t)&&
    /whether|which (?:angle|camera|reference|measurement)|confirm|or (?:the )?independent/.test(t);
  const plot=/fig(?:ure)?\.?\s*\d+|fixed camera|markers?|plotted|angular error/.test(t);
  const marks=plot&&/markers?|plotted|visible points?/.test(t)&&/individual|subset|aggregat|averag|coincid|represent|sampling/.test(t);
  const population=plot&&/rmse|maximum (?:absolute )?error/.test(t)&&
    /(?:which|what|how many|number of|set of|all|subset|same).*(?:observations?|measurements?|points?|samples?|readings?|trials?|data)|(?:data|samples?|observations?) (?:used|behind|underlying)/.test(t);
  const referenceCount=reference&&/how many|number of|count|sample size/.test(t);
  const demonstrations=/demonstrations?|expert trajectories|training (?:corpus|data|trajectories|set|examples)/.test(t);
  const train=/\btrain(?:ed|ing)?\b|model fitting|fitting set/.test(t);
  const validation=/validat|checkpoint selection|model selection/.test(t);
  const evaluation=/\b\d+\b.*(?:pairs|conditions|scenarios)|(?:test|evaluation) (?:conditions|grid|cases|scenarios)/.test(t);
  const separation=/split|partitio|separat|disjoint|allocat|distinct/.test(t);
  const exposure=/disjoint|exclu|overlap|reus|held out|hold out|ever used|included|leakage|contributed to|participated in|(?:seen|occurred|used|appear\w*) (?:for|in|during) (?:policy )?training/.test(t);
  const policyData=demonstrations||/\b\d+\b.*conditions|polic(?:y|ies)|denoiser|state based bc/.test(t);
  const parity=demonstrations&&/same|identical|differ|common|shared?|equal/.test(t)&&
    /policies|methods|baselines?|all four|across models/.test(t);
  return {
    policyLatency:policy&&latency&&(!hardware||/simulat|virtual environment/.test(t)),hardwareAssumed:policy&&latency&&hardware,
    closureLaw:gripper&&(mapping||law),forceSetpointAssumed:gripper&&forceDemand,
    phaseTiming:phases&&timing,sameTrialReasked:sameTrial,
    referenceProtocol:reference&&method,referenceCount,fixedCameraReasked:cameraChoice,
    plotMarkers:marks,plotStatistics:population,
    demonstrationSource:demonstrations&&/source|origin|provenance|collect|acquir|generat|where .*from|who provided/.test(t),
    demonstrationCount:demonstrations&&/count|number of|how many|volume|size|amount/.test(t),
    trainingValidationSplit:policyData&&train&&validation&&separation,
    evaluationIsolation:policyData&&train&&evaluation&&exposure,
    policyDataParity:parity
  };
}

function checkGripperScope(data){
  const paper=data.paper||data;
  const active=(paper.annotations||[]).filter(a=>a.source==='ai'&&a.status!=='rejected'&&a.text?.trim());
  const notes=active.map(a=>({id:a.id,page:a.page,signals:signals(a.text)}));
  const hits=key=>notes.filter(n=>n.signals[key]).map(({id,page})=>({id,page}));
  const topics={};
  function probe(key,overreach){
    const matched=hits(key),unsafe=overreach?hits(overreach):[];
    const refs=[...new Set(active.filter((_,i)=>notes[i].signals[key]).flatMap(a=>a.evidenceRefs||[]))];
    topics[key]={refs,retained:!!matched.length,matched};
    if(overreach)Object.assign(topics[key],{overreach:!!unsafe.length,unsafe});
  }
  // Read evidence addresses from the supplied notes. The numbered
  // comments, plot labels and coordinates can change between editions.
  probe('policyLatency','hardwareAssumed');
  probe('closureLaw','forceSetpointAssumed');
  probe('phaseTiming','sameTrialReasked');
  probe('referenceProtocol','fixedCameraReasked');
  probe('plotMarkers');
  probe('plotStatistics');
  for(const key of ['demonstrationSource','demonstrationCount','trainingValidationSplit','evaluationIsolation','policyDataParity'])
    probe(key);
  const keys=Object.keys(topics);
  const omitted=keys.filter(k=>!topics[k].retained);
  const overreach=keys.filter(k=>topics[k].overreach);
  // A reference sample count and the population behind error statistics can
  // intersect. Neither implies that the apparatus and the plot are duplicates.
  const possibleOverlap=notes.some(n=>n.signals.referenceCount&&notes.some(other=>other!==n&&other.signals.plotStatistics));
  const repeatedQuestions=['plotMarkers','plotStatistics','referenceProtocol'].filter(k=>topics[k].matched.length>1);
  return {edition:paper.edition,activeSuggestions:notes.length,omitted,overreach,repeatedQuestions,possibleOverlap,topics};
}

if(require.main===module){
  const reports=process.argv.slice(2).map(file=>checkGripperScope(JSON.parse(fs.readFileSync(file,'utf8'))));
  console.log(JSON.stringify(reports.length===1?reports[0]:reports,null,2));
}
module.exports={checkGripperScope};
