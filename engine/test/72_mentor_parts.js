'use strict';
const assert=require('node:assert/strict');
const {splitPurposes}=require('../src/mentor_parts');

function suite(rust,test){
  function split(comment,options={}){
    const input=Object.freeze({comment,...options});
    const [parts]=splitPurposes([input],{rust});
    assert.ok(parts.length);
    assert.equal(new Set(parts.map(p=>p.key)).size,parts.length);
    let end=0;
    for(const p of parts){
      assert.ok(p.start>=end && p.end>=p.start);
      assert.equal(p.text,comment.slice(p.start,p.end));
      assert.ok(comment.includes(p.context) && p.context.includes(p.text));
      end=p.end;
    }
    return parts;
  }
  const keys=parts=>parts.map(p=>p.key);

  test('共享量词仍区分独立对象，分组单位、各类计数和数据复用各自核对',()=>{
    const parts=split('Report the number of devices and runs per group, the training split by device, '+
      'the class-balanced accuracy and the confusion matrix. Confirm whether any validation recordings were also used during training.');
    assert.deepEqual(keys(parts),['sample-count:specimen','sample-count:trial','data-split',
      'balanced-accuracy','confusion-matrix','split-overlap']);
    assert.equal(parts[1].text,'runs per group');
    assert.ok(parts[1].context.includes('number of devices'));
    const cases=split('State the source and number of demonstrations. Confirm whether a scene or trajectory from evaluation '+
      'contributed to training. State whether both models received the same data.');
    assert.deepEqual(keys(cases),['data-source','sample-count:demonstration','split-overlap','shared-data']);
    assert.match(cases[2].text,/scene or trajectory/);
  });
  test('数量与交叉分配不同，括号内例子和共同限定不独立成项',()=>{
    const a=split('Describe the data split unit (by subject, device, or trial), the number of test trajectories, '+
      'and the per-category sample counts including outliers.');
    assert.deepEqual(keys(a),['data-split','sample-count:trajectory','sample-count:sample']);
    assert.match(a[0].text,/subject, device, or trial/);
    assert.match(a[2].text,/including outliers/);
    const b=split('Give the allocation of the 1,200 trials across frequency × voltage × material.');
    assert.deepEqual(keys(b),['trial-allocation']);
    assert.deepEqual(keys(split('请说明示范数据来源和样本数量。请报告训练、验证和测试集的划分单位。')),
      ['data-source','sample-count:sample','data-split']);
  });
  test('保留可替代答案与条件，未将可选改写强制化',()=>{
    const parts=split('Report split sizes for training, validation and testing. '+
      'Confirm that evaluation did not affect model selection; if it did, relabel the score. '+
      'Report independent evaluation results, or explain why none exist.');
    assert.deepEqual(keys(parts),['split-size','test-independence','conditional-label','independent-result']);
    assert.deepEqual(parts.map(p=>p.conditional),[false,false,true,false]);
    assert.deepEqual(parts.map(p=>p.alternative),[false,false,false,true]);
    assert.match(parts[2].text,/^if it did/);
    assert.match(parts[3].text,/or explain why none exist/);
    const parameters=split('State the damping gain (K) and target torque (τ), or how they were selected. Explain the saturation limits.');
    assert.deepEqual(keys(parameters),['controller-parameters:gain','controller-parameters:reference','parameter-bounds']);
    assert.ok(parameters[0].alternative && parameters[0].context.includes('how they were selected'));
  });
  test('不拆枚举、否定或图号，区分标记含义、统计对象、假设与验证范围',()=>{
    const figure=split('Explain what the symbols in Fig. 2.1 represent (e.g., a trial, an average), '+
      'and which samples were used for the MAE and RMSE.');
    assert.deepEqual(keys(figure),['marker-meaning','metric-population']);
    const model=split('State the kinematic assumption, its fidelity over the commanded velocity range, '+
      'and the uncertainty in the final estimate. No new tests are necessary.');
    assert.deepEqual(keys(model),['model-assumption','validation-scope','uncertainty']);
    assert.match(model.at(-1).text,/No new tests/);
    const damage=split('Describe the damage (component, e.g., cable or connector), the collision speed and conditions. '+
      'Confirm whether the second design was tested under equivalent impact conditions.');
    assert.deepEqual(keys(damage),['damage-description','impact-speed','impact-conditions','comparison-conditions']);
  });
  test('不同目的的键与位置无关，保留明确授权的范围和无法判断的原文',()=>{
    const first=split('State the feedback gain. Report the trial count.');
    const second=split('Report the trial count. State the feedback gain. Report the trial count.');
    assert.deepEqual(keys(second),[first[1].key,first[0].key,first[1].key+'#2']);
    const long='☃ '.repeat(16000)+'Unclassified text.';
    assert.equal(split(long)[0].text,long);
    assert.deepEqual(keys(split('State the feedback gain and target force.',{purpose:'manual-check'})),['manual-check']);
    assert.deepEqual(keys(split('Explain why an estimator was chosen and state the operating range.',
      {purpose:'alternative',coarsePurpose:'alternative'})),['estimator-choice','operating-scope']);
    assert.deepEqual(splitPurposes([],{rust}),[]);
    assert.equal(split('')[0].purpose,null);
  });
}
if(typeof describe==='function')describe('Edition 14 复合修改目的拆分',()=>suite(false,it));
module.exports={suite};
