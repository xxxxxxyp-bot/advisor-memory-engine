'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {inferPurposes,coarsePurpose}=require('../src/mentor_purpose');
const {ReviewWorkspace}=require('../src/review_workspace');
const {targetKey}=require('../src/review');

const estimator='Explain why an empirical mapping was preferred over an analytical Jacobian.';
const controller='Justify using proportional velocity correction instead of a fixed reference.';
const ask=comment=>({comment,quote:'A single experiment.',category:'science'});
const coarse=comment=>({...ask(comment),purpose:'alternative',coarsePurpose:'alternative'});
function suite(rust,test) {
  const infer=hits=>inferPurposes(hits,{rust});
  test('以动作和对象区分辨识、控制律、参数与训练协议，保留显式用途',()=>{
    const hits=[
      coarse(estimator),coarse(controller),ask('请给出控制器增益的取值。'),
      ask('Report the optimizer, batch size and learning rate.'),
      ask('说明如何划分训练与评测数据。'),ask('Justify the choice of controller.'),
      {...ask(estimator),purpose:'manual'}, {...ask(estimator),purpose:'alternative'},
      {...coarse(controller),purpose:'estimator-choice'}
    ];
    const before=structuredClone(hits),rows=infer(hits);
    assert.deepEqual(rows.map(r=>r.purpose),['estimator-choice','controller-choice','controller-parameters',
      'training-protocol','data-split','controller-choice','manual','alternative','estimator-choice']);
    assert.deepEqual(rows.map(r=>r.source),[...Array(6).fill('inferred'),...Array(3).fill('explicit')]);
    assert.equal(coarsePurpose(hits[0]),'alternative');
    assert.equal(coarsePurpose(hits.at(-1)),undefined);
    assert.deepEqual(hits,before);
  });
  test('同图不同修改目的独立，语境可消歧但不可单独授权',()=>{
    const quote='The simulation data in both panels show the test split.';
    const hits=[
      'Enlarge the font size of both panels.',
      'Explain what each panel represents.',
      'Report the number of trials.',
      'Clarify the denominator for the reported success rate.',
      'Please report confidence intervals.',
      'Clarify whether the results also apply to hardware.',
      'Specify the split unit.',
      '请说明感兴趣区域如何选择。',
      'Split the figure into two panels and enlarge the axis labels.'
    ].map(comment=>({comment,quote,category:'visual'}));
    const rows=infer(hits);
    assert.deepEqual(rows.map(r=>r.purpose),['label-size','panel-roles','sample-count','metric-definition',
      'uncertainty','hardware-scope','data-split','region-selection','label-size']);
    assert.equal(rows[5].reason,'context');
    assert.equal(rows[6].reason,'context');
    assert.equal(infer([ask('Clarify whether the results also apply to hardware.')])[0].purpose,null);
  });
  test('多目的、否定、不同句拼接和仅有背景拒判，保留完整长句',()=>{
    const rows=infer([ask(estimator+' '+controller),ask('Specify the data split and report the sample count.'),
      ask('Do not increase the figure font size.'),ask('无需解释为何选择该控制器。'),
      ask('Explain the result. A trained estimator was used.'),
      {comment:'Please explain.',quote:estimator,category:'visual'},ask('Check the units.'),
      ask('Context. '.repeat(1800)+controller)]);
    assert.deepEqual(rows.map(r=>r.purpose),[null,null,null,null,null,null,null,'controller-choice']);
    assert.deepEqual(rows[0].candidates,['estimator-choice','controller-choice']);
    assert.deepEqual(rows[1].candidates,['data-split','sample-count']);
  });
}

if(typeof describe==='function')describe('Edition 14 本地用途归属',()=>{
  suite(false,it);
  it('仅复用同版本、同目的的授权案例和纠偏，不能覆盖手填用途、越过隔离或撤销',()=>{
    const dir=tmpDir('purpose');
    try{
      const ws=ReviewWorkspace.open(dir,{mentorId:'a',projectId:'p'});
      const rule={id:'choice',status:'active',severity:'SHOULD_RAISE',content:'Justify the selected approach.'};
      ws.publicStore={getNode:id=>id===rule.id?rule:undefined};
      const key=targetKey(rule),model='primary';
      const manuscript=()=>ws.importText({title:'Robot',pages:[['A single experiment.']]});
      const paper=manuscript();
      const note={id:'n',source:'ai',status:'pending',text:estimator,originalAiText:estimator,category:'science',
        excerpt:'A single experiment.',x:.2,y:.4,page:1,criterionId:rule.id,targetKey:key,purpose:'alternative'};
      ws.update(paper.id,p=>{p.status='waiting_for_check';p.annotations=[note];});
      ws.saveAnnotations(paper.id,[{...note,status:'accepted'}]);
      const [issue]=ws.recordCorrection(paper.id,{annotationId:'n',issues:[{key:'mapping',outcome:'open'}]});
      ws.finalizeReview(paper.id);
      const [draft]=ws.listCases();
      const next=manuscript();
      const hits=[coarse(estimator),coarse(controller),ask(estimator),{...ask(estimator),purpose:'controller-choice'},
        coarse(estimator+' '+controller)].map(h=>({...h,rule,targetKey:key}));
      const lookup=(items=[])=>ws.memory.localEvidence(next,ws.publicStore,hits,items,{model});
      assert.ok(lookup().every(r=>!r.caseIds.length));
      ws.decideCase(draft.id,{relation:'SATISFIES_PASS',task:'science',stage:'draft',purpose:'estimator-choice'});
      const pref=ws.proposePreference(paper.id,issue.id,{stage:'draft',task:'science',trigger:'A map',attention:'Justification',
        pass:'Choice is explained',exception:'Not used'});
      ws.approvePreference(pref.id,{allowModel:true,model});
      const items=ws.reviewMemory(next.id,{forModel:true,model});
      const result=lookup(items);
      assert.deepEqual(result.map(r=>r.passIds),[[draft.id],[],[draft.id],[],[]]);
      assert.deepEqual(result.map(r=>r.correctionIds),[[issue.id],[],[issue.id],[],[]]);
      rule.content='Updated requirement';
      assert.ok(lookup(items).every(r=>!r.caseIds.length && !r.correctionIds.length));
      rule.content='Justify the selected approach.';
      ws.revokePreference(pref.id);
      ws.decideCase(draft.id,'revoke');
      assert.ok(lookup(items).every(r=>!r.caseIds.length && !r.correctionIds.length));
    }finally{fs.rmSync(dir,{recursive:true,force:true});}
  });
});
module.exports={suite};
