'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {Readable}=require('node:stream');
const {reviewManuscript,auditWholeComments}=require('../src/global_review');
const {ReviewWorkspace}=require('../src/review_workspace');

const text='The controller was tested.';
const pages=[{pageNumber:1,textBlocks:[{text,x:0.1,y:0.2,w:0.6,h:0.1}]}];
const manuscript={'p1#0':text};
const input=prompt=>JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
const actions=['Report the gains.','Describe the sampling procedure.'];
const reply=({id,request})=>({id,status:'partial',availability:'mixed',ref:'p1#0',quote:'The controller',
  answer:'Only the test is mentioned.',gap:'Implementation details are missing.',
  impact:'Results cannot be reproduced.',residual:request});

// The requests may belong to different candidates or to the same comment.
function reviewer(answer,edits=actions.map(action=>[action])) {
  return async ({prompt})=>{
    const data=input(prompt);
    if(data.requests)return JSON.stringify(await answer(data));
    if(data.drafts)return JSON.stringify(data.drafts.map(d=>({id:d.id,edits:edits[d.id].map(text=>({
      index:d.sentences.find(s=>s.role==='action').index,refs:[d.anchor],text}))})));
    if(data.retryIds)throw Error('Unexpected repeat of the whole adjudication.');
    if(data.candidates)return JSON.stringify(data.candidates.map(({id})=>({id,status:'keep',refs:['p1#0'],
      anchor:'p1#0',quote:text,action:edits[id].join(' '),counter:null,reason:'Ambiguous.',
      gap:'Unknown method.',consequence:'Replication is difficult.'})));
    if(prompt.startsWith('Read the complete'))return JSON.stringify(edits.map(([issue])=>({issue,anchor:'p1#0'})));
    throw Error('Unexpected review stage.');
  };
}

describe('Resilient author-reply verification',()=>{
  it('repairs only incomplete requests once, with original IDs, full text and context, without overwriting a valid answer',async()=>{
    const fields=['answer','gap','impact','residual'];
    const calls=[];
    const edits=Array.from({length:5},(_,i)=>['Describe procedure '+i+'.']);
    const model=reviewer(data=>{
      calls.push(data);
      const answers=data.requests.map(reply);
      if(calls.length===1) {
        const values=[undefined,null,' \n ',['not a string']];
        fields.forEach((k,i)=>{answers[i+1][k]=values[i];});
        return answers.reverse();
      }
      return [...answers.reverse(),{...reply({id:0}),residual:'Discard the valid review.'}];
    },edits);
    const {hits,coverage}=await reviewManuscript([...pages,{pageNumber:2,textBlocks:[{text:'Entire appendix.'}]}],
      [],model,{},[{content:'Check independent measurements.'}]);
    assert.deepEqual(calls.map(c=>c.requests.map(r=>r.id)),[[0,1,2,3,4],[1,2,3,4]]);
    assert.equal(calls[1].manuscript['p2#0'],'Entire appendix.');
    assert.deepEqual(calls[1].mentor,calls[0].mentor);
    for(const [i,{repairReason,...r}] of calls[1].requests.entries()){
      assert.deepEqual(r,calls[0].requests[i+1]);
      assert.ok(repairReason.includes(fields[i]));
    }
    assert.deepEqual(hits.map(h=>h.comment),edits.flat());
    assert.equal(coverage.incompleteRequests,undefined);
    assert.equal(coverage.decisions[0].answerAudit[0].auditRetry,undefined);
    assert.match(coverage.decisions[3].answerAudit[0].auditRetry,/impact/);
  });

  it('repairs missing and duplicate IDs, invalid statuses and availability without accepting unknown IDs',async()=>{
    const batches=[];
    const rows=Array.from({length:5},(_,i)=>({id:10+i,request:'Explain method '+i+'.'}));
    const result=await auditWholeComments(async(_, {requests})=>{
      batches.push(requests.map(r=>r.id));
      const [a,b,c,d,e]=requests.map(reply);
      if(batches.length>1)return requests.map(reply);
      return [a,b,b,{...c,status:'retain'},{...d,availability:null},{...e,id:'14'},null];
    },manuscript,rows,{}, {recover:true});
    assert.deepEqual(batches,[[10,11,12,13,14],[11,12,13,14]]);
    assert.equal(result.size,5);
    assert.ok(rows.every(r=>result.get(r.id).verified));
  });

  it('keeps one sibling and displays the other for manual inspection without trusting invalid model metadata',async()=>{
    const calls=[];
    const model=reviewer(({requests})=>{
      calls.push(requests.map(r=>r.id));
      return requests.map(r=>r.id?{...reply(r),gap:'',verified:true,ref:'p1#0',quote:text,
        residual:'Fabricated fallback.'}:{...reply(r),request:'Spoof',quoteParts:'spoof',auditError:'spoof'});
    },[actions]);
    const {hits,coverage}=await reviewManuscript(pages,[],model);
    assert.deepEqual(calls,[[0,1],[1]]);
    assert.deepEqual(hits.map(h=>h.comment),[actions[0]]);
    assert.equal(coverage.incompleteRequests,1);
    const [kept,failed]=coverage.decisions[0].answerAudit;
    assert.equal(kept.request,actions[0]);
    assert.equal(kept.auditError,undefined);
    assert.equal(failed.status,'unverified');
    assert.equal(failed.verified,false);
    assert.equal(failed.ref,null);
    assert.equal(failed.quote,undefined);
    assert.equal(failed.residual,undefined);
    assert.doesNotMatch(JSON.stringify(coverage),/Fabricated fallback/);
    const {unverifiedDecisions}=await import('../../viewer/pdf-review.js');
    const pending=unverifiedDecisions(coverage);
    assert.deepEqual(pending.map(r=>r.issue),[actions[1]]);
    assert.equal(pending[0].anchor,'p1#0');
    assert.match(pending[0].auditError,/gap/);
  });

  it('isolates a timed out repair without exposing provider text, but propagates an initial service failure',async()=>{
    const model=reviewer(({requests})=>{
      if(requests[0].repairReason)throw Object.assign(Error('private provider payload'),{code:'TIMEOUT'});
      return requests.map(r=>r.id?{...reply(r),impact:''}:reply(r));
    });
    const {hits,coverage}=await reviewManuscript(pages,[],model);
    assert.deepEqual(hits.map(h=>h.comment),[actions[0]]);
    assert.deepEqual(coverage.unverifiedCandidates,[1]);
    assert.match(coverage.decisions[1].reason,/timeout/);
    assert.doesNotMatch(JSON.stringify(coverage),/private provider payload/);
    await assert.rejects(reviewManuscript(pages,[],reviewer(()=>{throw Error('Service offline');})),/Service offline/);
  });

  it('prevents the PDF editor from restoring a missing sibling and rechecks an independent method lead',async()=>{
    const first=reviewer(({requests})=>requests.map(r=>r.id?{...reply(r),impact:null}:reply(r)),[actions]);
    const methodCalls=[];
    const model=async({prompt})=>{
      const {opinions,requests}=input(prompt);
      if(prompt.startsWith('Independently'))return '[]';
      if(prompt.startsWith('Check only')){
        assert.deepEqual(opinions[0].clauses.map(c=>c.text),[actions[0]]);
        return JSON.stringify(opinions.map(o=>({id:o.id,keep:[0],reason:'Unreported.'})));
      }
      if(opinions)return JSON.stringify(opinions.map(o=>({id:o.id,status:'keep',availability:'unknown',
        answer:'Test reported.',action:o.question?'Define the denominator.':actions.join(' '),
        impact:'Interpretation.',ref:'p1#0',quote:'The controller'})));
      if(requests?.[0].request==='Define the denominator.'){
        methodCalls.push(requests.map(r=>r.id));
        return JSON.stringify(requests.map(r=>({...reply(r),answer:r.repairReason?'Only a percentage is given.':''})));
      }
      return first({prompt});
    };
    const pageText=text+' The relative error was 8%.';
    const {hits,coverage}=await reviewManuscript([{pageNumber:1,textBlocks:[{text:pageText}]}],[],model,{pageText:[pageText]});
    assert.deepEqual(methodCalls,[[1],[1]]);
    assert.deepEqual(hits.map(h=>h.comment),[actions[0],'Define the denominator.']);
    assert.equal(coverage.incompleteRequests,1);
  });

  it('applies the same answer and manuscript checks after repair, including a retracted request and an untraceable quote',async()=>{
    const requests=actions.map((request,id)=>({id,request}));
    const result=await auditWholeComments(async(_, {requests:batch})=>{
      if(!batch[0].repairReason)return batch.map(r=>({...reply(r),impact:''}));
      return [{...reply(batch[0]),availability:'known',impact:'',residual:''},
        {...reply(batch[1]),quote:'This quotation was invented.',verified:true}];
    },manuscript,requests,{}, {recover:true});
    assert.equal(result.get(0).status,'answered');
    assert.equal(result.get(1).verified,false);
  });

  it('marks incomplete first reviews explicitly and protects previous AI and manual notes on an empty retry',async()=>{
    const dir=tmpDir('whole-comment');
    try {
      const ws=ReviewWorkspace.open(dir,{seed:true});
      const paper=ws.ensureSeeded().find(p=>p.status==='todo');
      ws.update(paper.id,p=>{p.pages=pages;p.pageCount=1;});
      const store={dir,allNodes:()=>[],proposals:new Map()};
      const broken=reviewer(({requests})=>requests.map(r=>({...reply(r),residual:null})),[[actions[0]]]);
      const {viewerRoutes}=await import('../../dsh/viewer-routes.mjs');
      const route=viewerRoutes(store,{},undefined,{callLlm:broken}).find(r=>r.path==='/advisor-memory/paper/auto-review');
      const req=Object.assign(Readable.from([JSON.stringify({id:paper.id})]),{
        method:'POST',url:route.path,headers:{'content-type':'application/json','sec-fetch-site':'same-origin'}});
      const res={statusCode:200,setHeader(){},end(data){this.body=JSON.parse(data);}};
      await route.handler(req,res);
      assert.equal(res.statusCode,200);
      const pending=res.body;
      assert.equal(pending.status,'waiting_for_check');
      assert.equal(pending.annotations.length,0);
      assert.equal(pending.reviewCoverage.incompleteRequests,1);
      assert.deepEqual(pending.reviewCoverage.unverifiedCandidates,[0]);
      const {unverifiedDecisions}=await import('../../viewer/pdf-review.js');
      assert.equal(unverifiedDecisions(pending.reviewCoverage).length,1);
      await ws.runAutoReview(paper.id,{store,force:true,callLlm:reviewer(({requests})=>requests.map(reply))});
      const good=ws.update(paper.id,p=>p.annotations.push({id:'manual',source:'manual',text:'Saved note.'}));
      assert.equal(good.annotations.length,3);
      await assert.rejects(ws.runAutoReview(paper.id,{store,force:true,callLlm:broken}),/Previous annotations were preserved/);
      assert.deepEqual(ws.get(paper.id),good);
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
  });
});
