'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {adjudicate}=require('../src/mentor_proof');
test('native coverage never equates adjacent lines with independent answers',()=>{
  const rows=[];
  for(const mode of ['pass','exception'])for(const state of ['covered','excluded','conflict','missing','partial'])
    for(const scope of ['same','other','unclear'])for(const refs of [[],[0],[3,2,1],[5,1],[1,1],[3,5,20]])
      for(const required of [true,false])rows.push({mode,requirements:[required],answers:[{part:0,state,scope,refs}]});
  const rs=adjudicate(rows,{rust:'required'});
  assert.deepEqual(rs,adjudicate(rows,{rust:false}));
  assert.equal(rs.filter(s=>s==='complete').length,12);
});
