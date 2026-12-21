'use strict';
const assert=require('node:assert/strict');
const {reviewFigures}=require('../src/figure_review');
const pages=[
  {pageNumber:1,textBlocks:[{text:'Figure 1.2: Apparatus and data.'}]},
  {pageNumber:2,textBlocks:[{text:'We followed the procedure.'}]},
  {pageNumber:3,textBlocks:[{text:'Fig. 8.4 A different title.'}]}
];
function input(list=pages){
  const manuscript=Object.fromEntries(list.flatMap(page=>page.textBlocks.map((b,i)=>['p'+page.pageNumber+'#'+i,b.text])));
  return {manuscript,pages:list,getImage:async page=>({page,mimeType:'image/png',data:'no-logging-'+page})};
}
const edit={issue:'Two unrelated questions.',evidence:'Panel A is a schematic, B is a survey of alternatives.',
  groups:['A','B'],action:'Move B to the discussion.',impact:'Make the comparison easier to find.'};
const lettering={issue:'Faint callouts.',evidence:'In panel A the signal names are much smaller than the caption.',
  action:'Enlarge the signal names in A.',impact:'Readers can trace signal flow.'};
function observed(page){
  return {anchor:'p'+page+'#0',label:page===1?'Fig. 1.2':'Figure 8.4',role:'Define the subsystem.',detail:'Diagram and survey.',
    signature:'Red arrows linking two stacked squares to a triangle on the right.',region:'Top left',
    panels:[{label:'(A)',detail:'Connection diagram.',role:'Identify components.'},
      {label:'(B)',detail:'A survey chart.',role:'Place the system among competitors.'}],
    layout:edit,readability:lettering};
}
const reuse={verdict:'reuse',firstDetail:'Red arrows between squares and a triangle.',secondDetail:'Same outlines and arrow positions.',
  issue:'The schematic repeats.',action:'Cross-reference the earlier schematic and label changes.',impact:'Clarifies what is new.'};

describe('Visual organization and cross-section artwork checks',()=>{
  it('checks scientific grouping and reuse on both images while ignoring unsolicited lettering edits',async()=>{
    const calls=[];
    const callLlm=async({stage,peer,prompt,images})=>{
      calls.push(stage);assert.equal(peer,true);
      const requests=prompt.replace('Do not propose layout changes for aesthetic consistency or readability alone.','');
      assert.doesNotMatch(requests,/readability|font size|lettering|resolution|Faint callouts/iu);
      if(stage==='figure-read'){
        assert.equal(images.length,1);
        assert.match(prompt,/independent questions/);
        const p=images[0].page;
        const row=observed(p);
        return JSON.stringify([p===1?row:{...row,layout:null,readability:null}]);
      }
      if(stage==='figure-index'){
        assert.equal(images.length,0);
        assert.ok(prompt.includes('Red arrows'));
        return JSON.stringify([{first:'p3#0',second:'p1#0'},{first:'p1#0',second:'p3#0'}]);
      }
      assert.equal(stage,'figure-compare');
      assert.match(prompt,/both contexts/);
      assert.deepEqual(images.map(i=>i.page),[1,3]);
      return JSON.stringify(reuse);
    };
    const {candidates,audit}=await reviewFigures({...input(),callLlm});
    assert.deepEqual(calls,['figure-read','figure-read','figure-index','figure-compare']);
    assert.deepEqual(audit.pages.map(p=>p.status),['reviewed','no-caption','reviewed']);
    assert.equal(audit.status,'complete');
    assert.equal(audit.observations.length,2);
    assert.deepEqual(candidates.map(c=>c.purpose),['figure-layout','figure-duplication']);
    const [a,c]=candidates;
    assert.equal(a.quote,pages[0].textBlocks[0].text);
    assert.equal(a.visualEvidence[0].detail,edit.evidence);
    assert.doesNotMatch(JSON.stringify({audit,candidates}),/Faint callouts|Enlarge the signal/);
    assert.equal(c.anchor,'p3#0');assert.deepEqual(c.refs,['p3#0','p1#0']);
    assert.deepEqual(c.visualEvidence.map(v=>v.page),[1,3]);
    assert(!JSON.stringify({candidates,audit}).includes('no-logging'));
  });

  it('never substitutes matching terminology, a text index result or a missing second page for confirmed reuse',async()=>{
    for(const verdict of ['distinct','uncertain','fail']){
      const callLlm=async({stage,images})=>{
        if(stage==='figure-read')return JSON.stringify([{...observed(images[0].page),layout:null,readability:null}]);
        if(stage==='figure-index')return '[{"first":"p1#0","second":"p3#0"}]';
        if(verdict==='fail')throw Error('private body');
        return JSON.stringify({...reuse,verdict});
      };
      const {candidates,audit}=await reviewFigures({...input(),callLlm});
      assert.equal(candidates.length,0);
      assert.equal(audit.pairs[0].status,verdict==='fail'?'failed':verdict);
      assert(!JSON.stringify(audit).includes('private body'));
    }
  });

  it('rejects lookalike chapter labels, foreign pages, invented panels and missing pixel evidence',async()=>{
    for(const overrides of [{label:'Figure 1.20'},{anchor:'p3#0'},{anchor:'p1#2'},
      {layout:{...edit,groups:['B','C']},readability:{...lettering,evidence:''}},
      {layout:{...edit,groups:['A','(A)']},readability:null}]){
      const data=input(pages.slice(0,1));
      const {candidates,audit}=await reviewFigures({...data,callLlm:async()=>JSON.stringify([{...observed(1),...overrides}])});
      assert.equal(candidates.length,0);assert.equal(audit.status,'partial');
    }
  });

  it('supports printed algorithms and Chinese graphics, strict opt-out, provider failures and bounded concurrency',async()=>{
    const list=['Algorithm 1: An algorithm.','图 1.1 示意图','Scheme 2: A process.','示意图 3 一项研究','表 2 结果'].map((text,i)=>({
      pageNumber:i+1,textBlocks:[{text}]
    }));
    const data=input(list);
    let calls=0,running=0,peak=0;
    const callLlm=async({images})=>{
      calls++;
      if(!images.length)return '[]';
      running++;peak=Math.max(peak,running);
      await new Promise(resolve=>setTimeout(resolve,5));
      running--;
      const page=images[0].page;
      if(page===3)throw Error('PEER_REVIEW_TIMEOUT');
      const label=list[page-1].textBlocks[0].text;
      return JSON.stringify([{...observed(page),label,layout:null}]);
    };
    callLlm.visualReview=false;
    assert.equal((await reviewFigures({...data,callLlm})).audit.status,'skipped');assert.equal(calls,0);
    callLlm.visualReview=true;
    const {audit,candidates}=await reviewFigures({...data,callLlm});
    assert.equal(peak,3);
    assert.equal(audit.status,'partial');assert.equal(audit.pages[2].error,'timeout');
    assert.deepEqual(candidates,[]);
    assert.deepEqual(audit.observations.map(c=>c.anchor),['p1#0','p2#0','p4#0','p5#0']);
  });
});
