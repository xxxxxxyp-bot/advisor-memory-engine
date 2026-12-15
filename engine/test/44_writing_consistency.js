'use strict';
const assert=require('node:assert/strict');
const {checkConsistency}=require('../src/writing_consistency');
const training={id:15,category:'reproducibility',refs:['p6#2','p7#1'],
  comment:'Indicate whether the compared policies used the same demonstrations.'};
const speed={id:21,refs:['p7#1'],comment:'Report the inference time.'};
const evidence={'p7#1':'The paired policies used the same initial conditions in each trial.',
  'p7#2':'The parameters were fixed during evaluation.'};
const check=(comment,science=[training,speed],passages=evidence)=>
  checkConsistency({comment,refs:Object.keys(passages)},science,passages);

describe('Cross-checking the evidence for opening edits',()=>{
  it('finds an assertion inside editorial directions even when the proposed question is safe',()=>{
    const edits='Name the paired policies, differing only by the added feedback. Suggested question: Does feedback improve accuracy?';
    const report=check(edits);
    assert.deepEqual(report.matches.map(m=>m.id),[15,21]);
    assert.deepEqual(report.matches[0].sharedRefs,['p7#1']);
    assert.deepEqual(report.risks.map(r=>r.code),['single-factor']);
    assert.deepEqual(report.risks[0].related,[0]);
    assert.match(report.risks[0].claim,/differing only/);
    assert.match(report.revision,/variants/);
    assert.deepEqual(check('In paired trials, does adding feedback improve accuracy?').risks,[]);
    assert.equal(check('In paired trials, does adding feedback improve accuracy?').revision,'');
  });
  it('allows a question, an explicit condition or caution, never using these as evidence of parity',()=>{
    for(const t of ['Is the filter the sole difference?', 'Ask whether the variants shared training data.',
      'Do not assume the only difference is the filter.', 'If the training sets are identical, describe the split.',
      '若两种方法共用示范数据，说明如何划分。','请核对两组的训练集是否相同。','不能认为这两组的唯一区别是滤波器。']){
      assert.deepEqual(check(t).risks,[],t);
    }
    const claim='Both models used identical training sets.';
    assert.equal(check(claim,[],{x:'It is unknown whether both models used identical training sets.'}).risks[0].code,'training-parity');
  });
  it('handles Chinese and English requests and the stored annotation format',()=>{
    const hit={id:'abc',status:'pending',text:'两组训练集是否相同？说明划分方式。',evidenceRefs:['p7#1']};
    for(const t of ['唯一的区别是滤波器。','两种策略共用同一批示范数据。','其余设置完全一致。',
      'The two methods are otherwise identical.', 'The models used the same demonstrations.']){
      const report=check(t,[{...hit,status:'rejected'},hit,{...hit,writingRuleId:'W05'}]);
      assert.deepEqual(report.matches.map(m=>m.index),[1]);
      assert.deepEqual(report.risks[0].related,[1]);
    }
    const impact=checkConsistency({text:'Compare both variants.',rationale:'The weights are identical.'});
    assert.equal(impact.risks[0].code,'training-parity');
  });
  it('distinguishes frozen parameters from fixed commands and preserves actual state-dependent behaviour',()=>{
    const source={a:'A frozen model predicts a reference velocity from each current state.'};
    for(const t of ['Add: "The frozen planner fixes the nominal endpoint." Do not mention priority.',
      'The output remains fixed.', '由于参数冻结，输出保持不变。']){
      assert.equal(check(t,[],source).risks[0].code,'constant-output');
    }
    for(const t of ['The frozen planner supplies a nominal endpoint at each step.',
      'Do not infer a fixed action from fixed weights.','策略权重冻结，根据当前状态输出名义指令。']){
      assert.deepEqual(check(t,[],source).risks,[]);
    }
  });
  it('requires a positive statement in cited evidence and retains a scientific objection on the same evidence',()=>{
    const claim='The models differ only in their input channels.';
    const edit={comment:claim,refs:['p7#1']};
    assert.deepEqual(checkConsistency(edit,[],{'p7#1':claim}).risks,[]);
    assert.equal(checkConsistency(edit,[],{...evidence,'p3#9':claim}).risks.length,1);
    assert.equal(checkConsistency(edit,[training],{'p7#1':claim}).risks.length,1);
    assert.deepEqual(checkConsistency(edit,[speed],{'p7#1':claim}).risks,[]);
  });
  it('uses cross-language topics as context, never as sole ground to overrule direct evidence',()=>{
    const claim='Both policies use the same demonstrations.';
    const report=check(claim,[{id:1,comment:'两组是否共用示范数据？',refs:['p9#1']},speed],{a:claim});
    assert.deepEqual(report.matches.map(m=>m.id),[1]);
    assert.deepEqual(report.matches[0].sharedRefs,[]);
    assert.deepEqual(report.risks,[]);
  });
});
