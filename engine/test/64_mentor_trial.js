'use strict';
const assert=require('node:assert/strict');
const {pair}=require('../tools/mentor_trial');
const base=[{id:'s',category:'science',text:'Original concern',evidenceRefs:['p1#0']},
  {id:'v',category:'visual'},{id:'u',category:'science',reviewTrack:'unverified'}];
const addition={id:'n',status:'pending'};
const receipt={hash:'hash',usage:{prompt_tokens:1024,completion_tokens:20,total_tokens:1044,prompt_tokens_details:{cached_tokens:512}},ms:40};
const params={id:'paper',group:'B',baseline:base,augmented:[...base,addition],labels:{n:'duplicate'},receipts:[receipt]};
describe('Edition 14 longitudinal evaluation',()=>{
  it('counts only regular findings and counts cached input once',()=>{
    const {trial,technical,technicalRetained}=pair(params);
    assert.deepEqual(trial.scienceIds,['s']);
    assert.equal(technical,2);assert.equal(technicalRetained,2);
    assert.equal(trial.input+trial.output,1044);
    assert.equal(trial.ms,40);
    assert.deepEqual(trial.added,[{id:'n',label:'duplicate'}]);
    assert.equal(pair({...params,augmented:base.slice(1)}).technicalRetained,1);
  });
  it('refuses identity collisions, unreviewed labels, changed evidence and implicit approvals',()=>{
    for(const augmented of [[...base,...base],[{...base[0],evidenceRefs:[]}],[{...addition,status:'accepted'}],[{id:'x',status:'pending'}]])
      assert.throws(()=>pair({...params,augmented}));
  });
  it('refuses reusing a receipt or inconsistent model counters',()=>{
    assert.throws(()=>pair({...params,receipts:[receipt,receipt]}));
    assert.throws(()=>pair({...params,receipts:[{...receipt,usage:{...receipt.usage,total_tokens:1}}]}));
  });
});
