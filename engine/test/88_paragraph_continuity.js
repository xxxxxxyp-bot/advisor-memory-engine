'use strict';
const assert=require('node:assert/strict');
const {paragraphPlan}=require('../src/draft_paragraphs');
const {review,topic,fingerprint,stabilize}=require('../src/science_continuity');
const {applyBudget}=require('../src/candidate_budget');
const intro={'p1#0':'1 Introduction','p1#1':'1.1 Sensing','p1#2':'1.2 Forecasting',
 'p1#3':'The remaining task is reliable forecasting. We propose a causal model. Experiments test\ntransfer to',
 'p1#4':'1','p2#0':'other basins. The contributions are:'};
const edit={anchor:'p1#3',axis:'organization',comment:'说明观测与预测的联系。'};
function sample(){
 const text='How was training separated from the held-out trajectories used to evaluate the estimator?';
 const n={source:'ai',id:'n',page:1,status:'pending',category:'science',severity:'SHOULD_RAISE',discoveryTrack:'independent',
   evidenceRefs:['p1#0'],excerpt:'held-out trajectories',text,originalAiText:text,valueReviewId:8};
 const p={id:'one',pages:[{pageNumber:1,textBlocks:[{text:'Tests on held-out trajectories.'}]}],
  annotations:[n],reviewCoverage:{continuity:{digest:'same'},
  discoveryReview:{decisions:[{anchor:'p1#0',status:'keep',refs:['p1#0'],reason:'The split is not specified.'}]},
  revisionValue:{decisions:[{anchor:'p1#0',id:8,comment:text,status:'retain',basis:'protected'}]}}};
 const c={decisions:[],discoveryReview:{decisions:[]}},hits=[];
 return {p,n,c,hits};
}
describe('Draft paragraph plans and scientific continuity',()=>{
  it('preserves complete sentences across pages and keeps the original author query',()=>{
    const plan=paragraphPlan(edit,intro);
    assert.deepEqual(plan.steps.map(s=>s.action),['close-review','split-and-connect','separate-evaluation']);
    assert.deepEqual(plan.steps[2].refs,['p1#3','p2#0']);
    assert.equal(plan.steps[2].text,'Experiments test transfer to other basins.');
    assert.ok(plan.comment.includes(edit.comment));
    assert.ok(!plan.comment.includes('p1#'));
  });
  it('places design before validation when the summary interrupted the argument',()=>{
    const plan=paragraphPlan(edit,{...intro,'p1#3':'The remaining task is transfer. Experiments assess validation. We propose supervised transfer.'});
    assert.deepEqual(plan.steps.map(s=>s.text),['The remaining task is transfer.','We propose supervised transfer.','Experiments assess validation.']);
  });
  it('abstains without a complete transition, identifiable sections or a verified need',()=>{
    assert.equal(paragraphPlan(edit,{...intro,'p1#3':'The remaining task is forecasting.'}),undefined);
    assert.equal(paragraphPlan(edit,{...intro,'p1#2':'No heading'}),undefined);
    assert.equal(paragraphPlan({...edit,comment:''},intro),undefined);
  });
  it('scopes prior evidence to the same paper, lineage, layout and byte-identical PDF',async()=>{
    const fs=require('node:fs'),dir=tmpDir('fingerprint'),file=dir+'/sample.pdf';
    const {p}=sample();
    assert.equal(await fingerprint(p,file),null);
    fs.writeFileSync(file,'first');
    const hash=await fingerprint(p,file);
    assert.notEqual(await fingerprint({...p,id:'other'},file),hash);
    assert.notEqual(await fingerprint({...p,lineageId:'other'},file),hash);
    assert.notEqual(await fingerprint({...p,pages:[]},file),hash);
    fs.writeFileSync(file,'second');
    assert.notEqual(await fingerprint(p,file),hash);
  });
  it('does not collapse policy and estimator partitions and never counts prior evidence as current discovery',()=>{
    const {p,n,c,hits}=sample();
    assert.equal(topic(n.text),'estimator-partition');
    assert.equal(topic('Describe the training and evaluation split for policy demonstrations.'),'policy-partition');
    review(p,c,hits,'same',true);
    assert.equal(hits.length,1);
    assert.equal(hits[0].continuity.source,'prior');
    assert.equal(hits[0].reviewTrack,'disputed');
    assert.equal(c.decisions[0].status,'pending');
    assert.equal(c.continuity.issues[0].state,'prior-pending');
  });
  it('does not revive a suppressed, unsupported or changed question',()=>{
    for(const mutate of [({n})=>n.status='accepted',({n})=>n.status='rejected',({n})=>n.text='Edited',
      ({n})=>n.memoryOnly=true,({n})=>n.continuity={source:'prior'},({n})=>n.evidenceRefs=['p9#7'],
      ({p})=>p.reviewCoverage.continuity.digest='other',({p})=>p.reviewCoverage.revisionValue.decisions=[],
      ({c})=>c.unreadPages=[2],({c})=>c.discoveryReview.decisions.push({anchor:'p1#0',status:'answered',reason:'The estimator training split is described.'})]){
      const s=sample();mutate(s);review(s.p,s.c,s.hits,'same',true);assert.equal(s.hits.length,0);
    }
  });
  it('matches current issues without cloning a previous comment',()=>{
    const {p,n,c,hits}=sample();
    hits.push({category:'science',anchor:'p1#0',comment:n.text,severity:n.severity});
    review(p,c,hits,'same',true);
    assert.equal(hits.length,1);
    assert.equal(hits[0].continuity.source,'current');
  });
  it('never displaces current science or edits made by a mentor for a historical lead',()=>{
    const {p,n,c}=sample();
    p.annotations=Array.from({length:12},(_,i)=>({...n,id:'now'+i,text:'Question '+i,originalAiText:'Question '+i}));
    p.annotations.push({...n,continuity:{source:'prior'},reviewTrack:'disputed'});
    c.continuity={issues:[{}]};applyBudget(p,c,12,false,[],-2);
    assert.equal(p.annotations.length,12);assert.equal(p.candidateReserve[0].id,'n');
    assert.equal(stabilize({priority:[],reserve:[]},[]).length,0);
  });
});
describe('Evidence sentence placement',()=>{
  const opening={'p1#0':'Water level sensors resolve transients. Simulated flood events supply independent labels for evaluation.',
    'p1#1':'We propose a forecast model. Simulations assess forecast accuracy; real-world experiments evaluate',
    'p2#0':'performance on actual rivers. The contributions are:'};
  const query={axis:'organization',anchor:'p1#0',comment:'Move “Simulated flood events…” to the evaluation overview.',refs:['p1#0','p1#1']};
  it('anchors a relocation to a unique verbatim sentence and keeps field results separate',()=>{
    const plan=paragraphPlan(query,opening);
    assert.deepEqual(plan.refs,['p1#0','p1#1','p2#0']);
    assert.deepEqual(plan.steps.map(s=>s.action),['close-source','move-sentence','split-at-semicolon']);
    assert.equal(plan.steps.at(-1).after,'Simulations assess forecast accuracy');
    assert.ok(plan.comment.includes('independent labels for evaluation.'));
  });
  it('does not move text on an invalid quote, multiple possible destinations or missing target evidence',()=>{
    assert.equal(paragraphPlan({...query,refs:['p1#0']},opening),undefined);
    assert.equal(paragraphPlan({...query,comment:'Move “unseen statement” to the conclusion.'},opening),undefined);
    assert.equal(paragraphPlan({...query,refs:[...query.refs,'p2#1']},{...opening,'p2#1':'Experiments assess costs.'}),undefined);
  });
});
describe('Anchored evidence and scope stability',()=>{
  const {topic,verifyTables}=require('../src/science_continuity');
  const {sameMetricQuestion}=require('../src/candidate_budget');
  it('recognizes implicit train/evaluation overlap but not ordinary training settings',()=>{
    assert.equal(topic('Report whether benchmark cases also occurred in training for the policy.'),'policy-partition');
    assert.equal(topic('Which conditions were used for training versus testing for the policy?'),undefined);
    assert.equal(topic('Specify which conditions were also used for training the policy.'),'policy-partition');
    assert.equal(topic('How was the independent angle reference established?'),'camera-reference');
    assert.notEqual(topic('Which residual components are present in the reference governor?'),
      topic('Which gain and bounds are used in the reference governor?'));
  });
  it('holds a rate contradiction based on merged row and value blocks',()=>{
    const pages=[{pageNumber:1,textBlocks:[
      {x:0.1,y:0.2,w:0.25,h:0.02,text:'Success at 5 mm'},
      {x:0.1,y:0.2,w:0.8,h:0.05,text:'75\nSuccess at 1 mm'},
      {x:0.45,y:0.2,w:0.13,h:0.02,text:'92'}]}];
    const hit={anchor:'p1#0',severity:'SHOULD_RAISE',category:'science',refs:['p1#0','p1#1','p1#2'],
      comment:'Reconcile Table 8 with the 75% and 92% rates.'};
    const c={};
    assert.equal(verifyTables([hit],pages,c).length,0);
    assert.equal(c.tableChecks[0].status,'unverified');
    for(const change of [{severity:'MUST_BLOCK'},{visualEvidence:[{page:1}]},{comment:'Explain how Table 8 rates were measured.'}]){
      assert.equal(verifyTables([{...hit,...change}],pages,{}).length,1);
    }
    pages[0].textBlocks[1].y=0.26;
    assert.equal(verifyTables([hit],pages,{}).length,1);
  });
  it('requires the same relative discrepancy, two common references and an untouched question',()=>{
    const q=t=>({category:'quantitative',text:t,originalAiText:t,severity:'SHOULD_RAISE',evidenceRefs:['p1#1','p2#0']});
    const a=q('Reconcile 51% relative error with MAE.');
    const b=q('State the denominator behind the 51% relative-error and its relation to MAE.');
    assert.ok(sameMetricQuestion(a,b));
    assert.ok(sameMetricQuestion(a,q(b.text.replace('MAE','MAEs'))));
    for(const v of [{...b,evidenceRefs:['p1#1']},{...b,text:'edited'},q(b.text.replace('MAE','MSE')),q(b.text.replace('51%','5%'))]){
      assert.ok(!sameMetricQuestion(a,v));
    }
  });
});

describe('Figure population disputes',()=>{
  it('requires an explicit convention inference, the exact prior question and a summary-only quotation',()=>{
    const {conventionOnly}=require('../src/science_continuity');
    const m={a:'Fig. 8 Error against a reference',b:'RMSE is 3.'};
    const peerReview={verified:true,status:'answered',ref:'b',quote:m.b,request:'Which samples?',answer:'By convention the markers represent individual readings.'};
    const d={anchor:'a',source:'visual',status:'drop',peerReview};
    const evaluate=(edits={},extra={})=>conventionOnly({...d,peerReview:{...peerReview,...edits}},{...m,...extra},'a',peerReview.request);
    assert.ok(evaluate());
    for(const change of [{request:'Other question'},{verified:false},{answer:'The caption explains this.'},{quote:'absent'}])
      assert.ok(!evaluate(change));
    for(const extra of [{b:m.b+' Each point is a trial.'},{a:'Fig. 8 Subset of measurements'}])
      assert.ok(!evaluate({},extra));
  });
});
