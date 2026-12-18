'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const child=require('node:child_process');
const {fixture,suite}=require('./75_mentor_focus');
const {focusCandidates}=require('../src/mentor_focus');
suite('required',test);

test('native worker receives only integer features and flags; both paths agree',t=>{
  const {paper,plan}=fixture();
  const mock=t.mock.method(child,'spawnSync');
  for(const route of 'ABCDE'){
    const native=focusCandidates(paper,plan,{rust:'required',route});
    const js=focusCandidates(paper,plan,{rust:false,route});
    assert.deepEqual({...native,backend:js.backend},js);
  }
  assert.equal(mock.mock.callCount(),4);
  for(const c of mock.mock.calls){
    const [,args,options]=c.arguments;
    assert.deepEqual(options.env,{});assert.deepEqual(args,[]);
    assert.doesNotMatch(options.input,/private|calibration|paper|a15|font|p1#0|visual|legibility|[\u4e00-\u9fff]/i);
  }
});
test('unsupported, missing or duplicate output cannot lose protected rows',t=>{
  const {paper,plan}=fixture(2);
  paper.annotations[1].severity='MUST_BLOCK';
  const mock=t.mock.method(child,'spawnSync');
  const one={index:0,base:26,overlap:0,first:true,score:36,adaptive:true};
  for(const broken of [{status:1},{status:0,stdout:'{'},{status:0,stdout:'{"v":1,"picks":[]}'},
    {status:0,stdout:JSON.stringify({v:1,picks:[one,one]})}]){
    mock.mock.mockImplementation(()=>broken);
    assert.throws(()=>focusCandidates(paper,plan,{route:'E',rust:'required'}),/unavailable/);
    const out=focusCandidates(paper,plan,{route:'E'});
    assert.equal(out.backend,'js');assert.equal(out.protectedCount,1);assert.equal(out.priority[0].annotationId,'a1');
  }
});
test('a worker cannot demote the first candidate with fictitious overlap',t=>{
  const {paper,plan}=fixture(1);
  const fake={index:0,base:26,overlap:28,score:8,first:true,adaptive:false};
  t.mock.method(child,'spawnSync',()=>({status:0,stdout:JSON.stringify({v:1,picks:[fake]})}));
  assert.throws(()=>focusCandidates(paper,plan,{rust:'required',route:'E'}),/unavailable/);
  const out=focusCandidates(paper,plan,{route:'E'});
  assert.equal(out.backend,'js');assert.equal(out.priority.length,1);
});
