'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {reviewManuscript:review}=require('../src/global_review');
// Pin the pre-separation transport contract exercised by this suite.
const reviewManuscript=(pages,cards,call,...args)=>review(pages,cards,Object.assign(call,{writingSeparation:false}),...args);
const {writingRule,writingMemory}=require('../src/writing_memory');
const {ReviewWorkspace}=require('../src/review_workspace');
const {MemoryEngine}=require('../src/engine');
const {reviewCards}=require('../src/retrieve');
const {summarize}=require('../tools/writing_feedback');

const page=texts=>({pageNumber:1,textBlocks:texts.map(text=>({text,x:.1,y:.1,w:.8,h:.04}))});
const texts=['An archival study','1 Introduction','We compare two libraries.',
  '1.1 Related Work','Earlier surveys counted only physical loans.',
  'Contributions','We measure hidden demand.','2 Methods','We log online reservations as well as physical loans.'];
const pages=[page(texts)];
const input=p=>JSON.parse(p.slice(p.lastIndexOf('\n')+1));
const lead={ruleId:'W04',anchor:'p1#2',quote:texts[2],issue:'Why do the sites need comparison?',expectation:'Identify the missing population.'};
const keep={id:0,status:'keep',reason:'The basis for comparing sites is buried in the measurement protocol.',
  evidence:[{ref:'p1#8',quote:'online reservations'}],impact:'The object of the comparison changes.',
  comment:'Explain how online reservations change the population being compared.',severity:'SHOULD_RAISE'};
function mock({first=(d)=>d.section==='opening'?[lead]:[],final=()=>[keep],science=()=>[],log=[]}={}){
  return Object.assign(async req=>{
    log.push(req);
    const data=input(req.prompt);
    if(req.stage==='writing-first-read')
      return JSON.stringify({understanding:'Read '+data.section,questions:first(data)});
    if(req.stage==='writing-review')return JSON.stringify(final(data));
    return JSON.stringify(science(data));
  },{writingSeparation:false});
}
describe('Sequential reading and shared writing memory',()=>{
  it('loads eight general rules and attributed revision summaries without installing a personal graph',()=>{
    const m=writingMemory([]);
    assert.equal(m.rules.length,8);
    assert.equal(m.personal.length,0);
    assert.deepEqual(m.coaching.map(x=>x.ruleId),['W07','W08']);
    assert.ok(m.coaching.every(x=>writingRule(x.ruleId)&&x.source&&x.credit&&x.section&&x.license&&x.application));
    assert.throws(()=>{m.rules[0].example.after='Replaced';},TypeError);
    assert.equal(m.revisions.length,5);
    assert.equal(new Set(m.revisions.map(r=>r.id)).size,m.revisions.length);
    for(const rule of m.rules){
      assert.ok(rule.content&&rule.trigger&&rule.pass&&rule.example.before&&rule.example.after);
      assert.notEqual(rule.example.before,rule.example.after);
      assert.ok(m.revisions.some(r=>r.rules.includes(rule.id)));
    }
    for(const r of m.revisions){
      assert.ok(r.credit && r.license && r.change && r.request && r.before);
      assert.ok(r.rules.every(id=>writingRule(id)));
      assert.match(r.review,/^10\.5256\/f1000research\./);
      assert.ok(r.versions[0]<r.versions[1]);
      assert.equal(r.verdict,undefined);
    }
  });

  it('isolates prefixes from future blocks, full layout, memory, model verdicts and image calls',async()=>{
    const log=[];
    const cards=[{criterion:{id:'mentor',status:'active',writingRuleId:'W04',content:'PERSONAL_NOTE',severity:'SHOULD_RAISE'},
      evidence:[{relation:'TRIGGERS_BLOCK',node:{nodeType:'episode',manuscriptExcerpt:'OLD_PRIVATE_DRAFT',reviewComment:'mentor reply'}}]}];
    const {hits,coverage}=await reviewManuscript(pages,[...cards,...cards],mock({log}),{pageText:['FULL_LAYOUT']},[{content:'MENTOR_STANCE'}]);
    const reading=log.slice(0,3);
    assert.deepEqual(reading.map(c=>c.stage),Array(3).fill('writing-first-read'));
    for(const [i,{prompt,images}] of reading.entries()){
      const d=input(prompt), visible=texts.slice(0,[3,5,7][i]);
      assert.deepEqual(Object.values(d.manuscript),visible);
      assert.deepEqual(images,[]);
      assert.deepEqual(d.focus,['W04']);
      assert.equal(d.reportedCoaching.length,2);
      assert.equal(d.prior.length,i);
      assert.doesNotMatch(prompt,/FULL_LAYOUT|MENTOR_STANCE|PERSONAL_NOTE|OLD_PRIVATE_DRAFT|online reservations/);
      for(const t of texts.slice(visible.length))assert.ok(!prompt.includes(t));
    }
    const last=input(log.at(-1).prompt);
    assert.deepEqual(Object.values(last.manuscript),texts);
    assert.equal(last.mentorCriteria[0].cases[0].excerpt,'OLD_PRIVATE_DRAFT');
    assert.equal(last.publicRevisionSummaries.length,5);
    assert.equal(coverage.writingReview.personalRules,1);
    assert.equal(coverage.writingReview.status,'complete');
    assert.equal(coverage.writingReview.stages[0].understanding,'Read opening');
    assert.equal(hits[0].anchor,'p1#2');
    assert.deepEqual(hits[0].refs,['p1#2','p1#8']);
    assert.equal(hits[0].severity,'SHOULD_RAISE');
    assert.equal(hits[0].category,'writing');
    assert.equal(coverage.decisions.at(-1).source,'writing');
  });

  it('allows a naturally deferred question to close and a rewritten opening to pass without a quota',async()=>{
    const good=await reviewManuscript(pages,[],mock({final:()=>[{...keep,status:'resolved',reason:'The next section answers the implementation question.'}]}));
    assert.equal(good.hits.length,0);
    assert.equal(good.coverage.writingReview.decisions[0].status,'resolved');
    const log=[];
    const updated=await reviewManuscript([page(texts.map((t,i)=>i===2?keep.comment:t))],[],
      mock({log,first:d=>d.manuscript['p1#2']===keep.comment?[]:[lead]}));
    assert.equal(updated.hits.length,0);
    assert.ok(!log.some(c=>c.stage==='writing-review'));
    assert.equal(updated.coverage.writingReview.status,'complete');
  });

  it('retains full paragraphs and hides future content in a format retry',async()=>{
    const long='前文内容。'.repeat(6000);
    const m=[page(['标题','引言',long,'研究方法','后文答案'])];
    const calls=[];
    const review=await reviewManuscript(m,[],async({stage,prompt})=>{
      if(stage!=='writing-first-read')return '[]';
      calls.push(prompt);
      return calls.length===1?'invalid':'```json\n{"understanding":"已说明目的","questions":[]}\n```';
    });
    assert.equal(calls.length,2);
    assert.ok(calls.every(p=>p.includes(long)&&!p.includes('后文答案')));
    assert.equal(review.coverage.writingReview.status,'complete');
  });

  it('does not publish fabricated evidence, duplicate IDs, phantom duplicates or writing blockers',async()=>{
    for(const answers of [[],[keep,keep],[{...keep,duplicateOf:'question:9',status:'duplicate'}],
      [{...keep,severity:'MUST_BLOCK'}],[{...keep,evidence:[{ref:'p1#2',quote:'online reservations'}]}]]){
      const {hits,coverage}=await reviewManuscript(pages,[],mock({final:()=>answers}));
      assert.equal(hits.length,0);
      assert.equal(coverage.writingReview.status,'partial');
      assert.equal(coverage.writingReview.decisions[0].status,'unverified');
      assert.equal(coverage.writingReview.decisions[0].comment,undefined);
    }
    const result=await reviewManuscript(pages,[],mock({first:()=>[{...lead,anchor:'p1#8',quote:texts[8]}]}));
    assert.equal(result.hits.length,0);
    assert.equal(result.coverage.writingReview.status,'partial');
  });

  it('keeps valid siblings, deduplicates edits, and lets no writing verdict delete a local science or submission finding',async()=>{
    const paper=[page([...texts,'Funding To be confirmed by the authors.'])];
    const {hits,coverage}=await reviewManuscript(paper,[],mock({
      first:d=>d.section==='opening'?[lead,...['W02','W03','W05'].map(ruleId=>({...lead,ruleId}))]:[],
      final:()=>[keep,{...keep,id:1},{...keep,id:2,status:'duplicate',duplicateOf:'existing:0'},{...keep,id:3,evidence:[]}]
    }));
    assert.deepEqual(hits.map(h=>h.category),['submission','writing']);
    assert.deepEqual(coverage.writingReview.decisions.map(d=>d.status),['keep','duplicate','duplicate','unverified']);
    assert.equal(coverage.decisions[0].status,'keep');
  });

  it('keeps scientific review available on failure, opt-out or unclear paper structure',async()=>{
    const paper=[page([...texts,'Funding To be confirmed by the authors.'])];
    for(const failed of ['writing-first-read','writing-review']){
      const normal=mock();
      const {coverage,hits}=await reviewManuscript(paper,[],async req=>{
        if(req.stage===failed)throw Error('confidential body');
        return normal(req);
      });
      assert.deepEqual(hits.map(h=>h.category),['submission']);
      assert.ok(['failed','partial'].includes(coverage.writingReview.status));
      assert.doesNotMatch(JSON.stringify(coverage),/confidential body/);
    }
    const log=[],model=mock({log}); model.writingReview=false;
    assert.equal((await reviewManuscript(pages,[],model)).coverage.writingReview,undefined);
    assert.equal((await reviewManuscript([page(['plain prose'])],[],mock({log}))).coverage.writingReview.status,'skipped');
    assert.ok(!log.some(c=>c.stage?.startsWith('writing')));
  });

  it('keeps a verified writing edit if the unrelated scientific quote fails, with a separate warning',async()=>{
    const science=({candidates,invalid})=>invalid?[]:candidates?[{
      id:0,status:'keep',anchor:'p1#8',quote:'Untraceable quote',refs:['p1#8'],
      reason:'Scientific question.',gap:'Missing denominator.',consequence:'Unknown.',action:'Specify the denominator.'
    }]:[{anchor:'p1#8',issue:'Denominator'}];
    const {hits,coverage}=await reviewManuscript(pages,[],mock({science}));
    assert.deepEqual(hits.map(h=>h.category),['writing']);
    assert.match(coverage.scienceWarning,/scientific/);
    assert.deepEqual(coverage.unverifiedCandidates,[0]);
  });

  it('distinguishes unreadable front matter from unreadable later pages and withholds unsupported comments',async()=>{
    const log=[];
    const result=await reviewManuscript([...pages,{pageNumber:2,textBlocks:[]}],[],mock({log}));
    assert.equal(result.coverage.writingReview.status,'partial');
    assert.equal(result.coverage.writingReview.decisions[0].status,'unverified');
    assert.equal(result.hits.length,0);
    assert.equal(log.filter(c=>c.stage==='writing-first-read').length,3);
    assert.ok(!log.some(c=>c.stage==='writing-review'));
    const early=await reviewManuscript([page([]),{...pages[0],pageNumber:2}],[],mock());
    assert.equal(early.coverage.writingReview.status,'skipped');
  });

  it('round-trips a mentor edit through private approval without replacing the general rule',async()=>{
    const dir=tmpDir('writing-flow');
    try {
      const engine=await MemoryEngine.open({dir}),store=engine.store,ws=ReviewWorkspace.open(dir,{seed:true});
      const id=ws.ensureSeeded().find(p=>p.status==='todo').id;
      ws.update(id,p=>{p.pages=pages;p.pageCount=1;});
      const p=await ws.runAutoReview(id,{store,callLlm:mock()});
      assert.equal(p.annotations[0].writingRuleId,'W04');
      assert.equal(p.annotations[0].excerpt,lead.quote);
      await assert.rejects(ws.runAutoReview(id,{force:true,store,callLlm:mock({final:()=>[]})}),/Previous annotations/);
      ws.saveAnnotations(id,[{...p.annotations[0],status:'accepted',text:'Personal correction.'}]);
      ws.finalizeReview(id,{engine});
      const [proposal]=engine.listProposals();
      assert.equal(proposal.status,'pending');
      assert.equal(proposal.episodes[0].reviewComment,'Personal correction.');
      assert.equal(proposal.episodes[0].excerptVerified,true);
      assert.equal(proposal.draftCriterion.writingRuleId,'W04');
      assert.equal(writingMemory(reviewCards(store).cards).personal.length,0);
      engine.approveProposal(proposal.id);
      const memory=writingMemory(reviewCards(store).cards);
      assert.equal(memory.personal.length,1);
      assert.equal(memory.personal[0].cases[0].comment,'Personal correction.');
      assert.equal(memory.rules.length,8);
      assert.ok(!JSON.stringify(memory.rules).includes('Personal correction.'));
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
  });

  it('learns an explicitly marked missed passage only after approval and counts edits without exporting text',async()=>{
    const dir=tmpDir('manual-writing');
    try{
      const engine=await MemoryEngine.open({dir}),store=engine.store,ws=ReviewWorkspace.open(dir,{seed:true});
      const id=ws.ensureSeeded().find(p=>p.status==='todo').id;
      ws.update(id,p=>{p.pages=pages;p.pageCount=1;});
      const p=await ws.runAutoReview(id,{store,callLlm:mock()});
      const rejected={...p.annotations[0],status:'rejected'};
      const manual={id:'manual',source:'manual',page:1,x:.3,y:.4,status:'saved',excerpt:texts[4],
        text:'Private gap.',writingRuleId:'W03'};
      for(const invalid of [{writingRuleId:'W09'},{excerpt:''},{criterionId:'target'}])
        assert.throws(()=>ws.saveAnnotations(id,[rejected,{...manual,...invalid}]),/writing criterion/);
      ws.saveAnnotations(id,[rejected,manual]);
      ws.finalizeReview(id,{engine});
      const proposals=engine.listProposals();
      assert.equal(proposals.length,1);
      assert.equal(proposals[0].status,'pending');
      assert.equal(proposals[0].draftCriterion.writingRuleId,'W03');
      assert.equal(proposals[0].episodes[0].excerptVerified,true);
      assert.equal(writingMemory(reviewCards(store).cards).personal.length,0);
      engine.approveProposal(proposals[0].id);
      assert.equal(writingMemory(reviewCards(store).cards).personal[0].cases[0].comment,manual.text);
      const accepted={...rejected,status:'accepted'};
      const second={status:'finalized',reviewCoverage:{writingReview:{status:'partial',personalRules:1}},
        annotations:[accepted,{...accepted,text:'Private edit.'},{...manual,writingRuleId:'Private'}]};
      const result=summarize([...ws.ensureSeeded(),second,p]);
      assert.deepEqual(result.generalOnly.totals,{accepted:0,edited:0,rejected:1,manual:1});
      assert.equal(result.generalOnly.papers,1);
      assert.equal(result.generalOnly.rules.W03.manual,1);
      assert.equal(result.personalized.coverage.partial,1);
      assert.deepEqual(result.personalized.totals,{accepted:1,edited:1,rejected:0,manual:0});
      assert.doesNotMatch(JSON.stringify(result),/Private|libraries|online reservations|workspace/);
    }finally{fs.rmSync(dir,{recursive:true,force:true});}
  });

  it('uses isolated DSH calls with opt-out, normal stream completion and timeout protection',async()=>{
    const {resolveConfig}=await import('../../dsh/config.mjs');
    const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
    const caller=(stream,opts={})=>makeIngestLlmCaller({get:name=>name==='llm'?{stream}:{
      currentSelection:()=>({model:'demo',provider:'local',sessionHint:'SESSION_PRIVATE'})}},
      resolveConfig(opts),{manuscriptReview:true}).forReview();
    assert.equal(caller(null,{writingReview:false}).writingReview,false);
    const input={stage:'writing-first-read',prompt:'prefix'};
    const reqs=[];
    const test=caller(async function*(r){
      reqs.push(r);
      yield {type:'text-delta',text:'test'};
    });
    assert.equal(test.writingReview,true);
    await assert.rejects(test(input),{code:'WRITING_STREAM_INCOMPLETE'});
    assert.equal(reqs[0].sessionHint,undefined);
    assert.equal(reqs[0].messages.length,1);
    const slow=caller(async function*(){await new Promise(()=>{});},{taskTimeoutMs:15});
    await assert.rejects(slow(input),/task_timeout/);
  });
});
