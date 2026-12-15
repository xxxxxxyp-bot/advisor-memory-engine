'use strict';
const assert=require('node:assert/strict');
const {restoreQuestions}=require('../src/interface_questions');
const {mentorDisputes}=require('../src/review_disputes');
const {textMap}=require('../src/review_inquiry');
const pages=['We estimate speed and choose a route.','A sensor estimates speed.','A planner selects a route.']
  .map((text,i)=>({pageNumber:i+1,textBlocks:[{text}]}));
const manuscript=textMap(pages);
const quote=manuscript['p1#0'];
const candidate={id:'0',question:'Does speed guide the planner or do both use raw signals?',
  impact:'The architecture is ambiguous.',fromRef:'p2#0',toRef:'p3#0'};
const proof={id:0,status:'open',refs:['p2#0','p3#0'],reason:'The dependency is not explicit.'};
function setup(questions=[candidate],proofs=[proof]){
  const calls=[],hits=[],coverage={decisions:[{id:7}],writingReview:{separated:true,writingGuard:true,
    decisions:[{anchor:'p1#0',quote,status:'unverified',ruleId:'W05',reader:{verdict:'bridge',kind:'interface'}}]}};
  const callLlm=Object.assign(async m=>{
    calls.push([m.stage,m.peer]);return JSON.stringify(m.peer?proofs:questions);
  },{model:'main',peerModel:'peer'});
  return {pages,manuscript,hits,coverage,callLlm,calls};
}
describe('Edition 13 opening questions and advisor arbitration',()=>{
  it('preserves a neutral question when the peer supports both endpoints',async()=>{
    const ctx=setup();
    await restoreQuestions(ctx);mentorDisputes(ctx);
    assert.deepEqual(ctx.calls,[['writing-open-questions',false],['writing-question-proof',true]]);
    assert.equal(ctx.hits.length,1);assert.equal(ctx.hits[0].comment,candidate.question);
    assert.deepEqual(ctx.hits[0].refs,['p1#0','p2#0','p3#0']);
    assert.equal(ctx.coverage.writingReview.decisions[0].decisionId,8);
    assert.deepEqual(ctx.coverage.disputes,[]);
  });
  it('keeps the objection and the question separate from ordinary findings',async()=>{
    const ctx=setup([candidate],[{...proof,status:'skip',reason:'The later methods answer this.'}]);
    await restoreQuestions(ctx);
    assert.equal(ctx.hits.length,0);mentorDisputes(ctx);
    assert.equal(ctx.hits[0].reviewTrack,'disputed');
    assert.match(ctx.hits[0].peerWarning,/methods answer/);
    assert.equal(ctx.coverage.decisions.length,1);
    assert.equal(ctx.coverage.writingReview.decisions[0].status,'unverified');
  });
  it('distinguishes missing peer support for a citation from substantive disagreement',async()=>{
    const ctx=setup([candidate],[{...proof,refs:['p2#0','p7#3']}]);
    await restoreQuestions(ctx);mentorDisputes(ctx);
    assert.equal(ctx.hits[0].reviewTrack,'unverified');
    assert.ok(!ctx.hits[0].refs.includes('p7#3'));
    assert.equal(ctx.coverage.writingReview.interfaceCheck.status,'partial');
  });
  it('never promotes unsupported questions, repeated IDs, or malformed answers',async()=>{
    for(const answers of [[{...candidate,toRef:'p9#4'}],[{...candidate,toRef:'p2#0'}],[candidate,candidate],
        [{...candidate,question:'Speed drives the planner.'}]]){
      const ctx=setup(answers);await restoreQuestions(ctx);mentorDisputes(ctx);
      assert.equal(ctx.hits.length,0);assert.equal(ctx.calls.length,1);
    }
    for(const proofs of [[],[proof,proof],[{...proof,status:'invalid'}]]){
      const ctx=setup([candidate],proofs);await restoreQuestions(ctx);mentorDisputes(ctx);
      assert.equal(ctx.hits.length,0);
    }
  });
  it('honors the opt-out and requires independent models and a protected first read',async()=>{
    for(const change of [ctx=>ctx.callLlm.purposeReview=false,ctx=>ctx.callLlm.peerModel='main',
      ctx=>ctx.coverage.writingReview.separated=false,ctx=>ctx.coverage.writingReview.decisions[0].quote='invented']){
      const ctx=setup();change(ctx);await restoreQuestions(ctx);assert.equal(ctx.calls.length,0);
    }
  });
  it('requires exact source binding for disputed structural moves and avoids duplicates',()=>{
    const ctx=setup();
    const move={purpose:'structure',status:'unverified',anchor:'p1#0',refs:['p1#0','p2#0'],
      provisional:{quote,action:'Move the sensor definition.',impact:'Readers need this definition.'},reason:'A signpost could suffice.'};
    ctx.coverage.decisions=[{...move,refs:['p1#0','p7#3']},{...move,provisional:{...move.provisional,quote:'unknown'}},move,move];
    mentorDisputes(ctx);assert.equal(ctx.hits.length,1);assert.equal(ctx.hits[0].reviewTrack,'disputed');
    assert.equal(ctx.hits[0].comment,move.provisional.action);
  });
});
