'use strict';
const assert=require('node:assert/strict');
const {applyExperimentalScope}=require('../src/experimental_scope');

function review(manuscript){
  const blocks=new Map(Object.entries(manuscript).map(([ref,text])=>[ref,{block:{text}}]));
  return {manuscript,blocks,records:new Map(),accepted:new Map(),coverage:{},unreadPages:[]};
}
function candidate(s,id,comment,refs,source,extra={}){
  const anchor=refs[0];
  const hit={anchor,quote:s.manuscript[anchor],refs,comment,category:'reproducibility',
    severity:'SHOULD_RAISE',rationale:'Original rationale',...extra};
  s.accepted.set(id,hit);
  s.records.set(id,{id,source,status:'keep',refs,anchor,criterionId:hit.rule?.id,reason:hit.rationale});
  return hit;
}
function assertStable(s){
  const once=structuredClone(s);
  applyExperimentalScope(s);
  assert.deepEqual(s,once);
  for(const audit of s.coverage.scopeEdits){
    const record=s.records.get(audit.id),hit=s.accepted.get(audit.id);
    assert.ok(audit.reason&&audit.before&&audit.kind);
    assert.ok(audit.refs.every(ref=>s.blocks.has(ref)));
    assert.deepEqual(record.refs,audit.refs);
    if(hit){
      assert.equal(hit.comment,audit.after);
      assert.equal(record.reason,hit.rationale);
      assert.equal(record.severity,hit.severity);
      assert.equal(record.category,hit.category);
      assert.deepEqual(hit.refs,audit.refs);
    }
  }
}

function policy(other=''){
  const s=review({
    log:'The SABLE policy cycle is 75 ms.',
    scope:'Hardware tests assessed trajectory following. Independent simulations evaluated SABLE.',
    other
  });
  candidate(s,'timing','Compare the measured duration of SABLE policy inference on hardware and simulation platforms with the scheduled 75 ms interval.',
    ['log'],undefined,{rule:{id:'physical-rate'}});
  return s;
}

describe('Experimental scope and source attribution',()=>{
  it('retains the wall-clock question for the named simulated policy and clears unsupported hardware grading',()=>{
    const s=policy();
    applyExperimentalScope(s);
    const h=s.accepted.get('timing');
    assert.match(h.comment,/measured duration.*SABLE in simulation/);
    assert.match(h.comment,/75 ms/);
    assert.doesNotMatch(h.comment+h.rationale,/hardware|physical trials/i);
    assert.equal(h.rule,undefined);
    assert.equal(s.records.get('timing').criterionId,undefined);
    assert.equal(h.severity,'TIER2_RADAR');
    assert.ok(h.refs.includes('scope'));
    assertStable(s);
  });

  it('abstains with deployment evidence, an unrelated simulated algorithm, or unreadable pages',()=>{
    const cases=[policy('SABLE was also deployed on the physical robot.'),policy('Hardware trials used the same policy.'),policy(),policy()];
    cases[2].manuscript.scope='Hardware tests assessed trajectory following. Simulations evaluated ORIOLE.';
    cases[3].unreadPages.push(7);
    for(const s of cases){
      const before=structuredClone(s.accepted);
      applyExperimentalScope(s);
      assert.deepEqual(s.accepted,before);
      assert.deepEqual(s.coverage.scopeEdits,[]);
    }
  });

  it('removes only the redundant trial-window clause and preserves total and phase timing',()=>{
    const s=review({
      procedure:'Grasp establishment preceded release and withdrawal. Final evaluation (8–9 s) used the release angle. Loaded holding was evaluated over 4–5 s.',
      table:'Maximum loaded angular retention in 32 paired trials.',
      design:'The 32 paired complete-operation trials shared an identical operation sequence.'
    });
    const keep='Give the trial duration with separate timings for grasp and release.';
    candidate(s,81,keep+' Confirm that final evaluation (8.0–9.0 s) and loaded holding (4.0–5.0 s) occur in the same trial.',['procedure','table']);
    applyExperimentalScope(s);
    assert.equal(s.accepted.get(81).comment,keep);
    assert.deepEqual(s.accepted.get(81).refs,['procedure','table','design']);
    assertStable(s);
  });

  it('does not conflate nearby windows with mismatched ranges, protocols, units or cohort sizes',()=>{
    for(const [timing,context] of [
      ['Final evaluation (8–9 s). Loaded holding over 4–5 s.',''],
      ['Within each trial, final evaluation (8–9 s). Loaded holding over 4–6 s.',''],
      ['Within each trial, final evaluation (8–9 ms). Loaded holding over 4–5 ms.',''],
      ['Grasp, release and withdrawal. Final evaluation (8–9 s). Loaded holding over 4–5 s.','The 25 paired complete-operation trials shared an operation sequence.'],
      ['During each trial, final evaluation (8–9 s). Loaded holding over 4–5 s.','Both windows came from separate runs.']
    ]){
      const s=review({timing,context,table:'Loaded angular retention in 32 paired trials.'});
      const original='Verify whether loaded holding (4–5 s) and final evaluation (8–9 s) occur in a common trial.';
      candidate(s,1,original,['timing','table']);
      applyExperimentalScope(s);
      assert.equal(s.accepted.get(1).comment,original);
    }
  });

  it('closes a purely redundant same-run question when the source states it directly',()=>{
    const s=review({source:'During each trial the loaded holding window was 4–5 s and final evaluation was 7–8 s.'});
    candidate(s,3,'Confirm whether the loaded holding window (4–5 s) and final evaluation (7–8 s) were in the same run.',['source']);
    applyExperimentalScope(s);
    assert.equal(s.accepted.size,0);
    assert.equal(s.records.get(3).status,'drop');
    assertStable(s);
  });
});

function calibration(){
  const s=review({
    reference:'A fixed camera produced an RMSE of half a degree against an independent angle reference.',
    role:'The fixed camera was used solely for offline evaluation.',
    caption:'Fixed-camera deviations relative to an independent reference.',
    other:'The selector trials followed the same procedure.'
  });
  candidate(s,'ref','Explain how an independent angular reference was built and sampled, how many measurements it contains, and whether the terminal error used the fixed camera or an independent angular reference.',['reference','caption']);
  const label='Panel Z';
  candidate(s,'plot','How do markers in this panel contribute to RMSE and absolute peak error?',['caption','reference'],'visual',
    {category:'quantitative',rationale:'The markers could be aggregates.',visualEvidence:[{page:3,label,detail:'Estimated from markers'}]});
  const read={axesVerified:true,summaryVerified:true,separationVerified:true};
  s.coverage.vision={plots:[{decisionId:'plot',label,page:3,dual:true,reads:[read,{...read}],calibration:{summary:{separated:true}}}]};
  return s;
}

describe('Calibration versus sampling',()=>{
  it('preserves independent ground-truth construction and consolidates sampling under the calibrated plot',()=>{
    const s=calibration();
    const plot=structuredClone(s.accepted.get('plot'));
    applyExperimentalScope(s);
    const owner=s.accepted.get('plot'),reference=s.accepted.get('ref');
    assert.equal(reference.comment,'Explain how an independent angular reference was built.');
    assert.ok(reference.refs.includes('role'));
    assert.ok(owner.comment.startsWith(plot.comment));
    assert.match(owner.comment,/sampled.*how many/);
    assert.equal(owner.rationale,plot.rationale);
    assert.deepEqual(owner.visualEvidence,plot.visualEvidence);
    assert.equal(s.coverage.scopeEdits.length,2);
    assertStable(s);
  });

  it('keeps the sampling request local without a verified same-plot observation or common source',()=>{
    for(const cause of ['unsupported','mismatch','disjoint']){
      const s=calibration();
      if(cause==='unsupported')s.coverage.vision.plots[0].reads[1].axesVerified=false;
      if(cause==='mismatch')s.coverage.vision.plots[0].label='Panel R';
      if(cause==='disjoint')s.accepted.get('plot').refs=['caption'];
      const original=s.accepted.get('plot').comment;
      applyExperimentalScope(s);
      assert.equal(s.accepted.get('plot').comment,original);
      assert.match(s.accepted.get('ref').comment,/sampled, how many/);
      assert.doesNotMatch(s.accepted.get('ref').comment,/terminal error/);
    }
  });

  it('does not infer exclusive evaluation when there is no explicit role or the paper contradicts it',()=>{
    for(const conflict of [false,true]){
      const s=calibration();
      if(conflict)s.manuscript.other='The terminal error was measured against the independent reference.';
      else delete s.manuscript.role;
      applyExperimentalScope(s);
      assert.match(s.accepted.get('ref').comment,/whether the terminal error/);
    }
  });
});
