'use strict';
const assert=require('node:assert/strict');
const {readIntroduction,finishWriting}=require('../src/writing_review');
const {sourceQuote}=require('../src/global_review');
const {readingStages}=require('../src/writing_sections');
const {gainRecord}=require('../src/writing_benefit');
const sample=['Introduction','Forecasts use a filter. We seek accurate traffic estimates.',
  'Methods','We compared two estimators with and without filtering in a simulation.',
  'Both variants were evaluated on the same routes.'];
const obj=t=>Object.fromEntries(t.map((s,i)=>['p1#'+i,s]));
async function run({retry=true,kind='comparison',noGain=false,missingQuote=false}={}){
  const manuscript=obj(sample),blocks=new Map(Object.entries(manuscript).map(([k,text])=>[k,{page:1,block:{text}}]));
  const science={anchor:'p1#3',category:'science',comment:'Clarify whether both estimators used the same training data.',refs:['p1#3']};
  const accepted=new Map([[19,science]]),coverage={},records=new Map([[19,science]]);
  const stages=[];
  let attempts=0;
  const callLlm=async({stage,prompt})=>{
    const data=JSON.parse(prompt.split('\n').at(-1));stages.push({stage,data});
    const question={ruleId:'W04',anchor:'p1#1',quote:'Forecasts use a filter.',issue:'What would test the filtering benefit?',expectation:'State a comparison.'};
    if(stage==='writing-first-read')return JSON.stringify({understanding:'Forecasting.',questions:[question]});
    if(stage==='writing-reader')return JSON.stringify([{id:0,kind,verdict:'bridge',reason:'Filtering lacks an explicit test.',
      releaseId:'R04',refs:['p1#1'],knownRef:'p1#1',known:missingQuote?'An invented system.':'Forecasts use a filter.',
      gain:'Readers can name the baseline and the tested outcome.'}]);
    if(stage==='writing-facts')return JSON.stringify([{id:0,status:'supported',reason:'The comparison is documented.',sourceRefs:['p1#3','p1#4']}]);
    if(stage==='writing-edit'){
      attempts++;
      const claim=attempts===1||!retry?'Compare variants differing only by the filter.':'Ask whether the filtered estimator is more accurate than the unfiltered one in simulation.';
      return JSON.stringify([{id:0,comment:noGain?'Forecasts use a filter.':claim,refs:['p1#3'],
        impact:'This specifies the question.',severity:'SHOULD_RAISE',addition:noGain?'Forecasts use a filter.':'The unfiltered estimator is a comparator.'}]);
    }
    throw Error('unexpected stage');
  };
  const state=await readIntroduction({manuscript,cards:[],callLlm,sourceQuote,unreadPages:[]});
  const snapshot=JSON.stringify(state.questions[0].reader);
  await finishWriting(state,{manuscript,blocks,accepted,records,coverage,callLlm,sourceQuote});
  assert.equal(JSON.stringify(state.questions[0].reader),snapshot);
  assert.equal(accepted.get(19),science);
  return {stages,audit:coverage.writingReview,hits:[...accepted.values()]};
}
describe('Edition 12 editorial controls',()=>{
  it('exposes only local evidence to the reader and corrects an unsupported attribution without dropping the comparison',async()=>{
    const {stages,audit,hits}=await run();
    assert.deepEqual(stages.map(r=>r.stage),['writing-first-read','writing-reader','writing-facts','writing-edit','writing-edit']);
    for(const r of stages.slice(0,2))assert.doesNotMatch(JSON.stringify(r.data),/same training data|same routes/);
    assert.equal(stages[1].data.transferContrasts.length,3);
    assert.ok(!('openQuestions' in stages[2].data.items[0]));
    assert.equal(stages[3].data.items[0].openQuestions[0].id,19);
    assert.match(stages[4].data.items[0].revision,/variants/);
    const d=audit.decisions[0];
    assert.equal(d.status,'keep');
    assert.equal(d.reader.benefit.known,sample[1].split(' We')[0]);
    assert.equal(d.consistency.checks.length,2);
    assert.deepEqual(d.consistency.checks[0].risks[0].related,[19]);
    assert.deepEqual(d.consistency.checks[1].risks,[]);
    assert.match(d.addition,/unfiltered/);
    assert.equal(hits.length,2);
    assert.doesNotMatch(hits[1].comment,/differing only/);
  });
  it('holds an unsafe retry or a restatement without deleting the scientific question or reversing the reading',async()=>{
    for(const opts of [{retry:false},{noGain:true}]){
      const {audit,hits}=await run(opts);
      const d=audit.decisions[0];
      assert.equal(audit.status,'partial');
      assert.equal(d.reader.verdict,'bridge');
      assert.equal(d.status,'unverified');
      assert.equal(d.consistency.checks.length,2);
      assert.equal(hits.length,1);
    }
  });
  it('cannot invent what was already said or cite a future paragraph as prior knowledge',async()=>{
    const {stages,audit}=await run({missingQuote:true});
    assert.equal(audit.decisions[0].status,'unverified');
    assert.equal(stages.length,3);
    const check=gainRecord({verdict:'bridge',knownRef:'p1#3',known:sample[3],gain:'New fact.'},obj(sample.slice(0,2)),sourceQuote);
    assert.ok(check.revision);
  });
  it('isolates chapter extracts, their running heads, and nested related work before the method',()=>{
    const m={'p1#0':'9','p1#1':'Chapter 3','p1#2':'Mobile sensing','p1#3':'3.1\nIntroduction','p1#4':'An open question.',
      'p2#0':'10\nChapter 3. Mobile sensing','p2#1':'A clue.','p2#2':'3.2\nRelated Work','p2#3':'Existing devices.',
      'p3#0':'3.2. Related Work\n11','p3#1':'3.2.1 Distributed measurement','p3#2':'Local sensors.',
      'p3#3':'3.3\nA different design','p3#4':'Unseen.'};
    const stages=readingStages(m);
    assert.deepEqual(stages.map(s=>[s.id,s.refs.at(-1)]),[['opening','p2#1'],['related','p3#2']]);
    assert.deepEqual(readingStages({...m,'p3#3':'A normal paragraph.'}),[]);
    assert.deepEqual(readingStages(obj(['Chapter 1','Introduction','1.1 Background','Motivation.','1.2 Research Problems and Contributions',
      'A new device.','1.3 Dissertation Structure'])).map(s=>s.id),['opening','contribution']);
  });
  it('publishes an independently switchable default in the host',async()=>{
    const {resolveConfig}=await import('../../dsh/config.mjs');
    const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
    for(const value of [undefined,false]){
      const f=makeIngestLlmCaller({get:()=>null},resolveConfig({writingGuard:value}),{manuscriptReview:true}).forReview();
      assert.equal(f.writingGuard,value!==false);
      assert.equal(f.writingSeparation,true);
    }
  });
});

describe('Publication evidence and local context',()=>{
  const {proveEdits,equationContext,externalComparison}=require('../src/writing_proof');
  const make=()=>({id:0,status:'keep',comment:'Explain what the target represents.',impact:'This connects the devices.',evidence:[{ref:'p2#2',quote:'v = f(x)'}]});
  const read=()=>({reader:{kind:'interface',verdict:'bridge'},anchor:'p1#1',quote:'A proposed device.'});
  it('retains an equation’s immediate lead-in, never a previous page or unrelated statement',()=>{
    const evidence=make().evidence;
    const x=equationContext(evidence,{'p2#1':'A target is chosen as follows:'});
    assert.deepEqual(x.map(e=>e.ref),['p2#1','p2#2']);
    assert.deepEqual(equationContext(x,{'p2#1':'Lead-in:'}),x);
    assert.deepEqual(equationContext(evidence,{'p1#1':'A variable:', 'p2#1':'Unrelated.'}),evidence);
    assert.deepEqual(equationContext([{ref:'p2#0',quote:'A = B'}],{'p1#9':'Other:'}).length,1);
  });
  it('rejects a peer approval based on an uncited block, a missing answer, or a duplicate id',async()=>{
    const good={id:0,verdict:'supported',reason:'An explicit definition.',refs:['p2#2']};
    for(const reply of [[],[good,good],[{...good,refs:['x']}],null,[good]]){
      const q=read(),a=make();
      await proveEdits([q],[a],async req=>{
        assert.equal(req.peer,true);
        assert.equal(req.stage,'writing-proof');
        assert.doesNotMatch(req.prompt,/Private|unknown details/);
        if(!reply)throw Error('sensitive text');
        return JSON.stringify(reply);
      },{'p1#1':'A proposed device.','p1#2':'Private'}, {'p2#3':'unknown details'});
      assert.equal(a.status,reply?.length===1&&reply[0]===good?'keep':'unverified');
      assert.equal(q.reader.verdict,'bridge');
      assert.doesNotMatch(JSON.stringify(q),/sensitive text/);
    }
  });
  it('never turns related work into evidence of a direct experimental comparison',async()=>{
    const q=read(),a=make();
    q.reader.kind='comparison';
    a.comment='Compare the result with Smith et al. in this setting.';
    const opening={'p1#1':'We discuss Smith et al. and their earlier evaluation.'};
    await proveEdits([q],[a],async()=>JSON.stringify([{id:0,verdict:'supported',reason:'Both designs were mentioned.',refs:['p2#2']}]),opening);
    assert.equal(a.status,'unverified');
    assert.equal(q.proof.verdict,'hold');
    assert.equal(q.proof.draft,a.comment);
    a.evidence.push({ref:'p4#2',quote:'We evaluated the baseline of Smith et al.'});
    assert.equal(externalComparison(q,a,opening),undefined);
  });
  it('does not stop a paper at a frequency in a diagram',()=>{
    const m=obj(['I. Introduction','A filter operates in real time.', '100 Hz Policy', 'II. Related Work', 'Other designs.', 'III. Robot Experiment']);
    assert.equal(readingStages(m).at(-1).refs.at(-1),'p1#4');
  });
});
