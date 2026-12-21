'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {ReviewWorkspace}=require('../src/review_workspace');
const {proveEdits}=require('../src/writing_proof');
async function caller(prepareCall,extra={}){
  const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
  const config={provider:'aliyun',model:'deepseek-v4.1-flash-1017',peerModel:'auto',peerProvider:'',...extra};
  return makeIngestLlmCaller({get:k=>k==='llm'?{prepareCall}:undefined},config,{manuscriptReview:true});
}
describe('Introduction peer checks',()=>{
  it('stops a draft review before spending tokens if the configured peer is missing, keeping the previous review',async()=>{
    const {reviewJobs}=await import('../../dsh/review-jobs.mjs');
    const ws=ReviewWorkspace.open(tmpDir('preflight'),{seed:true});
    const paper=ws.ensureSeeded().find(p=>p.status==='waiting_for_check');
    const before=fs.readFileSync(ws.file);
    const callLlm=await caller(async()=>{throw Object.assign(Error('private'),{code:'UNKNOWN_MODEL'});});
    const {job,done}=reviewJobs(ws,{callLlm}).start({id:paper.id,force:true,reviewFocus:-2,baseUpdatedAt:paper.updatedAt});
    await assert.rejects(done,{code:'PEER_MODEL_UNAVAILABLE'});
    assert.equal(job.snapshot().error,'peer');
    assert.equal(job.snapshot().calls,0);
    assert.deepEqual(fs.readFileSync(ws.file),before);
  });
  it('checks the image route without calling a model and allows a text peer for a visual primary',async()=>{
    const signal=new AbortController().signal;
    const modalities=['text'];
    let calls=0;
    const prepare=async config=>({config,inputModalities:modalities,stream(){calls++;}});
    const check=(await caller(prepare)).forReview().checkPeer;
    await assert.rejects(check(signal,true),{code:'PEER_IMAGE_UNAVAILABLE'});
    await check(signal,false);
    await (await caller(prepare,{model:'qwen3.8-flash'})).checkPeer(signal,true);
    await (await caller(null,{peerModel:''})).checkPeer(signal,true);
    modalities.push('image');
    await check(signal,true);
    assert.equal(calls,0);
  });
  it('retries only missing judgments, never reopens holds or accepts a reference from outside the evidence',async()=>{
    const questions=[0,1,2].map(id=>({id,reader:{},anchor:'p1#1',quote:'intro'}));
    const answers=questions.map(({id})=>({id,status:'keep',comment:'draft',evidence:[{ref:'p2#1',quote:'evidence'}]}));
    const seen=[];
    const row=(id,verdict,ref='p2#1')=>({id,verdict,refs:[ref],reason:'checked'});
    await proveEdits(questions,answers,async({prompt})=>{
      seen.push(JSON.parse(prompt.split('\n').at(-1)).items.map(i=>i.id));
      return JSON.stringify(seen.length===1?[row(0,'hold'),row(1,'supported','p3#7')]:
        [row(0,'supported'),row(1,'supported'),row(2,'supported','p3#7')]);
    });
    assert.deepEqual(seen,[[0,1,2],[1,2]]);
    assert.deepEqual(questions.map(q=>q.proof.verdict),['hold','supported','unverified']);
    assert.deepEqual(answers.map(a=>a.status),['unverified','keep','unverified']);
  });
});
