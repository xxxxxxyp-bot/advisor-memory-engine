'use strict';
const assert=require('node:assert/strict');
const {readIntroduction,finishWriting}=require('../src/writing_review');
const {sourceQuote}=require('../src/global_review');
const {purposeOf,sameId,visibleSpan}=require('../src/writing_purpose');

const opening='Routing and demand forecasting share a depot state.';
const paper={'p1#0':'Introduction','p1#1':opening,'p1#2':'Methods',
  'p1#3':'The forecaster infers demand from observed queues.',
  'p1#4':'The planner sets the target inventory.',
  'p1#5':'We compared static and adaptive routing by delivery time.'};
const role={purpose:'interface',ruleId:'W05',anchor:'p1#1',quote:opening,
  issue:'What can the reader infer from the depot state?',expectation:'Explain the estimator inputs and the planner targets.'};
const comparison={...role,purpose:'comparison',expectation:'Explain the empirical comparison of routing options.'};
const base={kind:'interface',id:'0',verdict:'bridge',refs:['p1#1'],knownRef:'p1#1',known:opening,
  reason:'The state has two distinct uses.',gain:'Readers can identify the observations and the inventory command.'};
const trial={...base,id:'1',kind:'comparison',reason:'What outcome tests the policy?',gain:'A reader can name the two alternatives and the measured outcome.'};
const dup={id:'0',verdict:'duplicate',kind:'interface',target:'1',refs:['p1#1'],
  reason:'Both mention the depot.',jointEdit:'Specify the decision roles in the planner and the forecaster.'};
const detail='Identify observed queues as the basis of demand inference and target inventory as a separate planning output.';
async function run({questions=[role,comparison],first=[dup,trial],redo=[base],purposeReview,
  draft=detail,refute=false,proof='supported'}={}){
  const accepted=new Map(),records=new Map(),blocks=new Map(Object.entries(paper).map(([k,text])=>[k,{page:1,block:{text}}]));
  const coverage={},calls=[];
  const callLlm=Object.assign(async({stage,prompt})=>{
    const data=JSON.parse(prompt.split('\n').at(-1));
    calls.push({stage,data});
    const count=calls.filter(c=>c.stage===stage).length;
    if(stage==='writing-first-read')return JSON.stringify({understanding:'A depot.',questions});
    if(stage==='writing-outline')return JSON.stringify({understanding:'A depot.',questions:[]});
    if(stage==='writing-reader')return JSON.stringify(count===1?first:redo);
    if(stage==='writing-facts')return JSON.stringify(data.items.map(i=>({id:String(i.id),
      status:refute&&i.kind==='interface'?'contradicted':'supported',reason:'Evidence in methods.',
      sourceRefs:i.kind==='interface'?['p1#3','p1#4']:['p1#5']})));
    if(stage==='writing-edit')return JSON.stringify(data.items.map(i=>({id:String(i.id),
      impact:'The intended use is now clear.',severity:'SHOULD_RAISE',refs:Object.keys(i.passages),
      comment:i.kind==='interface'?draft:'Ask how delivery times compare for static and adaptive routing.',
      addition:i.kind==='interface'?'Demand inference and inventory choice have distinct roles.':'A delivery time comparison of two routing alternatives.'})));
    if(stage==='writing-proof')return JSON.stringify(data.items.map(i=>({id:String(i.id),verdict:proof,
      reason:'Evidence checked.',refs:Object.keys(i.sources)})));
    throw Error('Unexpected stage');
  },{model:'primary',peerModel:'peer',purposeReview});
  const state=await readIntroduction({callLlm,manuscript:paper,cards:[],unreadPages:[],sourceQuote});
  const before=JSON.stringify(state.questions.map(q=>q.reader));
  await finishWriting(state,{callLlm,manuscript:paper,blocks,accepted,records,coverage,sourceQuote});
  assert.equal(JSON.stringify(state.questions.map(q=>q.reader)),before);
  return {hits:[...accepted.values()],audit:coverage.writingReview,at:stage=>calls.filter(c=>c.stage===stage).map(c=>c.data)};
}

describe('Edition 13 first-reader revision purpose',()=>{
  it('reconsiders only the interface lost to an empirical test at the same words before showing any later evidence',async()=>{
    const {audit,at,hits}=await run();
    assert.equal(audit.purposeReview,true);
    assert.deepEqual(at('writing-reader').map(b=>b.items.map(i=>i.id)),[[0,1],[0]]);
    assert.ok(at('writing-reader')[1].items[0].standalone);
    for(const phase of ['writing-first-read','writing-reader','writing-outline'])
      assert.doesNotMatch(JSON.stringify(at(phase)),/observed queues|delivery time/);
    assert.equal(at('writing-facts').length,1);
    assert.deepEqual(at('writing-facts')[0].items.map(i=>i.kind),['interface','comparison']);
    assert.equal(hits.length,2);assert.equal(hits[0].comment,detail);
    assert.deepEqual(audit.decisions[0].reconsidered,{kind:'interface',verdict:'duplicate',target:1});
    assert.equal(audit.decisions[0].proof.verdict,'supported');
    assert.deepEqual(audit.decisions.map(d=>d.status),['keep','keep']);
  });
  it('allows one common repair for genuinely shared roles but rejects dangling or circular merge targets',async()=>{
    const questions=[role,{...role,expectation:'Describe which planner output denotes the target.'}];
    const result=await run({questions,first:[dup,{...base,id:1}]});
    assert.deepEqual(result.audit.decisions.map(d=>d.status),['duplicate','keep']);
    assert.equal(result.at('writing-reader').length,1);
    assert.equal(result.at('writing-facts')[0].items[0].merged[0].need,dup.jointEdit);
    for(const second of [{...base,id:1,verdict:'allow'},{...dup,id:1,target:0}]){
      const {audit,hits}=await run({questions,first:[dup,second],redo:[dup,second]});
      assert.equal(hits.length,0);
      assert.equal(audit.decisions[0].status,'unverified');
    }
  });
  it('keeps a disputed purpose visible for manual review when the editor retries the wrong task or later support fails',async()=>{
    for(const opts of [{redo:[dup]},{redo:[{...trial,id:0}]},{refute:true},{draft:'Compare the baseline against an adaptive method.'}]){
      const {audit,hits}=await run(opts);
      assert.equal(hits.length,1);assert.equal(audit.decisions[0].status,'unverified');
      assert.equal(audit.decisions[1].status,'keep');
    }
    const {audit,hits}=await run({proof:'hold'});
    assert.equal(hits.length,0);
    assert.equal(audit.decisions[0].proof.draft,detail);
  });
  it('requires a local citation to release an interface and allows disabling purpose review for an E12 comparison',async()=>{
    const allow={...base,verdict:'allow',reason:'The roles are already clear.'};
    const {audit,at}=await run({questions:[role],first:[{...allow,knownRef:'p1#3',known:paper['p1#3']}],redo:[allow]});
    assert.equal(at('writing-reader').length,2);
    assert.equal(at('writing-facts').length,0);
    assert.equal(audit.decisions[0].reader.localAnswer.quote,opening);
    const off=await run({purposeReview:false,questions:[role,{...comparison,issue:'Which routing alternatives are tested?'}]});
    assert.equal(off.audit.purposeReview,false);
    assert.deepEqual(off.audit.decisions.map(d=>d.status),['duplicate','keep']);
    assert.equal(off.at('writing-reader').length,1);
  });
  it('accepts only canonical decimal IDs and conservatively recognizes unlabelled bilingual interface needs',()=>{
    assert.ok(sameId('2',2)&&sameId(0,0));
    for(const x of ['-2','02','2e0','2.0',null,['2'],true,' 2'])assert.ok(!sameId(x,2));
    assert.equal(purposeOf({issue:'如何区分估计输入和控制目标？'}),'interface');
    assert.equal(purposeOf({issue:'Which sensor measurements become commands?'}),'interface');
    assert.equal(purposeOf({issue:'Compare a measured signal with the target.'}),undefined);
  });
  it('recovers only exact adjacent prefix fragments and retains both addresses',()=>{
    const prefix={a:'The two modules share',b:'a state representation.',c:'A new idea.'};
    const quote='modules share a state representation.';
    const pair=visibleSpan(prefix,'a',quote,sourceQuote);
    assert.deepEqual(pair.quoteParts,[{ref:'a',quote:'modules share'},{ref:'b',quote:prefix.b}]);
    assert.equal(pair.anchor,'b');assert.equal(pair.quote,prefix.b);
    assert.equal(visibleSpan(prefix,'c',quote,sourceQuote),undefined);
    assert.equal(visibleSpan(prefix,'a','modules share a different state representation.',sourceQuote),undefined);
    assert.equal(visibleSpan({...prefix,d:prefix.a,e:prefix.b},'a',quote,sourceQuote),undefined);
  });
});
