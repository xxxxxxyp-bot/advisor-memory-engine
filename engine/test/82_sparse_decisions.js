'use strict';
const assert=require('node:assert/strict');
const {reviewManuscript}=require('../src/global_review');
const pages=['The specimen','Full appendix'].map((text,i)=>({pageNumber:i+1,textBlocks:[{text}]}));
const drop=id=>({id,status:'drop',reason:'Already answered.'});
function reviewer(log,enabled,broken=false){
  const call=async({prompt})=>{
    const x=JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
    if(!x.candidates)return '[{},{},{},{}]';
    if(!x.requiredIds)return JSON.stringify([drop(0),drop(2)]);
    assert.equal(x.manuscript['p2#0'],'Full appendix');
    const ids=x.candidates.map(c=>c.id);
    assert.deepEqual(ids,x.requiredIds);
    log.push(ids);
    if(broken)return '[]';
    return JSON.stringify(ids.length>1?[drop(1),drop(3),drop(3),drop(0)]:[drop(ids[0])]);
  };
  return Object.assign(call,{recoverSparseDecisions:enabled});
}
describe('Edition 14 sparse decision recovery',()=>{
  it('keeps the original IDs and paper, retrying only absent or ambiguous decisions',async()=>{
    const log=[];
    const r=await reviewManuscript(pages,[],reviewer(log,true));
    assert.deepEqual(log,[[1,3],[3]]);
    assert.equal(r.hits.length,0);
    assert.equal(r.coverage.decisions.length,4);
  });
  it('fails closed when recovery is disabled or cannot verify the missing IDs',async()=>{
    const log=[];
    for(const enabled of [false,true]){
      await assert.rejects(reviewManuscript(pages,[],reviewer(log,enabled,true)),/after retry: 1, 3/);
      assert.equal(log.length,enabled?3:0);
    }
  });
});
