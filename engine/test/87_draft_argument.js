'use strict';
const assert=require('node:assert/strict');
const {begin,finish}=require('../src/draft_argument');
const {withFocus}=require('../src/review_focus');
const {applyBudget}=require('../src/candidate_budget');
const {textMap}=require('../src/review_inquiry');
const keys=['motivation','argument','organization','contributions'];
const pages=[{pageNumber:1,textBlocks:[
  'Abstract','FRONT_MATTER','1 Introduction','Water levels change faster than gate motion.',
  '1.1 Related Work','Other work observes rivers and predicts floods.',
  '1.2 Contributions','We propose a tracker and a planner.',
  '2 Methods','LATER_EVIDENCE. The planner receives the tracked level.'
].map(text=>({text}))}];
const concern={axis:'contributions',existing:'Two stages are named.',anchor:'p1#7',
  quote:'a tracker and a planner',refs:['p1#3','p1#7'],gain:'What connects the stages?',comment:'untrusted suggestion'};
const manuscript=textMap(pages);
const blocks=new Map(pages[0].textBlocks.map((block,i)=>['p1#'+i,{page:1,block}]));
async function review(opts={}){
  const calls=[];
  const call=Object.assign(async req=>{
    const {stage,prompt}=req;
    const input=JSON.parse(prompt.split('\n').at(-1));
    calls.push({...req,input});
    if(stage==='writing-draft-map'){
      if(opts.broken)throw Error('private');
      return JSON.stringify({moves:[{role:'Introduces a control problem.',refs:['p1#3']}],
        checks:keys.map(axis=>({axis,status:'pass',existing:'clear'}))});
    }
    if(stage==='writing-draft-predict')return JSON.stringify({threads:[{refs:['p1#3'],problem:'level',expectation:'A prediction'}],forks:[]});
    if(stage==='writing-draft-reveal')return JSON.stringify(opts.proposals??[concern]);
    if(stage==='writing-draft-reader')return JSON.stringify(input.items.map(({axis})=>({axis,
      verdict:opts.verdict||'material',refs:['p1#5'],reason:'Could the planner operate independently?',
      comment:'Say whether the planner consumes the output of the tracker.'})));
    if(stage==='writing-draft-edit')return JSON.stringify(input.items);
    if(stage==='writing-draft-proof')return JSON.stringify(input.items.map(({axis})=>({axis,
      verdict:opts.hold?'hold':'supported',refs:[opts.ref||'p1#9'],reason:'Evidence'})));
    if(stage==='writing-draft-question')return JSON.stringify(input.held.map(({axis})=>({axis,comment:opts.question,gain:'Make the bridge clear.'})));
    if(stage==='writing-draft-question-proof')return JSON.stringify(input.items.map(({axis})=>({axis,
      verdict:opts.confirm?'supported':'hold',refs:['p1#3','p1#7'],reason:'No implied causal claim.'})));
    if(stage==='writing-draft-overlap')return JSON.stringify({checks:[{axis:'counter-contributions',coveredBy:opts.target??null,reason:'one change'}],repeats:opts.repeats||[]});
    throw Error(stage);
  },{model:'main',peerModel:'peer',...opts.config});
  const callLlm=withFocus(call,opts.focus??-2);
  const ctx={hits:[...opts.hits||[]],coverage:{decisions:[]},callLlm,blocks};
  await finish(begin(callLlm,manuscript,opts.pages||pages),ctx);
  return {...ctx,calls};
}
describe('Early draft argument and sealed reading',()=>{
  it('runs only at the left endpoint and skips missing text or unavailable dual readers',async()=>{
    for(const opts of [{focus:-1},{focus:0},{focus:1},{focus:2},{config:{writingReview:false}},
      {config:{peerModel:'main'}},{pages:[{pageNumber:1,textBlocks:[]}]}]){
      assert.equal((await review(opts)).calls.length,0);
    }
  });
  it('keeps the contribution list, abstract and full text out of the prefix and never forwards a speculative edit',async()=>{
    const {calls,hits,coverage}=await review();
    assert.equal(hits.length,1);
    for(const {stage,prompt,peer} of calls){
      if(stage==='writing-draft-proof'){assert.ok(prompt.includes('LATER_EVIDENCE'));continue;}
      assert.doesNotMatch(prompt,/FRONT_MATTER|LATER_EVIDENCE|untrusted suggestion/);
      if(stage==='writing-draft-predict'){assert.equal(peer,true);assert.doesNotMatch(prompt,/We propose a tracker/);}
    }
    assert.deepEqual(coverage.draftReview.decisions.map(d=>d.status),['pass','pass','pass','pass','keep']);
    assert.equal(hits[0].purpose,'draft-contributions');
    assert.equal(hits[0].quote,concern.quote);
    assert.ok(hits[0].refs.includes('p1#9'));
    assert.notEqual(hits[0].comment,concern.comment);
  });
  it('admits a good introduction without manufacturing edits and rejects unsupported statements or fake quotes',async()=>{
    for(const opts of [{proposals:[]},{verdict:'answered'},{hold:true},{ref:'p9#0'},
      {proposals:[{...concern,quote:'imagined'}]},{proposals:[{...concern,refs:['p1#9']}]},
      {proposals:[concern,concern]}])assert.equal((await review(opts)).hits.length,0);
  });
  it('keeps independent science unchanged, isolates a failed reader and requires an existing duplicate target',async()=>{
    const h={anchor:'p1#5',comment:'Check the evaluation split.',category:'science'};
    const result=await review({broken:true,hits:[h],target:99});
    assert.equal(result.hits[0],h);
    assert.equal(result.hits.length,2);
    assert.equal(result.coverage.draftReview.status,'partial');
    assert.ok(!JSON.stringify(result.coverage).includes('private'));
    assert.equal((await review({hits:[h],target:0})).hits.length,2);
    const local={...h,anchor:'p1#7',category:'writing'};
    assert.deepEqual((await review({hits:[local],target:0})).hits,[local]);
  });
  it('requires separate verification of a neutral question after an unsupported assertion',async()=>{
    const question='Are the tasks linked? Please state the relationship.';
    const ok=await review({hold:true,question,confirm:true});
    assert.deepEqual(ok.hits.map(h=>h.comment),[question]);
    const log=ok.coverage.draftReview.decisions.at(-1);
    assert.equal(log.proof.verdict,'hold');
    assert.equal(log.questionProof.verdict,'supported');
    assert.equal((await review({hold:true,question})).hits.length,0);
    assert.equal((await review({hold:true,question:'Assume a dependency.',confirm:true})).hits.length,0);
  });
  it('demotes a repeated opening question without deleting it or touching scientific requests',async()=>{
    const local={anchor:'p1#5',category:'writing',comment:'Explain the link.',purpose:'interface'};
    const summary={...local,anchor:'p1#1',comment:'解释这个关联。'};
    const science={...local,category:'science'};
    const {hits}=await review({hits:[local,summary,science],proposals:[],
      repeats:[{keep:0,defer:2,reason:'same'}, {keep:0,defer:1,reason:'same'}]});
    assert.deepEqual(hits.map(h=>!!h.draftRepeat),[false,true,false]);
  });
  it('matches two unique manuscript addresses when numeric repeat IDs drift, never by shared topic alone',async()=>{
    const sample=()=>[{anchor:'p1#3',purpose:'interface'},{anchor:'p1#1',purpose:'interface'},{anchor:'p1#5'}]
      .map(n=>({...n,category:'writing',comment:'Explain the connection.'}));
    for(const [reason,repeat] of [['p1#1 and p1#3 need the same edit.',true],['Same topic',false],['p1#1 p1#3 p1#5',false]]){
      const {hits}=await review({hits:sample(),proposals:[],repeats:[{keep:2,defer:1,reason}]});
      assert.equal(!!hits[1].draftRepeat,repeat);
    }
  });
  it('preserves scientific requests displaced by a structural edit when local text edits compete',()=>{
    for(const rust of [false,true]){
      const annotations=Array.from({length:13},(_,i)=>({id:String(i),source:'ai',status:'pending',
        severity:'SHOULD_RAISE',page:1,category:i<11?'reproducibility':'writing',
        text:'Question '+i,originalAiText:'Question '+i,evidenceRefs:['p1#3','p1#5']}));
      Object.assign(annotations[12],{purpose:'draft-motivation',writingRuleId:'W02'});
      const p={id:'p',pages,annotations},coverage={};
      applyBudget(p,coverage,12,rust,[],-2);
      assert.equal(p.annotations.length,12);
      assert.ok(p.annotations.includes(annotations.at(-1)));
      assert.equal(p.annotations.filter(a=>a.category==='reproducibility').length,11);
      assert.equal(p.candidateReserve[0].id,'11');
      assert.equal(coverage.candidateBudget.scienceProtection.length,1);
    }
  });
  it('ranks a verified structural edit inside twelve, never displaces mandatory science, preserves the reserve',()=>{
    const annotations=Array.from({length:18},(_,i)=>({id:String(i),source:'ai',status:'pending',
      severity:i===0?'MUST_BLOCK':'SHOULD_RAISE',page:1,category:'science',text:'request '+i,originalAiText:'request '+i,evidenceRefs:['p1#3']}));
    Object.assign(annotations.at(-1),{purpose:'draft-organization',writingRuleId:'W07',category:'writing',evidenceRefs:['p1#3','p1#5']});
    const p={id:'p',pages,annotations};
    applyBudget(p,{},12,true,[],-2);
    assert.equal(p.annotations.length,12);
    assert.ok(p.annotations.includes(annotations[0])&&p.annotations.includes(annotations.at(-1)));
    assert.equal(p.candidateReserve.length,6);
  });
});
