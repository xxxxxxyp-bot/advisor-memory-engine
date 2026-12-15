'use strict';
const assert=require('node:assert/strict');
const {repairLead,recheckInquiry,recheckDocument}=require('../src/inquiry_recheck');
const {discover,textMap}=require('../src/review_inquiry');
const pages=['The circuit input is current.','The output is a temperature.','The measurements are swept.'].map((text,i)=>({pageNumber:i+1,textBlocks:[{text}]}));
const manuscript=textMap(pages);
const lead={anchor:'p1#0',refs:['p2#0','p7#1'],issue:'A static resistance model is applied to a transient input.',
  action:'Describe the input history.',impact:'The model may be rate dependent.'};
const proposal={...lead,id:0,refs:['p2#0','p3#0']};
const good={id:0,status:'keep',reason:'The model domain is open.',refs:['p2#0']};
describe('Targeted recheck of incomplete design questions',()=>{
  it('never repairs a foreign anchor, missing text, or wholly untraceable evidence',()=>{
    for(const bad of [{anchor:'p8#3'},{issue:null},{refs:['p7#7']},{refs:['p2#0']}])
      assert.equal(repairLead({...lead,...bad},'mechanism',manuscript),undefined);
    const r=repairLead(lead,'mechanism',manuscript);
    assert.equal(r.invalidCount,1);
    assert.deepEqual(r.refs,['p1#0','p2#0']);
  });
  it('requires both re-reading and positive independent review of the new text',async()=>{
    for(const verdict of [good,{...good,status:'answered'},null]){
      const hits=[],stages=[];
      const callLlm=async m=>{
        stages.push(m.stage);
        if(m.stage==='inquiry-mechanism')return JSON.stringify([lead]);
        if(m.stage==='inquiry-repair'){
          assert.equal(m.peer,false);assert.ok(!m.prompt.includes('p7#1'));
          return JSON.stringify([proposal]);
        }
        assert.equal(m.stage,'recheck-design');assert.equal(m.peer,true);
        return JSON.stringify(verdict?[verdict]:[]);
      };
      const r=await discover({callLlm,role:'mechanism',manuscript});
      assert.equal(r.candidates.length,0);
      const coverage={decisions:[],inquiry:{sources:[r.audit],decisions:[]}};
      await recheckDocument({hits,coverage,manuscript,callLlm,pages});
      assert.deepEqual(stages,['inquiry-mechanism','inquiry-repair','recheck-design']);
      assert.equal(hits.length,Number(verdict===good));
      if(hits.length)assert.deepEqual(hits[0].refs,['p1#0','p2#0','p3#0']);
    }
  });
  it('blocks rechecks changing subject or lacking genuine cross-chapter references',async()=>{
    for(const refs of [['p2#0'],['p3#0'],['p9#0']]){
      const coverage={chapters:[{start:1,end:2},{start:3,end:3}],decisions:[{id:0,anchor:lead.anchor,refs:['p1#0','p2#0'],issue:'Order of methods'}],
        inquiry:{decisions:[{purpose:'structure',decisionId:0,status:'uncertain'}]}};
      const {candidates}=await recheckInquiry({coverage,hits:[],manuscript,callLlm:async()=>JSON.stringify([{...proposal,refs}])});
      assert.equal(candidates.length,Number(refs[0]==='p3#0'));
    }
  });
});
