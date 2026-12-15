'use strict';
const assert=require('node:assert/strict');
const {releaseMemory}=require('../src/writing_release');
const {writingMemory}=require('../src/writing_memory');

describe('L2 writing contrasts for allowing a passage',()=>{
  it('pairs one complete synthetic contrast with each parent and leaves mentor memory untouched',()=>{
    const parents=writingMemory([]).rules.map(r=>r.id);
    const rows=releaseMemory(parents);
    assert.deepEqual(rows.map(r=>r.ruleId),parents);
    assert.equal(new Set(rows.map(r=>r.id)).size,parents.length);
    for(const row of rows){
      assert.deepEqual(Object.keys(row).sort(),['allow','check','id','raise','ruleId']);
      for(const value of Object.values(row))assert.ok(typeof value==='string'&&value.trim());
      assert.notEqual(row.allow,row.raise);
      assert.ok(Object.isFrozen(row));
    }
    assert.deepEqual(writingMemory([]).personal,[]);
  });
  it('selects only exact parent IDs once, independently of order or prior callers',()=>{
    const rows=releaseMemory(['W08','W05','W05','W05.1','W00',null]);
    assert.deepEqual(rows.map(r=>r.ruleId),['W05','W08']);
    rows.pop();
    assert.equal(releaseMemory(['W08']).length,1);
    assert.throws(()=>{rows[0].check='changed';},TypeError);
    for(const ids of [[],null,undefined,'W05',['W05.1']])assert.deepEqual(releaseMemory(ids),[]);
  });
});
