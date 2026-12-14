'use strict';
const assert=require('node:assert/strict');
const {reviewManuscript}=require('../src/global_review');
const input=prompt=>JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));

describe('Whole-comment recovery outside the primary text review',()=>{
  it('keeps a verified visual finding when a sibling still lacks impact after its targeted retry',async()=>{
    const actions=['Define the whiskers.','Describe how the samples were selected.'];
    const blocks=[{text:'Figure 1. Error bars.'},{text:'Figure 2. Sample distribution.'}];
    const batches=[];
    const model=async({stage,prompt})=>{
      if(stage==='visual-read')return JSON.stringify(blocks.map(({text})=>({
        kind:'chart',label:text,region:'left',detail:'Visible data markers.'})));
      if(stage==='visual-recheck')return JSON.stringify([1,2].map(id=>({
        id,status:'supported',detail:'Markers confirmed.'})));
      if(prompt.startsWith('Compare the page'))return JSON.stringify(actions.map((action,i)=>({
        type:'new',visualId:'v1-'+i,anchor:'p1#'+i,quote:blocks[i].text,
        issue:action,action,impact:'Interpretation depends on it.'})));
      if(prompt.startsWith('Answer each')){
        const {requests}=input(prompt);
        batches.push(requests.map(r=>[r.id,r.visualEvidence.id]));
        return JSON.stringify(requests.map(({id,request})=>({
          id,status:'partial',availability:'mixed',ref:'p1#'+id,quote:blocks[id].text,
          answer:'Only a caption.',gap:'Definition missing.',impact:id?' ':'Uncertainty unclear.',residual:request})));
      }
      return '[]';
    };
    const {hits,coverage}=await reviewManuscript([{pageNumber:1,textBlocks:blocks}],[],model,{},[],
      async page=>({page,data:'mock page'}));
    assert.deepEqual(batches,[[[0,'v1-0'],[1,'v1-1']],[[1,'v1-1']]]);
    assert.deepEqual(hits.map(h=>h.comment),[actions[0]]);
    const failed=coverage.decisions.find(d=>d.visualId==='v1-1');
    assert.equal(failed.status,'unverified');
    assert.equal(failed.answerAudit[0].verified,false);
    assert.ok(failed.answerAudit[0].auditError);
  });

  it('retries on the same peer and never promotes an incomplete reply via ellipsis expansion',async()=>{
    const text='Calibration. The relative error was 5%. Repeated measurements.';
    for(const repair of [true,false]){
      const calls=[];
      const model=async({stage,peer,prompt})=>{
        if(prompt.startsWith('Resolve overlapping'))return JSON.stringify([{id:0,status:'drop',answer:'Reported.'}]);
        if(!prompt.startsWith('Answer each'))return '[]';
        const {requests,manuscript}=input(prompt);
        calls.push([stage,peer,requests[0].id,manuscript['p1#0']]);
        return JSON.stringify([{id:0,status:'missing',availability:'unknown',ref:'p1#0',
          quote:'Calibration... measurements.',answer:'Only the percentage is given.',gap:'Unknown denominator.',
          impact:repair&&calls.length===2?'The error cannot be reproduced.':'',residual:'Specify the denominator.'}]);
      };
      model.model='primary';
      model.peerModel='peer';
      const {hits,coverage}=await reviewManuscript([{pageNumber:1,textBlocks:[{text}]}],[],model,{pageText:[text]});
      assert.deepEqual(calls,Array(2).fill(['peer-manuscript',true,0,text]));
      assert.deepEqual(coverage.peerReview.verified,repair?[0]:[]);
      assert.deepEqual(hits.map(h=>h.comment),repair?['Specify the denominator.']:[]);
      const audit=coverage.decisions[0].peerReview;
      assert.equal(audit.verified,repair);
      if(!repair)assert.ok(audit.auditError);
    }
  });
});
