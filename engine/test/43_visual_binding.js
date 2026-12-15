'use strict';
const assert=require('node:assert/strict');
const {integrateVision,applyVisualScope}=require('../src/visual_review');

async function link(comment,label,detail='Visible in the image.',status='supported'){
  const hit={page:1,comment,quote:'Reported values',refs:['p1#0']};
  const vision={pages:[{observations:[{id:'v3-1',page:3,label,detail,region:'upper left'}]}],
    links:[],warnings:[]};
  await integrateVision({vision,accepted:new Map([[7,hit]]),getImage:async page=>({page}),
    ask:async()=>[{type:'link',visualId:'v3-1',existingId:7,relation:'context',reason:'Related measurement.'}],
    callLlm:async()=>JSON.stringify([{id:1,status,detail}])});
  return {hit,log:vision.links[0]};
}

describe('Visual object binding',()=>{
  it('keeps a contradictory pixel reading in the audit without attaching it to the wrong object',async()=>{
    for(const [request,label] of [['Check Table 4.','Fig. 4'],['Check Table 4.','Table 41'],
      ['Check Fig. 2(b).','Figure 2a'],['See Eq. (4).','Table 4']]){
      const {hit,log}=await link(request,label,'A different measurement is shown.','answered');
      assert.equal(hit.visualEvidence,undefined);
      assert.equal(hit.visualConflict,undefined);
      assert.equal(log.status,'unverified');
      assert.equal(log.modelStatus,'answered');
      assert.equal(log.reading,'A different measurement is shown.');
    }
  });
  it('accepts legitimate cross-page and multiple-object evidence and respects an explicit inability to verify',async()=>{
    for(const [request,label] of [['Explain Table 12.','Table 12'],['Compare Figure 8 and Table 2.','Fig. 8(c)'],
      ['See Eq. (2).','Equation 2'],['Check Fig. 5a.','Figure 5(a)']]){
      const {hit}=await link(request,label);
      assert.equal(hit.visualEvidence[0].label,label);
    }
    const {hit}=await link('Check Table 12.','Table 12','The table cannot be verified on this page.');
    assert.equal(hit.visualEvidence,undefined);
  });
});

function checkMagnitude({other='3.4 ms',answer='3.4 ms',quote='Batch C\n0.16 ms',source,unreadPages=[],rule}={}){
  const text='Batch A\n'+other+'\nBatch B\n3.2 ms\nBatch C\n0.16 ms —';
  const audit={ref:'p4#6',answer:'Table 8 reports '+answer+', 3.2 ms, and 0.16 ms.'};
  const hit={category:'quantitative',anchor:audit.ref,quote,comment:'Verify the last measurement in Table 8.',
    rationale:'The final measurement is two orders of magnitude below the others.',rule};
  const record={editorAudit:audit,status:'keep',source,reason:hit.rationale},coverage={};
  applyVisualScope({records:new Map([[5,record]]),accepted:new Map([[5,hit]]),
    manuscript:{[audit.ref]:text},coverage,unreadPages});
  return {hit,record,coverage};
}
describe('Conservative checks of tabulated magnitudes',()=>{
  it('preserves the neutral verification request and records the actual same-unit ratios',()=>{
    const {hit,record,coverage}=checkMagnitude();
    assert.equal(record.status,'keep');
    assert.equal(hit.comment,'Verify the last measurement in Table 8.');
    assert.equal(record.reason,hit.rationale);
    assert.match(hit.rationale,/does not establish/);
    assert.deepEqual(coverage.scopeEdits[0].ratios,[3.4/0.16,3.2/0.16]);
    assert.match(coverage.scopeEdits[0].before,/two orders/);
  });
  it('leaves ambiguous comparisons, protected findings and plausible magnitudes untouched',()=>{
    for(const input of [{other:'3.4 s',answer:'3.4 s'},{other:'16 ms',answer:'16 ms'},{answer:'13.4 ms'},
      {other:'0 ms',answer:'0 ms'},{quote:'0.16 ms missing'},{quote:'3.2 ms\nBatch C\n0.16 ms'},
      {source:'local'},{source:'visual'},{rule:{id:'private'}},{unreadPages:[2]}]){
      const {coverage,hit}=checkMagnitude(input);
      assert.equal(coverage.scopeEdits,undefined);
      assert.match(hit.rationale,/two orders/);
    }
  });
});
