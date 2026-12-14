'use strict';
const {explicitAnswer}=require('./review_requests');

// A peer can narrow a request with a checked counterexample. It cannot
// unilaterally remove the finding or rewrite protected local measurements.
async function challenge({askPeer,records,accepted,coverage,manuscript,sourceQuote,failure}) {
  const opinions=[...accepted].map(([id,h])=>({id,refs:h.refs,anchor:h.anchor,request:h.comment,
    protected:['local','visual'].includes(records.get(id).source)}));
  if(!opinions.some(o=>!o.protected))return;
  const audit=coverage.peerChallenge={checked:opinions.length,changes:[]};
  let rows;
  try{
    rows=await askPeer([
      'As a second reviewer check these retained requests against the full paper. Only flag a demonstrable overreach, a substantially duplicate request across batches, or an already answered clause. Return [] if none. Respect the stated controller, platform, units, task and experimental scope. Avoid assuming a simulation method runs on hardware or that controllers with different references share a force setpoint.',
      'Before deciding, map each request to the experiment where the named method actually ran. Look for a limiting statement in results or conclusions. Distinguish commanded inputs, measured outputs, gains, protective cutoffs and evaluation thresholds. Check each controller independently. Treat controllerFacts as search leads and verify in the original. A different unit or mode of actuation needs an explicit conversion or controller definition. Keep a legitimate timing question scoped to the tested platform.',
      'Trace time windows to their full task sequence and cohort. Avoid demanding reconfirmation of shared protocol. Separate the measurement instrument used for evaluation from a reference used to validate that instrument. Keep the construction of a reference distinct from the population behind the plotted statistics. Suppress only the overlapping clause.',
      'For each flag return {id,type,unsafe,ref,quote,reason,revision,impact,targetId}. Never flag protected entries but they can be duplicate targets. Use a unique integer id. unsafe must be the exact clause from this request. Supply a short exact contiguous quote in a real manuscript block supporting the challenge. type is narrow for a scope error or answered clause with a surviving specific question. Give the narrower standalone revision and its concrete impact in the original language, removing all unsupported premises. Do not introduce a new topic, demand a new experiment, or ask to confirm reported facts.',
      'Use type overlap with targetId for requests for the same parameters or facts, and give just the non-overlapping qualifier as revision if there is one. Prefer a protected target. Use type check for an entirely answered or doubtful request. Never suppress a separate scientific question just because it shares a source. Do not dispute verified local arithmetic.'
    ].join('\n'),{opinions,controllerFacts:coverage.controllerFacts},'peer-challenge');
  }catch(e){audit.error=failure(e);return;}
  for(const row of rows){
    const h=accepted.get(row?.id),record=records.get(row?.id);
    if(!h||['local','visual'].includes(record.source)||rows.filter(r=>r?.id===row.id).length!==1)continue;
    if(!['narrow','check','overlap'].includes(row.type)||!Object.hasOwn(manuscript,row.ref)||
       !sourceQuote(manuscript[row.ref],row.quote)||typeof row.unsafe!=='string'||!row.unsafe.trim()||
       !h.comment.includes(row.unsafe)||typeof row.reason!=='string'||!row.reason.trim())continue;
    const refs=[...new Set([...h.refs,row.ref])];
    const before={comment:h.comment,rationale:h.rationale};
    const decision={...row,before,applied:false};
    record.challenge=decision;
    audit.changes.push(row.id);
    const revision=typeof row.revision==='string'?row.revision.trim():'';
    const tokens=s=>new Set(s.toLowerCase().match(/[\p{L}\d]{4,}/gu)||[]);
    const overlap=(s,t)=>[...tokens(s)].filter(w=>tokens(t).has(w)).length;
    const anchored=revision && overlap(h.comment,revision)>=2 && !explicitAnswer(revision,manuscript,refs);
    if(row.type==='narrow' && anchored && typeof row.impact==='string' && row.impact.trim() &&
       h.severity!=='MUST_BLOCK' && !h.rule){
      Object.assign(h,{comment:revision,rationale:row.impact,refs});
      Object.assign(record,{reason:row.impact,refs});
      decision.applied=true;
      continue;
    }
    // Fold a verified parameter qualifier into the local check only when
    // both requests explicitly name the same variables and the source
    // passage is shared. Keep distinct experiments visible as a qualifier.
    const target=accepted.get(row.targetId);
    if(row.type==='overlap' && target && records.get(row.targetId)?.source==='local' &&
        h.refs.includes(target.anchor) && h.severity!=='MUST_BLOCK' && !h.rule &&
        [h.comment,target.comment].every(t=>/κ\s*F/i.test(t)&&/F\s*\*/.test(t)) &&
        (!revision||anchored)){
      if(revision)target.comment+=' '+revision;
      target.refs=[...new Set([...target.refs,...refs])];
      records.get(row.targetId).refs=target.refs;
      for(const d of records.values())if(d.status==='merge'&&d.targetId===row.id)d.targetId=row.targetId;
      Object.assign(record,{status:'merge',targetId:row.targetId,reason:row.reason});
      accepted.delete(row.id);
      decision.applied=true;
      continue;
    }
    h.peerWarning=row.reason;
  }
}
module.exports={challenge};
