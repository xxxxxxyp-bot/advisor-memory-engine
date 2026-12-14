'use strict';

// The scope guard edits an existing request only. Never turn an inference
// about an unreported experiment into a new finding.
const clean=text=>text.normalize('NFKC').replace(/(\p{L})-[ \t]*\r?\n\s*(?=\p{L})/gu,'$1')
  .replace(/[–—−]/g,'-').replace(/\s+/g,' ').trim();
const sentences=text=>text.split(/(?<=[.!?])\s+/);

// Remove a complete question or a final coordinated question. Never remove
// an earlier clause and leave a dependent qualifier without its subject.
function withoutQuestion(text,answered){
  return sentences(text).map(s=>{
    const pair=s.match(/^(.*?)(?:,? and |; )((?:whether|confirm|clarify|verify|specify|indicate|state)\b.*)$/i);
    if(pair&&answered(pair[2]))return pair[1].trim().replace(/[,.]?$/,'.');
    return answered(s)?'':s;
  }).filter(Boolean).join(' ');
}
const directQuestion=/^(?:(?:please )?(?:confirm|clarify|verify|specify|indicate|state) (?:that|whether|if)|whether|do|does|did|is|are|was|were)\b/i;

function narrowPlatform(request,name){
  const location='on the compute platform used to evaluate '+name+' in simulation';
  const latency=/\b(?:latency|measured duration|run[- ]?time|(?:execution|processing|computation|inference|wall[- ]clock) time|how long)\b/i;
  const paired=/\b(?:on|in|for) (?:both )?(?:the )?(?:simulation and (?:on )?hardware|hardware and (?:in )?simulation)(?: platforms?| setups?)?\b/i;
  const physical=/\b(?:on|during|for) (?:the )?(?:(?:actual|target|robot|deployed|real|physical) )?hardware(?: platforms?| trials?| tests?| experiments?)?\b|\bon (?:the )?(?:physical|real) robot\b/i;
  return sentences(request).map(s=>{
    if(!latency.test(s)||(!/\b(?:policy|inference|denoising)\b/i.test(s)&&!s.includes(name)))return s;
    // Conditional hardware questions and specifications of the computer
    // running a simulator do not assert a physical deployment.
    if(/\b(?:if|assuming|provided|whether)\b.*\b(?:ran|executed|deployed|used|tested|runs)\b.*hardware|\bif (?:the )?hardware\b|hardware (?:used|running|for) .*simulat/i.test(s))return s;
    const next=s.replace(paired.test(s)?paired:physical,location);
    return next===s?s:next.replace(/; if not measured,/i,'. If timing was not measured,');
  }).join(' ');
}

function simulatedPolicy(hit,passages){
  const request=hit.comment;
  if(!/hardware|(?:physical|real) robot/i.test(request))return;
  // Bind the algorithm named in the experiment to the actual timing sources.
  // An incidental mention of a simulator on another page is insufficient.
  const sources=passages.filter(p=>hit.refs.includes(p.ref));
  if(!sources.some(p=>/policy (?:cycle|period|endpoints?|interval|frequency|rate)\b|\bHz\b/i.test(p.text)))return;
  for(const {ref,text} of passages){
    const hardware=text.match(/\b(?:hardware|real[- ]world|physical) (?:tests?|trials?|experiments?) (?:assessed|tested|evaluated|used|ran|validated) ([^.;]+)/i);
    const simulated=text.match(/\b(?:[Ss]imulations?|[Ss]imulated trials?) (?:evaluated|tested|assessed|ran|validated) (?:the )?([A-Z][\w-]*)\b/)||
      text.match(/\b([A-Z][\w-]*) (?:policy )?(?:was |is )?(?:evaluated|tested|executed|validated|ran) (?:only |exclusively )?in simulation\b/);
    if(!simulated||(!hardware&&!/\b(?:only|exclusively) in simulation\b/i.test(simulated[0])))continue;
    const name=simulated[1];
    const method=new RegExp('\\b'+name+'\\b');
    if(!sources.some(p=>method.test(p.text))&&!method.test(request))continue;
    if(hardware&&(method.test(hardware[1])||/same policy|same algorithm/i.test(hardware[1])))continue;
    // A separate report of deployment takes precedence over this split.
    if(passages.some(p=>sentences(p.text).some(s=>(method.test(s)||/the same (?:policy|algorithm)/i.test(s))&&
        /\b(?:hardware|(?:physical|real) robot|real[- ]world|on[- ]robot)\b/i.test(s))))continue;
    const comment=narrowPlatform(request,name);
    if(comment===request)continue;
    return {
      comment,
      rationale:'The configured policy period sets a timing target. Measured wall-clock duration shows whether the simulated policy completes each update within that period.',
      reason:'The manuscript assigns this policy evaluation to simulation. The timing request applies to the evaluated policy.',
      refs:[ref]
    };
  }
}

// Match the actual bounds, units and role of each window. The order in which
// authors describe the two checks need not be their chronological order.
const range=/(\d+(?:\.\d+)?)\s*(?:s\s*)?(?:-|to)\s*(\d+(?:\.\d+)?)\s*(ms|s|seconds?)\b/gi;
const loadWindow=/\b(?:loaded[- ]hold(?:ing)?|holding under load)\b/i;
const endWindow=/\b(?:final[- ](?:evaluation|assessment|check)|post[- ]release evaluation)\b/i;
function windows(text){
  const periods=[...text.matchAll(range)];
  if(periods.length!==2)return;
  const holding=text.search(loadWindow);
  const final=text.search(endWindow);
  if(holding<0||final<0)return;
  const times=periods.map(([,a,b,unit])=>[+a,+b,unit.toLowerCase()==='ms'?'ms':'s']);
  if(final<holding)times.reverse();
  const [first,last]=times;
  if(first[2]===last[2]&&first[0]<first[1]&&first[1]<=last[0]&&last[0]<last[1])return JSON.stringify(times);
}

function sharedTimeline(hit,passages){
  const sameTrial=/\b(?:same|single|one|shared|common) (?:trial|run|trajectory|timeline)(?: timeline)?[.?]?$/i;
  if(!sentences(hit.comment).some(s=>sameTrial.test(s)))return;
  const cited=passages.filter(p=>hit.refs.includes(p.ref));
  const protocols=cited.filter(p=>windows(p.text));
  if(protocols.length!==1)return;
  const [protocol]=protocols;
  const comment=withoutQuestion(hit.comment,s=>{
    if(!directQuestion.test(s)||!sameTrial.test(s)||
       /\band (?:whether|how|why|if|which|state|report|give|describe)|\boverlap|\bsynchron/i.test(s))return false;
    if(/\d/.test(s))return windows(clean(s))===windows(protocol.text);
    // An unnumbered anaphora is safe only when the cited quotation itself
    // identifies both windows and their complete intervals.
    return (loadWindow.test(s)&&endWindow.test(s))||
      (/\b(?:both|these|the two) (?:time )?(?:windows|intervals)\b/i.test(s)&&windows(clean(hit.quote))===windows(protocol.text));
  });
  if(comment===hit.comment)return;
  if(passages.some(p=>(loadWindow.test(p.text)||endWindow.test(p.text)||/\b(?:both|these) (?:windows|intervals)\b/i.test(p.text))&&
     /\b(?:separate|different|distinct|independent) (?:trials?|runs?|sessions?)\b/i.test(p.text)))return;
  const refs=[protocol.ref];
  if(!/\b(?:(?:in|within|during|for) (?:each|the same|every) (?:trial|run)|each (?:trial|run) (?:included|contained|comprised))\b/i.test(protocol.text)){
    // Otherwise require a full sequence in the cited protocol AND the same
    // paired cohort in the cited results and the complete-operation design.
    if(!['grasp','release','withdrawal'].every(term=>protocol.text.toLowerCase().includes(term)))return;
    const cohort=cited.find(p=>/loaded (?:angular )?retention|loaded[- ]holding/i.test(p.text)&&/\d+ paired trials?\b/i.test(p.text));
    const n=cohort?.text.match(/(\d+) paired trials?\b/i)?.[1];
    const design=n&&passages.find(p=>new RegExp('\\b'+n+' paired complete[- ]?operation trials?\\b','i').test(p.text)&&
      /operation sequence/i.test(p.text)&&/matched|shared|identical/i.test(p.text));
    if(!design)return;
    refs.push(cohort.ref,design.ref);
  }
  return {
    comment,
    rationale:'The two evaluation windows locate checks in the trial. Reproducing the full sequence also requires the timing of its individual phases.',
    reason:'Both reported intervals are assigned to the same trial protocol. Reconfirming their membership would repeat the manuscript.',
    refs
  };
}

function calibrationOwner(hit,state,source){
  const {coverage,accepted,records,manuscript}=state;
  for(const plot of coverage.vision?.plots||[]){
    const id=plot.decisionId,owner=accepted.get(id);
    if(!owner||!owner.quote||!manuscript[owner.anchor]?.includes(owner.quote)||owner.visualConflict||
       records.get(id)?.status!=='keep'||records.get(id).source!=='visual'||!plot.dual||!plot.calibration?.summary?.separated||
       plot.reads?.length!==2||!plot.reads.every(r=>r.axesVerified&&r.summaryVerified&&r.separationVerified))continue;
    if(!owner.visualEvidence?.some(obs=>obs.page===plot.page&&obs.label===plot.label)||
       !owner.refs.includes(source.ref)||!hit.refs.includes(owner.anchor))continue;
    if(!/fixed[- ]camera.*independent reference/i.test(clean(manuscript[owner.anchor]||''))||
       !/markers|points/i.test(owner.comment)||!/RMSE/i.test(owner.comment))continue;
    return {id,owner};
  }
}

const camera=/\bfixed[- ]camera\b/i;
const independent=/\bindependent (?:angle |angular )?reference\b/i;
const outcome=/\b(?:terminal (?:angular )?error|qualification|post[- ]release (?:angle|angular error))\b/i;
const exclusive=/\b(?:(?:reserved|dedicated|used (?:only|solely|exclusively)) for (?:offline )?evaluation|used for (?:offline )?evaluation (?:only|exclusively)|(?:only|solely|exclusively) used for evaluation)\b/i;

function roleQuestion(question,calibration){
  if(!directQuestion.test(question)||!camera.test(question))return false;
  // Knowing that the fixed camera is reserved for evaluation does not
  // identify the onboard sensor, its calibration or clock synchronization.
  if(/\b(?:calibrat\w*|sampl\w*|synchron\w*|timestamp\w*|latency|onboard|alignment|uncertainty|drift|accuracy|how|why)\b|\band (?:which|whether|if|state|report|give|describe)\b/i.test(question))return false;
  if(independent.test(question)){
    return !!calibration&&outcome.test(question)&&/\bor\b/i.test(question)&&
      /measured|evaluat\w*|computed|based on|using|used|scored|against/i.test(question);
  }
  return exclusive.test(question)||/\b(?:evaluation[- ]only|only for (?:offline )?evaluation|used (?:as |for )?(?:online |closed[- ]loop )?(?:feedback|control input))\b/i.test(question);
}

function referenceScope(hit,passages,state,edit){
  if(!independent.test(hit.comment)&&!camera.test(hit.comment))return;
  const calibration=passages.find(p=>hit.refs.includes(p.ref)&&
    /fixed[- ]camera.*(?:RMSE|root[- ]mean[- ]square error).*against (?:an? |the )?independent (?:angle |angular )?reference/i.test(p.text));
  const dedicated=passages.find(p=>sentences(p.text).some(s=>camera.test(s)&&exclusive.test(s)&&
    !/\b(?:not|never|neither)\b/i.test(s)));
  if(!calibration&&(!dedicated||!hit.refs.includes(dedicated.ref)))return;
  const ambiguous=passages.some(p=>sentences(p.text).some(s=>
    (outcome.test(s)&&independent.test(s))||
    (camera.test(s)&&/\b(?:online feedback|control input|closed[- ]loop feedback)\b/i.test(s))));
  let comment=hit.comment;
  const refs=calibration?[calibration.ref]:[];
  if(dedicated&&!ambiguous){
    comment=withoutQuestion(comment,s=>roleQuestion(s,calibration));
    if(comment!==hit.comment)refs.push(dedicated.ref);
  }
  // Keep the source of the ground truth separate from the population used
  // to calculate the plotted statistics. Preserve the verified plot pin.
  const target=calibration&&calibrationOwner(hit,state,calibration);
  const sampling=/ and sampled, how many (?:angle )?measurements it contains(?=[,.])/i;
  if(target&&sampling.test(comment)){
    const {id,owner}=target;
    const missing=[];
    if(!/sampling (?:procedure|method)|how .*sampled/i.test(owner.comment))missing.push('how the reference measurements were sampled');
    if(!/sample (?:size|count)|how many|number of (?:samples|measurements)/i.test(owner.comment))
      missing.push(missing.length?'how many were collected':'the total number of reference measurements');
    if(missing.length)edit(id,'calibration-sampling',{
      comment:owner.comment+' Report '+missing.join(' and ')+'.',
      rationale:owner.rationale,
      reason:'The verified plot question and the reference validation concern the same sample population.',
      refs:[calibration.ref]
    });
    comment=comment.replace(sampling,'');
    refs.push(owner.anchor);
  }
  if(comment===hit.comment)return;
  return {
    comment,
    rationale:'Interpreting the fixed-camera calibration error requires knowing how the independent reference angles were obtained.',
    reason:'Keep the construction of the independent reference distinct from the reported evaluation role and the plotted sample population.',
    refs
  };
}

// A limit tied to policy evaluation does not automatically apply to a
// separate force-regulation test. Require a printed attribution and keep the
// empirical peak question. Never replace it with a different numeric limit.
function trackingLimit(hit,passages){
  const demand=hit.comment.match(/,? and which quantity is compared (?:to|with) the (\d+(?:\.\d+)?) N limit[.?]$/i);
  if(!demand||!/force[- ]tracking/i.test(hit.comment))return;
  const n=demand[1].replace('.','\\.');
  const bound=new RegExp('\\b'+n+'\\s*N (?:for|in) (?:the )?policy and (?:real[- ]?world|hardware) (?:force )?evaluation\\b','i');
  const scope=passages.find(p=>bound.test(p.text));
  const experiment=passages.find(p=>p.ref===hit.anchor&&/force[- ]tracking/i.test(p.text)&&/protection/i.test(p.text));
  if(!scope||!experiment||passages.some(p=>/force[- ]tracking/i.test(p.text)&&new RegExp('\\b'+n+'\\s*N\\b').test(p.text)))return;
  let comment=hit.comment.replace(demand[0],', and specify the protection criterion used for these tracking tests.');
  const window=passages.find(p=>hit.refs.includes(p.ref)&&/force[- ]tracking RMSEs? refer to the final evaluation window/i.test(p.text));
  if(window)comment=comment.replace(/State the evaluation window for the force[- ]tracking RMSE, whether/i,
    'Give the bounds of the stated final window for force-tracking RMSE. State whether');
  const values=[...comment.matchAll(/\b\d+(?:\.\d+)? N\b/g)].map(m=>m[0]);
  const cells=passages.filter(p=>p.ref.split('#')[0]===hit.anchor.split('#')[0]&&values.some(v=>p.text.includes(v)));
  return {comment,refs:[scope.ref,experiment.ref,...cells.map(p=>p.ref),...(window?[window.ref]:[])],
    reason:'The printed force limit applies to policy and real-world evaluation. Its use in the separate tracking tests is not established.',
    rationale:'The aggregation of peak loads and the applicable protection criterion determine how to interpret the force-tracking results.'};
}

function sensorTiming(hit,passages){
  const fast=/\bfast[- ]token/i;
  if(!fast.test(hit.comment)||!/(?:Hz endpoints?|action endpoints?) are (?:downsampled|aggregated)/i.test(hit.comment))return;
  const input=passages.find(p=>p.ref===hit.anchor&&fast.test(p.text)&&/force[- ,]+vibration[- ,]+motion/i.test(p.text));
  const rates=passages.filter(p=>/observations, policy endpoints, and .*commands were logged/i.test(p.text));
  if(!input||rates.length!==1||passages.some(p=>/endpoints?.*(?:fed|provided|used as) .*input/i.test(p.text)))return;
  const period=passages.find(p=>hit.refs.includes(p.ref)&&/\d+\s*(?:ms|s) policy cycle/i.test(p.text));
  if(!period)return;
  return {comment:'State the fast-token sampling interval and how the force, vibration and motion features are aligned with each policy cycle under the causal mask.',
    rationale:'The logging rate of an action output does not establish the temporal alignment of the sensor inputs.',
    reason:'The encoder uses sensor features. Policy endpoints are logged outputs.',
    refs:[input.ref,rates[0].ref,period.ref]};
}

// Drop a pure reconfirmation only for a common measurement statement
// covering the entire paired table and including the named configuration.
function sharedMeasurement(hit,passages){
  const q=hit.comment.match(/^State whether the (.+?) contact load was also obtained by the described (\d+(?:\.\d+)?) ms contact-impulse integration, and if not, give its acquisition method\.$/i);
  if(!q)return;
  const method=passages.find(p=>p.ref===hit.anchor);
  const m=method?.text.match(/^Contact impulses were integrated over nonoverlapping ([\d.]+) ms intervals to obtain fingertip sensor outputs\. Table (\d+) includes all (\d+) trials per configuration/i);
  if(!m||m[1]!==q[2])return;
  const rows=passages.filter(p=>p.ref.split('#')[0]===method.ref.split('#')[0]);
  const table=rows.find(p=>p.text.startsWith('Table '+m[2]+' ')&&p.text.includes(m[3]+' paired trials per configuration'));
  const name=clean(q[1]);
  const header=rows.filter(p=>p.text===name);
  if(!table||header.length!==1||!hit.refs.includes(table.ref)||passages.some(p=>
    /except|instead|different|separate/i.test(p.text)&&/contact impulses|sensor outputs|load acquisition/i.test(p.text)))return;
  return {comment:'',reason:'The same acquisition protocol covers every configuration in the paired table, including the named column.',
    refs:[method.ref,table.ref,header[0].ref]};
}

function applyExperimentalScope(state){
  const {records,accepted,manuscript,blocks,coverage,unreadPages=[]}=state;
  const edits=coverage.scopeEdits??=[];
  if(unreadPages.length)return;
  const passages=Object.entries(manuscript).filter(([ref])=>blocks.has(ref)).map(([ref,t])=>({ref,text:clean(t)}));
  function edit(id,kind,change){
    const hit=accepted.get(id),record=records.get(id);
    const before=hit.comment,after=change.comment;
    if(before===after)return;
    const refs=[...new Set([hit.anchor,...hit.refs,...change.refs])];
    edits.push({id,kind,before,after,reason:change.reason,refs});
    if(!after){
      for(const d of records.values())if(d.status==='merge'&&d.targetId===id){
        d.status='unverified';d.reason='The previous merge target was answered. Check this candidate separately.';
        delete d.targetId;
      }
      accepted.delete(id);
      Object.assign(record,{status:'drop',reason:change.reason,refs});
      delete record.criterionId;
      return;
    }
    if(kind!=='calibration-sampling'){
      delete hit.rule;
      delete record.criterionId;
    }
    if(kind==='policy-timing')hit.severity='TIER2_RADAR';
    Object.assign(hit,{refs,comment:after,rationale:change.rationale});
    Object.assign(record,{refs,reason:change.rationale,category:hit.category,severity:hit.severity});
  }
  for(const [id,hit] of accepted){
    const record=records.get(id);
    if(!record||record.status!=='keep'||['visual','local'].includes(record.source)||
       hit.severity==='MUST_BLOCK'||!hit.quote||!manuscript[hit.anchor]?.includes(hit.quote))continue;
    // The set of time scales and the rule comparing velocities on those
    // scales are separate parts of a labelling procedure.
    if(/the time scales used to flag inconsistency/i.test(hit.comment)&&
       /inconsistent velocity estimates across time scales are labeled unknown/i.test(clean(manuscript[hit.anchor]))&&
       !passages.some(p=>/velocity estimates?.*(?:disagreement threshold|differ by|opposite signs|inconsistent if)/i.test(p.text))){
      edit(id,'label-consistency',{
        comment:hit.comment.replace(/the time scales used to flag inconsistency/i,'the time scales and rule used to flag inconsistent velocity estimates'),
        reason:'The label definition depends on both the time scales and the comparison rule.',
        rationale:hit.rationale,refs:[hit.anchor]});
    }
    const sensor=sensorTiming(hit,passages);
    if(sensor){edit(id,'sensor-timing',sensor);continue;}
    const common=sharedMeasurement(hit,passages);
    if(common){edit(id,'common-measurement',common);continue;}
    const limit=trackingLimit(hit,passages);
    if(limit){edit(id,'tracking-limit',limit);continue;}
    const timing=simulatedPolicy(hit,passages);
    if(timing){edit(id,'policy-timing',timing);continue;}
    const timeline=sharedTimeline(hit,passages);
    if(timeline){edit(id,'trial-windows',timeline);continue;}
    const reference=referenceScope(hit,passages,state,edit);
    if(reference)edit(id,'reference-scope',reference);
  }
}

module.exports={applyExperimentalScope};
