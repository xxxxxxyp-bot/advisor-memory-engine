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

test('per-paper approval budget agrees in Rust and JS',()=>{
  const {applyBudget}=require('../src/candidate_budget');
  const {paper}=fixture();
  for(const [i,a] of paper.annotations.entries()){
    a.text=a.originalAiText='Reconcile the contradictory metric for condition '+i;
    a.category='science';a.purpose='mechanism';a.excerpt='Trial '+i;
  }
  const js=structuredClone(paper),native=structuredClone(paper);
  const left={},right={};
  applyBudget(js,left,8,false);
  applyBudget(native,right,8,'required');
  assert.equal(right.candidateBudget.backend,'rust');
  assert.deepEqual(js,native);
  assert.deepEqual(left.candidateBudget.selected,right.candidateBudget.selected);
});

test('bounded promotion transmits only anonymous scores and matches JS',t=>{
  const {select,pref}=require('./81_mentor_priority');
  const rules=[{...pref,type:'proposal',prioritize:true}];
  const mock=t.mock.method(child,'spawnSync');
  const a=select(rules,'required');
  assert.equal(a.backend,'rust');
  assert.equal(a.moves.length,2);
  assert.deepEqual(a.moves,select(rules).moves);
  const [,args,opts]=mock.mock.calls[0].arguments;
  assert.deepEqual(args,[]);assert.deepEqual(opts.env,{});
  const data=JSON.parse(opts.input);
  assert.deepEqual(Object.keys(data),['v','n','priority']);
  for(const row of data.priority){
    assert.deepEqual(Object.keys(row),['keep','score','signal']);
    assert.ok(typeof row.keep==='boolean'&&Number.isInteger(row.score)&&Number.isInteger(row.signal));
  }
  mock.mock.mockImplementation(()=>({status:0,stdout:'{"v":2,"moves":[[0,12]]}'}));
  assert.deepEqual(select(rules,true),select(rules));
  assert.throws(()=>select(rules,'required'),/unavailable/);
});
