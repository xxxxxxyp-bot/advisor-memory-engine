'use strict';
const assert=require('node:assert/strict');
const {editReview}=require('../src/review_editor');
const ref='p1#1',quote='The relative error was 42%.';
const manuscript={[ref]:quote};
const row={id:'0',status:'keep',answer:'Only the percentage is specified.',availability:'unknown',
  ref,quote,action:'Specify the denominator.',impact:'Readers cannot reconstruct the reported percentage.',category:'quantitative'};
async function run(replies){
  const accepted=new Map(),records=new Map();
  let calls=0;
  await editReview({ask:async()=>replies[calls++],manuscript,records,accepted,local:[],rules:[],
    locate:(m,k,q)=>m[k]===q?k:null,canCheckAbsence:true});
  assert.equal(accepted.size,0,'method checks still need independent verification');
  return {calls,record:records.get(0)};
}
describe('Editorial method-check IDs',()=>{
  it('resolves canonical string IDs without retry while keeping suggestions unapproved',async()=>{
    const {calls,record}=await run([[row]]);
    assert.equal(calls,1);
    assert.equal(record.status,'check');
    assert.equal(record.draft.id,0);
    assert.equal(record.draft.action,row.action);
    assert.equal(row.id,'0');
  });
  it('rejects ambiguous, non-canonical and foreign IDs',async()=>{
    for(const reply of [[row,{...row,id:0}],...['00','0.0',' 0','1',null,false,[]].map(id=>[{...row,id}])]){
      const {calls,record}=await run([reply,reply]);
      assert.equal(calls,2);
      assert.equal(record.status,'unverified');
      assert.equal(record.draft,undefined);
    }
  });
  it('checks the source even after a valid ID repair',async()=>{
    const {record}=await run([[{...row,quote:'Invented.'}]]);
    assert.equal(record.status,'unverified');
    assert.equal(record.draft,undefined);
  });
});
