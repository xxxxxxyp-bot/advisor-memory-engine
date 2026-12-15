'use strict';
const assert=require('node:assert/strict');
const {consolidateWriting}=require('../src/writing_consolidation');
const quotation='Two components share a representation.';
const pages=[{pageNumber:1,textBlocks:[{text:'Introduction'},{text:quotation}]},
  {pageNumber:2,textBlocks:[{text:'The forecaster uses measured demand.'},{text:'A scheduling module emits a service plan.'}]}];
const manuscript=Object.fromEntries(pages.flatMap(p=>p.textBlocks.map((b,i)=>['p'+p.pageNumber+'#'+i,b.text])));
const anchor='p1#1',refs=[anchor,'p2#0','p2#1'];
const old='Explain how the planner computes a service plan.';
const action={id:'1',action:'replace',reason:'The relation matters independently of whether signals are exchanged.',refs,
  comment:'Distinguish demand forecasting from planning and say whether the forecast is used by the planner.',
  impact:'Distinguishes a shared representation from a data dependency.'};
const merge={id:0,action:'merge',target:'1',reason:'The planning role and the possible dependency are explained together.',refs};
const both=[merge,action];
const confirm={verdict:'confirm',reason:'Both revisions have support in the cited blocks.',refs};
function run(changes,overrides={}){
  const hits=[{anchor,comment:old,writingRuleId:'W05',quote:quotation,refs},{anchor,comment:'A separate method issue.',refs}];
  const w={writingGuard:true,purposeReview:true,separated:true,stages:[{endRef:anchor}],
    decisions:[0,1].map(id=>({id,anchor,quote:quotation,refs,ruleId:'W05',issue:'How do the methods interact?',
      reader:{verdict:'bridge',kind:id===0&&overrides.different?'comparison':'interface',refs:[anchor]},
      fact:{status:id?'uncertain':'supported',refs},
      ...(id?{status:'unverified'}:{decisionId:7,status:'keep',comment:old})}))};
  const coverage={writingReview:w,decisions:[{id:7,status:'keep',source:'writing'}]};
  const callLlm=Object.assign(async({stage,peer,prompt})=>{
    if(stage==='writing-consolidate'&&!peer)return JSON.stringify(changes);
    if(stage==='writing-consolidate-proof'&&peer){
      const data=JSON.parse(prompt.split('\n').at(-1));
      return JSON.stringify(overrides.responses??data.changes.map(c=>({id:c.id,...confirm})));
    }
    throw Error('Unexpected call');
  },{model:'one',peerModel:'two'});
  return consolidateWriting({hits,coverage,callLlm,pages,manuscript}).then(()=>({coverage,hits,w}));
}
describe('Independent opening consolidation',()=>{
  it('recovers a question without inventing a dependency and merges the verified sibling only into an approved replacement',async()=>{
    const {coverage,hits,w}=await run(both);
    assert.equal(hits.length,2);
    assert.equal(hits[0].comment,'A separate method issue.');
    assert.equal(hits[1].comment,action.comment);
    assert.equal(hits[1].quote,quotation);
    assert.deepEqual(w.decisions.map(d=>d.status),['duplicate','keep']);
    assert.equal(coverage.decisions[0].targetId,w.decisions[1].decisionId);
    assert.equal(w.consolidation[0].changes[0].previous.comment,old);
    assert.equal(coverage.decisions[1].source,'writing');
  });
  it('preserves an existing request when peer review of the merged target is missing or the purposes differ',async()=>{
    for(const overrides of [{responses:[{id:0,...confirm}]},{different:true},
      {responses:[{id:0,...confirm},{id:1,...confirm,verdict:'disagree'}]}]){
      const {hits,w}=await run(both,overrides);
      assert.equal(hits[0].comment,old);
      assert.equal(w.decisions[0].status,'keep');
    }
  });
  it('rejects unsupported rescue prose, duplicate decisions and references outside the supplied evidence',async()=>{
    for(const rows of [[{...action,comment:'The forecast drives the planner.'}],[action,action],
      [{...action,refs:['p6#9']}],[{...action,refs:[anchor]}]]){
      const {hits,w}=await run(rows);
      assert.equal(hits.length,2);
      assert.equal(w.decisions[1].status,'unverified');
    }
  });
  it('requires independent grounds and a real source before removing a verified draft from student-facing suggestions',async()=>{
    const hold={...merge,action:'hold',reason:'The current draft makes an unsupported inference.'};
    for(const responses of [[],[{id:0,...confirm,refs:['p7#2']}],[{id:0,...confirm},{id:0,...confirm}]]){
      const {hits}=await run([hold],{responses});
      assert.equal(hits.length,2);
    }
    const {hits,w,coverage}=await run([hold]);
    assert.equal(hits.length,1);
    assert.equal(w.decisions[0].status,'unverified');
    assert.equal(w.decisions[0].comment,old);
    assert.equal(coverage.decisions[0].status,'unverified');
    assert.equal(w.consolidation[0].changes[0].peer.reason,confirm.reason);
  });
});
