'use strict';
// Local transport/coverage check on the original gripper PDF extraction.
// Deliberately synthetic replies. Never call a provider or save annotations.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {reviewManuscript}=require('../src/global_review');

async function replay(file){
  const {paper}=JSON.parse(fs.readFileSync(file,'utf8'));
  const {pages}=paper;
  const manuscript=Object.fromEntries(pages.flatMap(p=>p.textBlocks.map((b,i)=>
    ['p'+p.pageNumber+'#'+i,b.text])).filter(([,t])=>t?.trim()));
  const refs=Object.keys(manuscript);
  const stages=[
    ['opening','p2#3','W02','p1#10','p3#24'],
    ['related','p2#14','W03','p2#14','p8#65'],
    ['contribution','p3#1','W06','p3#1','p11#23']
  ];
  const calls=[];
  const noScience=async()=>'[]';
  const baseline=await reviewManuscript(pages,[],Object.assign(noScience,{writingReview:false}));
  const current=await reviewManuscript(pages,[],Object.assign(async req=>{
    if(!req.stage?.startsWith('writing-'))return '[]';
    const body=JSON.parse(req.prompt.slice(req.prompt.lastIndexOf('\n')+1));
    calls.push({stage:req.stage,images:req.images,body});
    if(req.stage==='writing-first-read'){
      const [section,,ruleId,anchor]=stages[calls.length-1];
      return JSON.stringify({understanding:'Fixture '+section,questions:[
        {ruleId,anchor,quote:manuscript[anchor],issue:'Fixture '+ruleId,expectation:'Fixture'}
      ]});
    }
    return JSON.stringify(stages.map((s,id)=>({
      id,status:id===1?'resolved':'keep',reason:'Fixture',comment:'Fixture '+id,impact:'Fixture',
      severity:'SHOULD_RAISE',evidence:[{ref:s[4],quote:manuscript[s[4]]}]
    })));
  },{writingSeparation:false}));
  assert.deepEqual(calls.map(c=>c.stage),[...stages.map(()=>'writing-first-read'),'writing-review']);
  let start=0;
  const checkpoints=stages.map(([name,end],i)=>{
    const {body,images}=calls[i];
    const until=refs.indexOf(end)+1;
    assert.equal(body.section,name);
    assert.ok(until>start);
    assert.deepEqual(images,[]);
    assert.deepEqual(body.added,refs.slice(start,until));
    assert.deepEqual(body.manuscript,Object.fromEntries(Object.entries(manuscript).slice(0,until)));
    assert.equal(body.prior.length,i);
    start=until;
    return {name,end,added:body.added.length,visible:until};
  });
  assert.deepEqual(calls.at(-1).body.manuscript,manuscript);
  assert.deepEqual(current.hits.filter(h=>!h.writingRuleId),baseline.hits);
  assert.deepEqual(current.hits.filter(h=>h.writingRuleId).map(h=>h.refs),
    [stages[0],stages[2]].map(s=>[s[3],s[4]]));
  assert.deepEqual(current.coverage.writingReview.decisions.map(d=>d.status),['keep','resolved','keep']);
  console.log(JSON.stringify({mode:'synthetic replies, offline',pages:pages.length,blocks:refs.length,
    checkpoints,unchangedLocalFindings:baseline.hits.length},null,2));
}
if(process.argv.length!==3)throw Error('Usage: node engine/tools/replay_gripper_writing.js <edition8.json>');
replay(process.argv[2]).catch(e=>{
  console.error('Gripper writing replay failed. Check the original extraction and stage boundaries.',e.code||'');
  process.exitCode=1;
});
