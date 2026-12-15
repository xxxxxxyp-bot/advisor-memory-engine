'use strict';
const assert=require('node:assert/strict');
const {applyOverlapScope}=require('../src/overlap_scope');

function fixture(manuscript,comment,quote=manuscript.anchor,refs=Object.keys(manuscript)){
  const blocks=new Map(Object.entries(manuscript));
  const hit={anchor:'anchor',refs,quote,comment,severity:'TIER2_RADAR',category:'reproducibility'};
  const record={id:'q',status:'keep',anchor:'anchor',refs};
  return {blocks,manuscript,accepted:new Map([['q',hit]]),records:new Map([['q',record]]),coverage:{scopeEdits:[]}};
}
function run(s){
  applyOverlapScope(s);
  const once=structuredClone(s);
  applyOverlapScope(s);
  assert.deepEqual(s,once);
  return s.accepted.get('q')?.comment;
}
function unchanged(s){
  const before=structuredClone(s);
  run(s);
  assert.deepEqual(s,before);
}
const result='yielding 1.28 kPa RMSE across 4,700\nheld-out target times from one record';
const counts='Report the number of records and samples per record for the 1.28 kPa forecast RMSE';
function forecast(comment=counts+' and how they relate to the six held-out conditions.',proof=result){
  return fixture({anchor:'We tested the pressure fore-\ncast, '+proof+'.',
    other:'The reference model was evaluated on six held-out conditions.'},comment,proof);
}
const reconcile='Reconcile the 40 ms policy cycle in Algorithm 3 with the stated 25 Hz action endpoints.';
const header='Algorithm 3 Basket placement. Output: Executed actuator endpoints.';
const cycle='While active, at each 40 ms policy cycle: predict the next step.';
const endpoints='All methods used a recurrent cache and 25 Hz action\nendpoints.';
function timing(comment=reconcile,source={}){
  return fixture({algorithm:header,body:cycle,anchor:endpoints,...source},comment,undefined,['anchor','algorithm']);
}
const question="Map the 36 trials to the disturbance grid (trials per drift, jitter, direction and magnitude) and reconcile this with the 'six per disturbance condition' statement.";
const allocation='six trials per disturbance condition, with 7 trials per direction at ±2 deg and 11 at ±4 deg';
const plan='Both variants were compared in 36 paired trials across six disturbance conditions.';
const summary='The dataset includes all 36 trials per configuration.';
function trial(comment=question,quote=allocation,extra={}){
  return fixture({plan,anchor:'Each configuration underwent '+quote+'. Drift varied along with jitter.',summary,...extra},
    comment,quote,['anchor']);
}

describe('Evidence for counts, schedule units and trial allocation',()=>{
  it('resolves single-record target counts while retaining provenance and independent spacing',()=>{
    const extra='Describe the spacing of the target times.';
    const s=forecast(counts+' and how they relate to the six held-out conditions. '+extra);
    assert.equal(run(s),'Clarify how the record used for the 1.28 kPa forecast RMSE relates to the six held-out conditions. '+extra);
    assert.deepEqual(s.coverage.scopeEdits.map(x=>x.kind),['forecast-count']);
    assert.equal(s.records.get('q').reason,s.accepted.get('q').rationale);
    assert.equal(run(forecast(counts+'. '+extra)),extra);
    assert.equal(run(forecast(counts+'.')),undefined);
  });
  it('retains unresolved questions about traces, other records, units, metrics and missing evidence',()=>{
    for(const s of [
      forecast('State whether the displayed trace is the record used for the 1.28 kPa statistic.'),
      forecast(counts.replace('1.28','2.18')+'.'),forecast(counts.replace('kPa','KPa')+'.'),
      forecast(counts.replace('forecast','training')+'.'),
      forecast(counts+' and how they relate to the five held-out conditions.'),
      forecast(undefined,result.replace('one record','several records')),
      forecast(undefined,result.replace('target times','trajectories')),
      forecast(undefined,result.replace('target times','training samples')),
      forecast(undefined,result.replace('4,700','an unspecified number of'))
    ])unchanged(s);
    const multiple=forecast();
    multiple.manuscript.alternate='A separate forecast had '+result+'.';
    unchanged(multiple);
  });
  it('checks reciprocal periods with the actual algorithm body, leaving an auditable release of merged candidates',()=>{
    const s=timing();
    s.records.set('merge',{status:'merge',targetId:'q'});
    assert.equal(run(s),undefined);
    assert.equal(s.records.get('q').status,'drop');
    assert.equal(s.records.get('merge').status,'unverified');
    assert.equal(s.records.get('merge').previousTargetId,'q');
    assert.equal(s.records.get('merge').targetId,undefined);
    assert.ok(s.coverage.scopeEdits[0].refs.includes('body'));
    assert.equal(s.coverage.scopeEdits[0].kind,'equivalent-schedule');
    const latency='Report the measured sensor-to-action latency.';
    assert.equal(run(timing(reconcile+' '+latency)),latency);
    assert.equal(run(timing(reconcile.replace('40 ms','0.04 s'),{body:cycle.replace('40 ms','0.04 s')})),undefined);
  });
  it('retains discrepancies, actual timing questions, unrelated clocks and ambiguous readings',()=>{
    for(const s of [
      timing(reconcile.replace('Algorithm 3','Algorithm 31')),
      timing(reconcile.replace('40 ms','20 ms'),{body:cycle.replace('40 ms','20 ms')}),
      timing(reconcile.replace('25 Hz','45 Hz'),{anchor:endpoints.replace('25 Hz','45 Hz')}),
      timing(reconcile.replace('policy cycle','sensor interval')),
      timing(reconcile.replace('endpoints.','endpoints and report the measured latency.')),
      timing(reconcile,{body:'The cycle length is not stated.'}),
      timing(reconcile,{body:'Algorithm 4. '+cycle}),
      timing(reconcile,{algorithm:'Algorithm 3 Output: Sampled readings.'}),
      timing(reconcile,{anchor:'The previous controller used 25 Hz action endpoints.'}),
      timing(reconcile,{anchor:endpoints.replace('endpoints.', 'endpoints except the intermittent controller.')}),
      timing(reconcile,{another:'At each 40 ms policy cycle the other system advances.'})
    ])unchanged(s);
  });
  it('recognizes matching marginals without assuming a fully crossed experimental design',()=>{
    const s=trial();
    assert.equal(run(s),'Within each disturbance condition, report the trial allocation by direction and angular magnitude.');
    assert.equal(s.coverage.scopeEdits[0].kind,'trial-marginals');
    assert.deepEqual(s.accepted.get('q').refs,['anchor','plan','summary']);
    assert.deepEqual(s.records.get('q').refs,s.accepted.get('q').refs);
    assert.ok(s.accepted.get('q').rationale.includes('joint allocation'));
    const operating=s=>s.replaceAll('disturbance','operating');
    const bins=operating(allocation.replace(' and 11 at ±4 deg',', 8 at ±3 deg, and 3 at ±4 deg'));
    const extended=trial(operating(question),bins,{plan:operating(plan)});
    assert.equal(run(extended),'Within each operating condition, report the trial allocation by direction and angular magnitude.');
  });
  it('requires all independent totals, signed magnitudes, condition count and cited fields to match',()=>{
    for(const s of [
      trial(question.replace('36','38')),trial(question.replace('six','seven')),
      trial(question.replace('jitter','temperature')),trial(undefined,allocation.replace('11','12')),
      trial(undefined,allocation.replace('±','')),trial(undefined,allocation.replace('4 deg','2 deg')),
      trial(undefined,allocation.replace('4 deg','4 rad')),trial(undefined,allocation,{plan:plan.replace('six','four')}),
      trial(undefined,allocation,{plan:'We plan to compare both variants.'}),
      trial(undefined,allocation,{summary:summary.replace('36','37')}),
      trial(undefined,allocation,{extra:plan})
    ])unchanged(s);
  });
  it('abstains on missing pages, missing sources and protected or visual findings',()=>{
    for(const create of [forecast,timing,trial]){
      for(const patch of [{severity:'MUST_BLOCK'},{rule:{id:'private'}},{visualConflict:true},{quote:'unverified'}]){
        const s=create();
        Object.assign(s.accepted.get('q'),patch);
        unchanged(s);
      }
      const incomplete=create();
      incomplete.unreadPages=[4];
      unchanged(incomplete);
      const missing=create();
      missing.blocks.delete(create===timing?'body':create===trial?'summary':'other');
      unchanged(missing);
    }
  });
});
