'use strict';
const assert=require('node:assert/strict');
const {withFocus}=require('../src/review_focus');
const {applyBudget}=require('../src/candidate_budget');

describe('Review focus and manuscript links',()=>{
  it('passes the selected per-run focus to discovery but not verification or later reviews',async()=>{
    const {reviewJobs}=await import('../../dsh/review-jobs.mjs');
    const caller=Object.assign(async r=>r.prompt,{peerModel:'peer'});
    const jobs=reviewJobs({async runAutoReview(id,{reviewFocus,job}){
      const read=withFocus(job.track(caller),reviewFocus);
      assert.equal(read.peerModel,'peer');
      const ask=stage=>read({stage,prompt:'Visible text only'});
      return Promise.all(['writing-first-read','independent-reader','discovery','writing-proof','revision-benefit'].map(ask));
    }},{});
    for(const reviewFocus of [-2,-1,1,2,0]){
      const {job,done}=jobs.start({id:'p',reviewFocus});
      const result=await done;
      assert.equal(job.snapshot().reviewFocus,reviewFocus);
      for(const prompt of result.slice(0,3)){
        if(reviewFocus)assert.match(prompt,reviewFocus<0?/introduction/:/scientific case/);
        else assert.equal(prompt,'Visible text only');
      }
      assert.deepEqual(result.slice(3),['Visible text only','Visible text only']);
    }
    for(const reviewFocus of [3,null,0.5,'-1'])assert.throws(()=>jobs.start({id:'p',reviewFocus}));
  });
  it('changes the bounded 12 while protecting blockers, preserving all deferred items and matching native order',()=>{
    function pick(reviewFocus,rust){
      const pages=Array.from({length:32},(_,i)=>({pageNumber:i+1,textBlocks:[{text:'Quote '+i}]}));
      const annotations=pages.map(({pageNumber:page},i)=>{
        const text='Question '+i;
        return {id:'n'+i,source:'ai',status:'pending',category:i%2?'writing':'science',
          severity:i===0?'MUST_BLOCK':'SHOULD_RAISE',valueReviewId:i,
          page,evidenceRefs:['p'+page+'#0'],text,originalAiText:text};
      });
      const p={id:'p',pages,annotations},coverage={};
      applyBudget(p,coverage,12,rust,[],reviewFocus);
      assert.equal(p.annotations.length,12);
      assert.ok(p.annotations.some(a=>a.id==='n0'));
      assert.equal(new Set([...p.annotations,...p.candidateReserve].map(a=>a.id)).size,32);
      return p.annotations.map(a=>a.id);
    }
    assert.deepEqual(pick(0,false),pick(undefined,false));
    for(const mode of [-2,-1,0,1,2])assert.deepEqual(pick(mode,false),pick(mode,true));
    assert.ok(pick(-2,false).filter(id=>Number(id.slice(1))%2).length>pick(2,false).filter(id=>Number(id.slice(1))%2).length);
  });
  it('finds the primary quote even if a cross-page reference comes first, independent of approval',async()=>{
    const {sourceRef,reviewSession}=await import('../../viewer/pdf-review.js');
    const pages=[{pageNumber:1,textBlocks:[{text:'first',y:0}]},
      {pageNumber:2,textBlocks:[{text:'other',y:.3},{text:'actual\nquote',y:.51}]}];
    const note={id:'a',page:2,y:.52,source:'ai',excerpt:'actual quote',status:'pending',evidenceRefs:['p1#0','p2#0','p2#1']};
    assert.equal(sourceRef(note,pages),'p2#1');
    assert.equal(sourceRef({...note,page:3},pages),undefined);
    assert.equal(reviewSession({annotations:[note]}).visible(note),false);
  });
});
