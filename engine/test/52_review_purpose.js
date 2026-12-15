'use strict';
const assert=require('node:assert/strict');
const {reviewPurposes}=require('../src/review_purpose');
const {reconcileFindings}=require('../src/reconcile_review');
const anchor='p2#0',role='p2#1',other='p3#0';
const reference='The external camera reference is reserved for evalua-\ntion.';
const source='Feedback controls the shuttle in three conditions.';
const query='State whether the controller uses the external-camera measurement or an onboard estimate.';
const latency='Report the actuator latency.';
function fixture(comments,roleText=reference){
  const manuscript={[anchor]:source,[role]:roleText,[other]:'Position is measured in mm.'};
  const hits=comments.map(comment=>({comment,anchor,refs:[anchor],quote:source,category:'science',severity:'SHOULD_RAISE'}));
  const accepted=new Map(hits.map((h,i)=>[i,h]));
  const decisions=hits.map((h,id)=>({id,anchor,refs:h.refs,status:'keep'}));
  return {hits,accepted,manuscript,coverage:{decisions},records:new Map(decisions.map(d=>[d.id,d]))};
}
function run(s){
  reviewPurposes(s);
  assert.deepEqual(s.hits,[...s.accepted.values()]);
  const copy=structuredClone(s);
  reviewPurposes(s);
  assert.deepEqual(s,copy);
  return s.hits.map(h=>h.comment);
}
describe('Revision goal and evaluation signal checks',()=>{
  it('uses the exact printed role and reopens orphaned merges',()=>{
    const s=fixture([query]);
    s.coverage.decisions.push({id:5,status:'merge',targetId:0});
    assert.deepEqual(run(s),[]);
    assert.equal(s.records.get(0).status,'drop');
    assert.deepEqual(s.coverage.unverifiedCandidates,[5]);
    assert.deepEqual(s.coverage.scopeEdits[0].removed[0].evidence,{ref:role,quote:reference});
  });
  it('removes an answered clause only, preserving independent measurements',()=>{
    for(const c of [query+' '+latency,latency+' '+query,
      'Clarify whether the external camera is used as feedback and report the actuator latency.']){
      const s=fixture([c]);
      assert.deepEqual(run(s),[latency]);
      assert.deepEqual(s.hits[0].refs,[anchor,role]);
    }
    const s=fixture(['请明确固定相机是否参与在线控制。请报告标定精度。'],'固定相机仅用于评估。');
    assert.deepEqual(run(s),['请报告标定精度。']);
  });
  it('does not infer instrument identity, precision or the feedback path from a role declaration',()=>{
    const questions=['Explain how the external camera was calibrated.',
      'Identify the source of the controller measurement.',
      'Does the external camera or the encoder supply the controller timestamp?',
      'Does the external camera provide feedback and how is the estimate computed?',
      'Clarify whether the overhead camera is used for feedback.',
      'Specify whether the external camera is used for feedback. Report its update rate.'];
    assert.deepEqual(run(fixture(questions)),questions);
  });
  it('abstains on ambiguity, contradictions, scope mismatch or incomplete reading',()=>{
    for(const t of ['The external camera is used for evaluation.',
      'In the training task the external camera is reserved for evaluation.',
      'The external camera is not reserved for evaluation.',
      reference+' The external camera is also used for feedback.']){
      assert.deepEqual(run(fixture([query],t)),[query]);
    }
    for(const patch of [{visualConflict:true},{peerWarning:'scope unclear'},{rule:{id:'bound'}},{severity:'MUST_BLOCK'},{writingRuleId:'W01'}]){
      const s=fixture([query]);Object.assign(s.hits[0],patch);assert.deepEqual(run(s),[query]);
    }
    const s=fixture([query]);s.coverage.unreadPages=[4];assert.deepEqual(run(s),[query]);
    const distant=fixture([query],'No reference in this task.');distant.manuscript[other]=reference;
    assert.deepEqual(run(distant),[query]);
    distant.hits[0].refs.push(other);assert.deepEqual(run(distant),[]);
  });
  it('merges only the overlapping operation, retaining each independent goal and source',()=>{
    const n='Report the number of trials per condition.';
    const s=fixture([n,'Give the trial count for each condition. '+latency,'State the trial count per condition.']);
    s.hits[2].refs.push(other);
    assert.deepEqual(run(s),[n,latency]);
    assert.equal(s.records.get(2).targetId,0);
    assert.deepEqual(s.hits[0].refs,[anchor,other]);
    assert.equal(s.coverage.scopeEdits.length,2);
  });
  it('protects unit case, experimental scope and distinct revision operations before cross-batch merging',()=>{
    const s=fixture(['Specify the force in mN.','Report the force in MN.','Explain the correction.','Define the correction.',
      'Report the correction.','Report the correction.']);
    s.hits[5].experiment='ablation';
    reconcileFindings(s);
    assert.equal(s.accepted.size,6);assert.equal(run(s).length,6);
  });
});
