'use strict';

const check = require('node:assert/strict');
const {controllerFacts,applyControllerScope} = require('../src/controller_scope');

const evidence = {
  pairing:'We tested the two device-specific closure laws.',
  comparison:'The Alpha gripper used compliant pads. It closed with a 7 N target finger-\ntip load and a 9 N withdrawal threshold. The Beta gripper used a 3.5 mm slider displacement reference and a 6 mm/s closure speed limit. Both had a 14 N per-contact protection threshold.',
  output:'The mean peak load was 2.73 N.',
  formula:'The symbol u denotes the current slider command. F ∗is the force reference. F n,t denotes the mean measured normal force. κF represents the force-feedback gain.',
  evaluation:'Hardware experiments tested closed-loop feedback. Simulations assessed ABC.'
};

function state(comment, extra={}) {
  const manuscript = {...evidence,...extra};
  const hit = {anchor:'pairing',quote:manuscript.pairing,refs:Object.keys(manuscript),
    comment,category:'reproducibility',severity:'TIER2_RADAR',rationale:'An unknown controller setting.'};
  const record = {id:73,status:'keep',reason:hit.rationale,refs:hit.refs};
  return {manuscript,blocks:new Map(Object.entries(manuscript)),records:new Map([[73,record]]),
    accepted:new Map([[73,hit]]),unreadPages:[],coverage:{},hit,record};
}

describe('Controller quantities and experimental scope',()=>{
  it('binds force, length, speed, output, and thresholds to exact local evidence',()=>{
    const facts = controllerFacts(evidence);
    check.ok(facts.every(f=>evidence[f.ref].includes(f.quote)));
    const measured = facts.filter(f=>f.unit);
    check.deepEqual(measured.map(f=>[f.value,f.unit,f.role]),[
      [7,'N','setpoint'],[9,'N','protection'],[3.5,'mm','command'],[6,'mm/s','rate-limit'],
      [14,'N','protection'],[2.73,'N','measured-output']
    ]);
    check.equal(measured[0].controller,'Alpha gripper');
    check.equal(measured[2].controller,'Beta gripper');
    check.equal(measured[2].dimension,'length');
    check.deepEqual(facts.filter(f=>f.symbol).map(f=>[f.symbol,f.role]),[
      ['u','command'],['F*','setpoint'],['F n,t','measured-output'],['κF','gain']
    ]);
    check.equal(facts.find(f=>f.controller==='ABC').platform,'simulation');
    check.ok(facts.some(f=>f.platform==='hardware'));
  });

  it('removes the cross-controller newton assumption and keeps a valid force-response question',()=>{
    const before = "Report the Beta gripper's closure-controller setpoint in N and its gain for comparison to Alpha at 7 N. Explain how the 3.5 mm slider reference relates to contact force.";
    const s=state(before);
    applyControllerScope(s);
    check.match(s.hit.comment,/3\.5 mm displacement reference/);
    check.match(s.hit.comment,/If a separate force loop/);
    check.match(s.hit.comment,/Explain how the 3.5 mm slider/);
    check.doesNotMatch(s.hit.comment,/in N|7 N|F\*/);
    const [edit]=s.coverage.scopeEdits;
    check.equal(edit.id,73);
    check.equal(edit.before,before);
    check.equal(edit.after,s.hit.comment);
    check.ok(edit.refs.every(k=>Object.hasOwn(s.manuscript,k)));
    check.equal(s.record.reason,s.hit.rationale);
    applyControllerScope(s);
    check.equal(s.coverage.scopeEdits.length,1);
  });

  it('keeps local update settings, explicit conditionals and a controller with an actual force target',()=>{
    for (const request of [
      'Specify κF and F* or give a tuning rule. Describe how clipping bounds vary with each update. If both platforms used that update, report any differences in tuning.',
      'Report the force setpoint of the Alpha gripper and how the Beta gripper tracked the 3.5 mm reference.',
      'If the Beta gripper also used force control, give its force setpoint.',
      'Which contact force was measured at the 3.5 mm displacement reference?',
      'Explain how the 14 N protection threshold differs from the target force.'
    ]) {
      const s=state(request);
      applyControllerScope(s);
      check.equal(s.hit.comment,request);
      check.deepEqual(s.coverage.scopeEdits,[]);
    }
    const counter=state('Report the Beta force setpoint in N.',{other:'The Beta gripper used a 6 N force setpoint.'});
    applyControllerScope(counter);
    check.deepEqual(counter.coverage.scopeEdits,[]);
  });

  it('does not promote measured force or protection settings to control targets',()=>{
    for(const value of [14,2.73]) {
      const s=state('Explain why the force setpoint was '+value+' N.');
      applyControllerScope(s);
      check.equal(s.coverage.scopeEdits[0].kind,'force-role');
      check.doesNotMatch(s.hit.comment,/setpoint was/);
    }
    const s=state('Explain why the force setpoint was 14 N.',{other:'The backup gripper used a 14 N force setpoint.'});
    applyControllerScope(s);
    check.deepEqual(s.coverage.scopeEdits,[]);
  });

  it('conditions a cross-platform transfer unless the text explicitly establishes it',()=>{
    const request='Report κF and F* used on hardware.';
    const uncertain=state(request);
    applyControllerScope(uncertain);
    check.equal(uncertain.coverage.scopeEdits[0].kind,'feedback-transfer');
    check.match(uncertain.hit.comment,/If the cited force update/);
    const shared=state(request,{reuse:'The hardware trials used the same closure controller with κF and F*.'});
    applyControllerScope(shared);
    check.deepEqual(shared.coverage.scopeEdits,[]);
  });

  it('abstains on an incomplete manuscript, unverified quote or a mere travel limit',()=>{
    for(const adjust of [
      s=>s.unreadPages.push(9),
      s=>{s.hit.quote='a paraphrase';},
      s=>{s.blocks.delete('comparison');},
      s=>{s.manuscript.comparison='The Beta gripper reached a 3.5 mm closure limit.';}
    ]) {
      const s=state('Report the force setpoint of the Beta gripper.');
      adjust(s);
      applyControllerScope(s);
      check.deepEqual(s.coverage.scopeEdits,[]);
    }
  });

  it('uses the two printed force vectors to close an index-only mapping request',()=>{
    const sim='The simulation vector is f_sim = [Fn,1, Ft,1, . . . , Fn,4, Ft,4]⊤∈R8';
    const hw='Hardware measures the normal-force channels f_hw = [Fn,1, Fn,2, Fn,3, Fn,4]⊤∈R4.';
    const request='Describe how the simulator radial/tangential force components map to the four hardware normal-force channels.';
    const s=state(request,{sim,hw});
    s.hit.refs=['hw'];
    applyControllerScope(s);
    check.equal(s.record.status,'drop');
    check.equal(s.accepted.size,0);
    check.equal(s.coverage.scopeEdits[0].after,'');
    check.ok(s.record.refs.includes('sim') && s.record.refs.includes('hw'));
    const alignment='Specify how the two sampling clocks were aligned.';
    const mixed=state(request+' '+alignment,{sim,hw});
    applyControllerScope(mixed);
    check.equal(mixed.hit.comment,alignment);
    check.equal(mixed.record.status,'keep');
    for (const changed of [
      {hw}, {sim}, {sim:sim.replace('R8','R7'),hw}, {sim,hw:hw.replace('Fn,2','Ft,2')},
      {sim:sim.replace('Ft,4','Fa,4'),hw}, {sim,hw,other:hw}
    ]) {
      const unclear=state(request,changed);
      applyControllerScope(unclear);
      check.deepEqual(unclear.coverage.scopeEdits,[]);
    }
  });

  it('keeps signal-processing and alignment questions even with a full one-to-one channel match',()=>{
    const vectors={sim:'fsim = [Fn,1, Ft,1, Fn,2, Ft,2]',hw:'fhw = [Fn,1, Fn,2]'};
    const pure=state('Explain how fsim maps to fhw.',vectors);
    applyControllerScope(pure);
    check.equal(pure.accepted.size,0);
    for(const question of [
      'Describe how the simulation force components map to hardware channels after filtering.',
      'Explain how fsim maps to fhw under a coordinate transformation.',
      'State how simulation and hardware force channels are aligned in time.',
      'Explain how the simulated force components map to three hardware channels.'
    ]){
      const s=state(question,vectors);
      applyControllerScope(s);
      check.equal(s.hit.comment,question);
      check.equal(s.record.status,'keep');
    }
  });

  it('trims only the matched factors for the cited paired experiment',()=>{
    const pairing='In 36 paired comparison trials we tested both grippers. Target angles, motion speed and dis-\nturbances were matched.';
    const request='Clarify whether the 36 paired trials shared disturbance, random seed, initial state and target angle, and how start positions were selected.';
    const s=state(request,{pairing});
    applyControllerScope(s);
    check.equal(s.hit.comment,'For the 36 paired trials, state whether each pair shared random seed and initial state. Explain how start positions were selected.');
    check.equal(s.record.status,'keep');
    for (const source of [
      pairing.replace('36','72'),pairing.replace('were matched','were not matched'),
      pairing.replace('were matched','were matched only at group level')
    ]){
      const unchanged=state(request,{pairing:source});
      applyControllerScope(unchanged);
      check.deepEqual(unchanged.coverage.scopeEdits,[]);
    }
    const detail=state('State whether the 36 paired trials shared disturbance waveforms and initial states.',{pairing});
    applyControllerScope(detail);
    check.deepEqual(detail.coverage.scopeEdits,[]);
  });
});
