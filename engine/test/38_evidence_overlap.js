'use strict';
const assert=require('node:assert/strict');
const {applyOverlapScope}=require('../src/overlap_scope');

function stateFor(manuscript,comment){
  const refs=Object.keys(manuscript),anchor='a',quote=manuscript.a;
  const blocks=new Map(refs.map(k=>[k,{block:{text:manuscript[k]}}]));
  const records=new Map([['draft',{id:'draft',anchor,status:'keep',refs}]]);
  const accepted=new Map([['draft',{anchor,quote,refs,comment,category:'quantitative',severity:'TIER2_RADAR'}]]);
  return {records,accepted,blocks,manuscript,unreadPages:[],coverage:{scopeEdits:[],checks:[]}};
}
function verifyOnce(state){
  applyOverlapScope(state);
  const after=structuredClone(state);
  applyOverlapScope(state);
  assert.deepEqual(state,after);
  return state.accepted.get('draft')?.comment;
}
function unchanged(state){
  const before=structuredClone(state);
  applyOverlapScope(state);
  assert.deepEqual(state,before);
}
const results='Report the mean error and success rates separately for clockwise and counterclockwise directions';
const split=results+', including the sample count per direction.';
function rotation(){
  const s=stateFor({a:'We ran 8 trials per direction\nat ±0.1 rad and 7 at ±0.2 rad.',
    b:'The structure is anisotropic.',c:'The success rate was pooled.'},split);
  s.records.get('draft').issue='These results would contradict the isotropic performance claim.';
  return s;
}
const boundary='Define the threshold used to label a fault.';
const count='Report the fault sample count.';
function labels(){
  const s=stateFor({a:'The detector labels fault samples.',b:'Fault\nis retained in the aggregate.'},boundary+' '+count);
  const quote='Fault is retained in the aggregate.';
  s.coverage.checks.push({type:'macro-f1',status:'review',missing:'Fault',anchor:'b'});
  s.accepted.get('draft').category='reproducibility';
  s.records.get('draft').answerAudit=[{verified:true,ref:'b',quote,residual:'Please report the fault sample count.'}];
  s.records.set('local',{id:'local',status:'keep',source:'local',anchor:'b'});
  s.accepted.set('local',{anchor:'b',quote:s.manuscript.b,refs:['b'],comment:'Please report the Fault sample count and F1 for each configuration.'});
  return s;
}

describe('Source-specific corrections across checks',()=>{
  it('distinguishes an invented isotropy claim from the explicit signed allocation and records removals',()=>{
    const s=rotation();
    s.records.set('other',{id:'other',status:'merge',targetId:'draft'});
    assert.equal(verifyOnce(s),undefined);
    assert.equal(s.records.get('draft').status,'drop');
    assert.equal(s.records.get('other').status,'unverified');
    assert.equal(s.records.get('other').targetId,undefined);
    const [edit]=s.coverage.scopeEdits;
    assert.equal(edit.kind,'direction-allocation');
    assert.equal(edit.before,split);
    assert.equal(edit.after,'');
    const extra=rotation();
    extra.accepted.get('draft').comment+=' Explain the pairing protocol.';
    assert.equal(verifyOnce(extra),'Explain the pairing protocol.');
  });
  it('preserves genuine direction-specific requests while removing only the supplied count',()=>{
    for(const result of ['The performance is isotropic.','Both directions performed equally.',
      'We did better clockwise.','Performance was direction-independent.']){
      const s=rotation();
      s.manuscript.c=result;
      assert.equal(verifyOnce(s),results+'.');
    }
    const noClaim=rotation();
    noClaim.records.get('draft').issue='The mean hides variation.';
    assert.equal(verifyOnce(noClaim),results+'.');
  });
  it('does not suppress protected requests, unknown allocations, missing pages or independent quantities',()=>{
    for(const patch of [{severity:'MUST_BLOCK'},{rule:{id:'protected'}},{quote:'8 trials per direction'},
      {comment:split.replace('mean error','confidence intervals')},{visualConflict:true}]){
      const s=rotation();Object.assign(s.accepted.get('draft'),patch);unchanged(s);
    }
    const s=rotation();s.unreadPages=[2];unchanged(s);
    const planned=rotation();planned.manuscript.a='The planned protocol was as follows. '+planned.manuscript.a;
    unchanged(planned);
  });
  it('keeps the operational label threshold but requests its class count only in the quantitative check',()=>{
    const s=labels(),local=structuredClone(s.accepted.get('local'));
    assert.equal(verifyOnce(s),boundary);
    assert.deepEqual(s.accepted.get('local'),local);
    assert.equal(s.coverage.scopeEdits[0].coveredBy,'local');
    assert.equal(s.coverage.scopeEdits[0].kind,'class-count-overlap');
  });
  it('requires matching classes, populations and independent verified evidence',()=>{
    for(const change of [
      s=>{s.accepted.get('draft').comment=boundary+' Report the fault sample count for training.';},
      s=>{s.coverage.checks[0].missing='Other';},
      s=>{s.records.get('draft').answerAudit[0].ref='a';},
      s=>{s.records.get('draft').answerAudit[0].quote='Fault was counted elsewhere.';},
      s=>{s.records.get('draft').answerAudit[0].verified=false;},
      s=>{s.records.get('local').status='drop';},
      s=>{s.accepted.delete('local');}
    ]){
      const s=labels();change(s);unchanged(s);
    }
  });
});
