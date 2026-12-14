'use strict';
const assert=require('node:assert/strict');
const {applyOverlapScope}=require('../src/overlap_scope');

function pair(source,primary,method,category='reproducibility'){
  const manuscript={a:source,b:'Additional supporting context.',c:'Training and measurement details.'};
  const blocks=new Map(Object.keys(manuscript).map(k=>[k,{block:{text:manuscript[k]}}]));
  const records=new Map(),accepted=new Map();
  for(const [id,comment,context] of [['reader',primary,'b'],['check',method,'c']]){
    const refs=['a',context],anchor='a';
    records.set(id,{id,status:'keep',source:id==='check'?'method-check':undefined,anchor,refs});
    accepted.set(id,{anchor,quote:source,comment,category,severity:id==='check'?'SHOULD_RAISE':'TIER2_RADAR',refs});
  }
  records.set('old',{id:'old',status:'merge',targetId:'check'});
  return {manuscript,blocks,accepted,records,coverage:{scopeEdits:[]}};
}
function training(){
  return pair('For the residuals, we used greater loss weight on rotation.',
    'Define the regression loss form for residual outputs, the rotation loss weight, and the number of demonstration trajectories.',
    'State the optimizer, batch size and numerical rotation-to-translation loss weight for the residual model.');
}
function errors(){
  return pair('Median relative error was\n36.2% with respect to the reference.',
    'Give the denominator and aggregation of the median relative error. Which evaluation set underlies 36.2% versus the Table Z RMSEs?',
    'Give the 36.2% median relative error denominator, aggregation and normalization rule so it can be reconciled with the per-axis RMSEs in Table Z.',
    'quantitative');
}
function merged(state){
  applyOverlapScope(state);
  assert.deepEqual([...state.accepted.keys()],['reader']);
  const hit=state.accepted.get('reader'),owner=state.records.get('reader');
  for(const key of ['old','check']){
    assert.equal(state.records.get(key).status,'merge');
    assert.equal(state.records.get(key).targetId,'reader');
  }
  assert.deepEqual(hit.refs,['a','b','c']);
  assert.deepEqual(owner.refs,hit.refs);
  assert.equal(hit.severity,'SHOULD_RAISE');
  assert.equal(owner.severity,hit.severity);
  const [change]=state.coverage.scopeEdits;
  assert.equal(change.id,'reader');
  assert.equal(change.mergedId,'check');
  assert.equal(change.after,hit.comment);
  assert.ok(change.reason&&change.before&&change.mergedComment);
  const once=structuredClone(state);
  applyOverlapScope(state);
  assert.deepEqual(state,once);
  return hit.comment;
}
function unchanged(state){
  const before=structuredClone(state);
  applyOverlapScope(state);
  assert.deepEqual(state,before);
}

describe('Cross-batch partial overlap',()=>{
  it('preserves the loss form, trajectory count and training settings with one numerical weighting request',()=>{
    const text=merged(training());
    assert.equal(text.match(/weight/gi).length,1);
    assert.match(text,/regression loss form/);
    assert.match(text,/number of demonstration trajectories/);
    assert.match(text,/rotation-to-translation/);
    assert.match(text,/optimizer, batch size/);
  });
  it('keeps the evaluation-set comparison and the per-axis qualifier without demanding numerical agreement',()=>{
    const s=errors();
    s.accepted=new Map([...s.accepted].reverse());
    const text=merged(s);
    for(const term of ['denominator','aggregation','normalization','evaluation set','per-axis','Table Z']){
      assert.equal(text.split(term).length,2,term);
    }
    assert.doesNotMatch(text,/reconcil/i);
  });
  it('does not equate simultaneous objectives, unrelated losses or a different policy',()=>{
    for(const [from,to] of [['rotation loss weight','translation loss weight'],
      ['rotation loss weight','rotation loss weight in the base branch'],
      ['rotation loss weight','rotation loss weight for early epochs']]){
      const s=training(),h=s.accepted.get('reader');
      h.comment=h.comment.replace(from,to);
      unchanged(s);
    }
    const s=training();
    s.manuscript.a+=' Another residual network used a lower loss weight on rotation.';
    unchanged(s);
  });
  it('keeps distinct statistics, percentages, table identities and uncaptured qualifiers',()=>{
    for(const [from,to] of [['median relative error','mean relative error'],['36.2%','27.1%'],
      ['Table Z','Table K'],['denominator and aggregation','denominator, uncertainty and aggregation']]){
      const s=errors(),h=s.accepted.get('reader');
      h.comment=h.comment.replace(from,to);
      unchanged(s);
    }
  });
  it('requires matching anchors, confirmed excerpts and an unprotected method check',()=>{
    for(const patch of [{anchor:'b'},{quote:'Unprinted value.'},{visualConflict:true},{rule:{id:'other'}},{severity:'MUST_BLOCK'}]){
      const s=training();
      if(patch.anchor)s.manuscript.b=s.manuscript.a;
      Object.assign(s.accepted.get('check'),patch);
      unchanged(s);
    }
    const s=errors();
    s.records.get('check').source='visual';
    unchanged(s);
  });
});
