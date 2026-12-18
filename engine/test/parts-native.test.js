'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const childProcess=require('node:child_process');
const {suite}=require('./72_mentor_parts');
const {splitPurposes}=require('../src/mentor_parts');

suite('required',test);
test('a stale planner cannot remove an obligation or read the source',t=>{
  const hits=[{comment:'Report the feedback gain and target force.',quote:'PRIVATE',
    annotationId:'private-id',purpose:'mechanism',coarsePurpose:'mechanism'}];
  const mock=t.mock.method(childProcess,'spawnSync',()=>({
    status:0,stdout:JSON.stringify({v:1,plans:[[{at:0,role:0,object:0}]]})
  }));
  const expected=splitPurposes(hits,{rust:false});
  assert.equal(expected[0].length,2);
  assert.deepEqual(splitPurposes(hits),expected);
  assert.throws(()=>splitPurposes(hits,{rust:'required'}),/mentor_parts_unavailable/);
  assert.equal(mock.mock.callCount(),2);
  for(const {arguments:[,args,opts]} of mock.mock.calls){
    assert.deepEqual(args,[]);
    assert.deepEqual(opts.env,{});
    assert.doesNotMatch(opts.input,/PRIVATE|private-id|feedback|gain|target force|mechanism/u);
  }
});
