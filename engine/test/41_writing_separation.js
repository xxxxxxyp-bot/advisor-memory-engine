'use strict';
const assert=require('node:assert/strict');
const {reviewManuscript}=require('../src/global_review');
const page=texts=>({pageNumber:1,textBlocks:texts.map(text=>({text}))});
const texts=['Planning in a reservoir','1 Introduction','We use a shared representation for estimation and planning.',
  'Related work','Alternative plans are compared as complete systems.',
  'Contributions','We give a conditional analysis of the new schedule.',
  '2 Methods','The observer reads the measured level and its rate to infer net inflow.',
  'The planner adjusts the target water level.', 'Funding To be confirmed by the authors.'];
const first={ruleId:'W05',detailId:'W05.4',anchor:'p1#2',quote:'a shared representation',
  issue:'Which quantities are observations and which are targets?',expectation:'Name how each stage uses the representation.'};
const deferred={ruleId:'W06',detailId:'W06.4',anchor:'p1#6',quote:'conditional analysis',
  issue:'Is a proof required here?',expectation:'Check whether its purpose is clear.'};
const bridge={id:0,verdict:'bridge',kind:'interface',reason:'Both directions are plausible at this point.',refs:['p1#2'],releaseId:'R05'};
const allow={id:1,verdict:'allow',kind:'derivation',reason:'The result and its scope are already identified.',refs:['p1#6'],releaseId:'R06'};
const evidence=[{ref:'p1#8',quote:'measured level and its rate'},{ref:'p1#9',quote:'target water level'}];
const fact={id:0,status:'supported',reason:'The two roles are documented in Methods.',evidence,
  comment:'Explain that the observer reads the level and rate to infer inflow while the planner sets a target level.',
  impact:'Readers could confuse a setpoint with a measurement.',severity:'SHOULD_RAISE'};
const cards=[{criterion:{id:'private',writingRuleId:'W05',status:'active',content:'MENTOR_PRIVATE',severity:'SHOULD_RAISE'},
  evidence:[{relation:'SATISFIES_PASS',node:{nodeType:'episode',manuscriptExcerpt:'PRIVATE_EXCERPT',reviewComment:'Private.'}}]}];
const decode=req=>JSON.parse(req.prompt.split('\n').at(-1));
async function run({brokenFacts=false,questions=[first,deferred],review=[bridge,allow],facts=[fact],peer=false,outline=[],log=[],personal=[],pages=[page(texts)],fail='',modify={}}={}){
  const model=Object.assign(async req=>{
    log.push(req);
    if(req.stage===fail)throw Error('private fault');
    if(!req.stage?.startsWith('writing-'))return '[]';
    const d=decode(req);
    if(req.stage==='writing-first-read')return JSON.stringify({understanding:'Read '+d.section,
      questions:questions.filter(q=>d.added.includes(q.anchor))});
    if(req.stage==='writing-outline')return JSON.stringify({understanding:'Independent.',questions:outline});
    if(req.stage==='writing-reader')return JSON.stringify(typeof review==='function'?review(d):review);
    if(req.stage==='writing-facts'&&brokenFacts){
      brokenFacts=false;
      return '[{"id":0,"status":"supported","reason":"unfinished';
    }
    if(req.stage==='writing-facts')return JSON.stringify(facts.map(f=>({
      id:f.id,status:f.status,reason:f.reason,sourceRefs:f.evidence.map(e=>e.ref)
    })));
    if(req.stage==='writing-edit')return JSON.stringify(facts.map(f=>({...f,refs:f.evidence.map(e=>e.ref)})));
    return '[]';
  },{model:'main',peerModel:peer?'second':'',writingGuard:false,...modify});
  const out=await reviewManuscript(pages,personal,model);
  return {...out,a:out.coverage.writingReview,writing:out.hits.filter(h=>h.writingRuleId)};
}
describe('Edition 11 local reading and independent evidence',()=>{
  it('counts a single repair of an incomplete facts response and still requires independent evidence',async()=>{
    const {a,writing}=await run({brokenFacts:true});
    assert.equal(a.workflow.fullTextPasses,2);
    assert.equal(a.workflow.checked,1);
    assert.equal(writing.length,1);
    const bad=await run({brokenFacts:true,facts:[{...fact,status:'uncertain'}]});
    assert.equal(bad.writing.length,0);
    assert.equal(bad.a.workflow.fullTextPasses,2);
  });
  it('seals the opening, distributes teaching material and uses exactly one full manuscript for unresolved writing issues',async()=>{
    const log=[];
    const {a,writing}=await run({peer:true,log,personal:cards});
    const stages=log.filter(r=>r.stage?.startsWith('writing-'));
    const early=stages.filter(r=>!['writing-edit','writing-facts'].includes(r.stage));
    assert.equal(stages.length,7);
    assert.equal(early.length,5);
    for(const r of early){
      assert.doesNotMatch(r.prompt,/MENTOR_PRIVATE|PRIVATE_EXCERPT|infer net inflow|Funding To/);
      assert.deepEqual(r.images,[]);
    }
    const reads=early.filter(r=>r.stage==='writing-first-read').map(decode);
    assert.deepEqual(reads.map(r=>Object.values(r.manuscript)),[3,5,7].map(n=>texts.slice(0,n)));
    assert.equal(reads.flatMap(r=>r.l0).length,32);
    assert.equal(new Set(reads.flatMap(r=>r.l0.map(t=>t.id))).size,32);
    assert.equal(a.layers.release.length,8);
    const independent=early.find(r=>r.peer);
    assert.ok(independent);
    assert.ok(!independent.prompt.includes(first.issue));
    assert.deepEqual(Object.values(decode(early.at(-1)).opening),texts.slice(0,7));
    const edit=decode(stages.at(-1));
    assert.equal(edit.manuscript,undefined);
    assert.deepEqual(Object.values(edit.items[0].passages),texts.slice(8,10));
    assert.doesNotMatch(stages.at(-1).prompt,/MENTOR_PRIVATE|PRIVATE_EXCERPT|Funding To/);
    const full=decode(stages.find(r=>r.stage==='writing-facts'));
    assert.deepEqual(Object.values(full.manuscript),texts);
    assert.deepEqual(full.items.map(r=>r.id),[0]);
    assert.equal(full.mentorCriteria[0].cases[0].excerpt,'PRIVATE_EXCERPT');
    assert.equal(a.status,'complete');
    assert.deepEqual(a.workflow,{fullTextPasses:1,checked:1,requested:1,peer:true});
    assert.equal(writing.length,1);
    assert.equal(writing[0].comment,fact.comment);
    assert.deepEqual(writing[0].refs,['p1#2','p1#8','p1#9']);
    const [b,d]=a.decisions;
    assert.ok(Object.isFrozen(b.reader)&&Object.isFrozen(b.reader.refs));
    assert.equal(b.reader.reason,bridge.reason);
    assert.deepEqual(b.fact.refs,['p1#8','p1#9']);
    assert.equal(d.status,'resolved');
    assert.equal(d.reader.releaseId,'R06');
    assert.equal(d.fact,undefined);
  });
  it('allows a justified deferral without requesting the full paper, including a single unsectioned introduction',async()=>{
    const log=[];
    const {a,writing}=await run({log,questions:[first],review:[{...allow,id:0,refs:['p1#2']}],
      pages:[page([texts[0],texts[1],texts[2],texts[7],texts[8]])]});
    assert.equal(a.layers.l0.length,32);
    assert.equal(a.layers.release.length,8);
    assert.equal(a.workflow.fullTextPasses,0);
    assert.equal(writing.length,0);
    assert.equal(a.decisions[0].status,'resolved');
    assert.ok(!log.some(r=>r.stage==='writing-facts'));
  });
  it('does not let a later answer erase an earlier need, manufacture a verdict or approve weak evidence',async()=>{
    for(const f of [{...fact,status:'resolved'},{...fact,status:'contradicted'},{...fact,status:'uncertain'},
      {...fact,evidence:[{ref:'p1#2',quote:first.quote}]},{...fact,evidence:[{ref:'p1#999',quote:'An invented passage.'}]},
      {...fact,comment:'PRIVATE p1#9'},{...fact,severity:'MUST_BLOCK'}]){
      const log=[];
      const {a,hits,writing}=await run({facts:[f],log});
      assert.equal(a.status,'partial');
      assert.equal(a.decisions[0].status,'unverified');
      assert.equal(a.decisions[0].reader.verdict,'bridge');
      assert.equal(a.decisions[1].status,'resolved');
      assert.equal(writing.length,0);
      assert.ok(hits.some(r=>r.category==='submission'));
      assert.equal(log.filter(r=>r.stage==='writing-facts').length,1);
    }
  });
  it('rejects unavailable local references, phantom duplicates and contradictory local decisions',async()=>{
    for(const v of [{...bridge,verdict:'allow',refs:['p1#8']},{...bridge,kind:'derivation'},
      {...bridge,verdict:'duplicate',target:3},{...bridge,verdict:'duplicate',target:0}]){
      const {a,writing}=await run({review:[v,allow]});
      assert.equal(a.decisions[0].status,'unverified');
      assert.equal(a.decisions[1].status,'resolved');
      assert.equal(writing.length,0);
    }
  });
  it('retries only unresolved local ids and protects accepted siblings from unsolicited replacements',async()=>{
    const requests=[];
    const {a,writing}=await run({review:d=>{
      requests.push(d.items.map(i=>i.id));
      return requests.length===1?[bridge]:[{...bridge,verdict:'allow'},allow];
    }});
    assert.deepEqual(requests,[[0,1],[1]]);
    assert.equal(a.decisions[0].status,'keep');
    assert.equal(writing.length,1);
  });
  it('isolates reader and fact failures and skips publication if pages are missing',async()=>{
    for(const fail of ['writing-reader','writing-facts','writing-edit','writing-outline']){
      const {a,hits,writing}=await run({fail,peer:true});
      assert.equal(writing.length,fail==='writing-outline'?1:0);
      assert.ok(hits.some(h=>h.category==='submission'));
      assert.ok(!JSON.stringify(a).includes('private fault'));
    }
    const {a,writing}=await run({pages:[page(texts),{pageNumber:2,textBlocks:[]}]});
    assert.equal(writing.length,0);
    assert.equal(a.status,'partial');
    assert.equal(a.workflow.fullTextPasses,0);
  });
  it('uses the same scientific requests and snapshots all three DSH switches',async()=>{
    const one=[],two=[];
    await run({log:one});
    await run({log:two,modify:{writingReview:false}});
    assert.deepEqual(one.filter(r=>!r.stage?.startsWith('writing-')),two);
    const {resolveConfig}=await import('../../dsh/config.mjs');
    const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
    for(const value of [undefined,false]){
      const f=makeIngestLlmCaller({get:()=>null},resolveConfig({writingSeparation:value}),{manuscriptReview:true}).forReview();
      assert.equal(f.writingSeparation,value!==false);
      assert.equal(f.writingLayers,true);
      assert.equal(f.writingReview,true);
    }
  });
});

describe('Traceable release and publication boundaries',()=>{
  it('uses explicit role and comparison evidence only when it answers the same opening question',()=>{
    const {explicitPass}=require('../src/writing_explicit');
    const q={anchor:'here'};
    const role={...bridge,reason:'The daylight monitor and planner do not distinguish the measured intensity from the target.'};
    const pair='The daylight monitor reads measured intensity to infer the cloud cover. The planner sets a target light level.';
    const ablation='We test whether adding feedback reduces delay compared with a queue without feedback.';
    const comparison={...role,kind:'comparison',releaseId:'R04',reason:'What is the effect of adding feedback to the queue?'};
    assert.ok(explicitPass(q,role,{here:pair}));
    assert.ok(explicitPass(q,comparison,{here:ablation}));
    assert.ok(!explicitPass(q,role,{here:'The planner shares a signal.',later:pair}));
    assert.ok(!explicitPass(q,role,{here:pair+' The signals are inconsistent.'}));
    assert.ok(!explicitPass(q,role,{here:pair.split('.')[0]+'.'}));
    assert.ok(!explicitPass(q,{...role,reason:'The loss omits regularization and dropout.'},{here:pair}));
    assert.ok(!explicitPass(q,comparison,{here:ablation.replace('without feedback','without priority')}));
    assert.ok(!explicitPass(q,{...role,verdict:'duplicate'},{here:pair}));
    assert.ok(explicitPass(q,{...role,reason:'高架水库的水位读数和目标值是否清楚'},{here:'系统根据实测水位推断流量。规划器输出目标水位。'}));
  });
  it('retains the underlying reader judgment when a verified pass also settles a duplicate',async()=>{
    const copy={...first,issue:'The role of the two signals is unclear.'};
    const x=[...texts];
    x[2]+=' The observer uses measured water level to infer demand. The planner sets a target water level.';
    const result=await run({questions:[first,copy],pages:[page(x)],review:[{...bridge,reason:'Distinguish measured water level and target water level.'},
      {...bridge,id:1,verdict:'duplicate',target:0}]});
    assert.deepEqual(result.a.decisions.map(r=>r.status),['resolved','resolved']);
    assert.equal(result.a.decisions[0].reader.originalVerdict,'bridge');
    assert.equal(result.a.decisions[1].reader.coveredBy,0);
    assert.equal(result.a.workflow.fullTextPasses,0);
  });
  it('merges related roles at the first mutually cited passage without changing the recorded need',async()=>{
    const second={...first,anchor:'p1#4',quote:'Alternative plans',issue:'Where do the planned outputs go?'};
    for(const mutual of [false,true]){
      const log=[];
      const refs=['p1#2','p1#4'];
      const {a,writing}=await run({log,questions:[first,second],review:[
        {...bridge,verdict:'duplicate',target:1,refs:mutual?refs:['p1#2']},
        {...bridge,id:1,refs}],facts:[{...fact,id:1}]});
      assert.equal(writing[0].anchor,mutual?'p1#2':'p1#4');
      assert.equal(writing[0].quote,mutual?first.quote:second.quote);
      assert.equal(a.decisions[1].reader.reason,bridge.reason);
      assert.equal(decode(log.find(r=>r.stage==='writing-facts')).items[0].merged[0].quote,first.quote);
    }
  });
  it('requires a local excessive claim, rejects cross-protocol thresholds and ungrounded exclusive links',async()=>{
    for(const [kind,comment] of [['scope','Constrain the claim.'],['logic','Add the 7.6 mm threshold.'],
      ['comparison','Compare holding the weights fixed.'],['interface','The two modules interact only through this estimate.']]){
      const {writing,a}=await run({questions:[first],review:[{...bridge,kind}],facts:[{...fact,comment}]});
      assert.equal(writing.length,0);
      assert.equal(a.decisions[0].status,'unverified');
      assert.equal(a.decisions[0].reader.verdict,'bridge');
    }
    const {writing}=await run({questions:[first],review:[{...bridge,kind:'scope'}],facts:[{...fact,overclaim:first.quote}]});
    assert.equal(writing.length,1);
  });
  it('separates an end-window target from a whole-run constraint when both are present',async()=>{
    const x=[...texts];x[2]+=' Measure terminal-window error and full trajectory cost.';
    const review=[{...bridge,kind:'comparison'}];
    const check=comment=>run({pages:[page(x)],questions:[first],review,facts:[{...fact,comment}]});
    assert.equal((await check('Compare error and cost over the terminal window.')).writing.length,0);
    assert.equal((await check('Compare terminal-window error and the full trajectory cost.')).writing.length,1);
  });
});

describe('Draft comparison warnings and cost reporting',()=>{
  it('flags an unsupported single-factor assertion without affecting other comments',async()=>{
    const comment='Compare models differing only by an extra input.';
    const {a,writing}=await run({questions:[first],review:[{...bridge,kind:'comparison'}],facts:[{...fact,comment}]});
    assert.equal(writing[0].comment,comment);
    assert.match(writing[0].peerWarning,/one factor/);
    assert.equal(a.decisions[0].warning,writing[0].peerWarning);
  });
  it('merges concurrent requests once and omits long pauses',()=>{
    const {intervals}=require('../tools/compare_writing_editions');
    const calls=[[0,20],[5,15],[18,23],[29,31],[50,61]].map(([started,finished])=>({started,finished}));
    assert.equal(intervals(calls).activeMs,36);
    assert.equal(intervals(calls,10).activeMs,42);
    assert.equal(intervals(calls,10).elapsedIncludingPausesMs,61);
  });
});
