'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const childProcess=require('node:child_process');
const {suite}=require('./70_mentor_purpose');
const {inferPurposes}=require('../src/mentor_purpose');

suite('required',test);
test('the optional worker sees only cue ids and cannot fabricate a release scope',t=>{
  const hits=[{comment:'Justify the estimator and the controller.',quote:'SECRET',annotationId:'private-id'}];
  const mock=t.mock.method(childProcess,'spawnSync',()=>({
    status:0,stdout:JSON.stringify({v:1,decisions:[{candidates:[0],contextual:[]}]})
  }));
  assert.equal(inferPurposes(hits)[0].purpose,null);
  assert.throws(()=>inferPurposes(hits,{rust:'required'}),/mentor_purpose_unavailable/);
  assert.equal(mock.mock.callCount(),2);
  for(const {arguments:[,args,options]} of mock.mock.calls){
    assert.deepEqual(args,[]);
    assert.deepEqual(options.env,{});
    assert.doesNotMatch(options.input,/SECRET|private-id|estimator|controller|Justify/);
  }
});
