'use strict';
const assert=require('node:assert/strict');
const {explicitEvidence,explicitPass,transferContrasts}=require('../src/writing_explicit');
const request={anchor:'a'};
const roles={verdict:'bridge',releaseId:'R05',kind:'interface',reason:'Which cabin observations and target temperature are shared?',refs:['a','b']};
const compare={...roles,releaseId:'R04',kind:'comparison',reason:'Does smoothing affect traffic delay?'};
const parts={...roles,releaseId:'R06',kind:'logic',reason:'Distinguish the inherited forecast from the added adjustment.'};
const cabin={
  a:'The observer predicts demand using recorded cabin temperature.',
  b:'The regulator selects a desired cabin temperature.'
};
const resolve=(row,opening,q=request)=>explicitEvidence(q,row,opening);

describe('L2 transfer across opening blocks',()=>{
  it('exercises both sides of each synthetic contrast without borrowing content as evidence',()=>{
    const prompts={
      T05:{...roles,reason:'Which observations and targets are used at the depot?'},
      T04:{...compare,reason:'Does the shield reduce noise?'},
      T06:{...parts,reason:'Separate the original fare estimate from the added operation.'}
    };
    assert.ok(Object.isFrozen(transferContrasts));
    for(const example of transferContrasts){
      assert.ok(Object.isFrozen(example));
      const row=prompts[example.id];
      assert.equal(row.releaseId,example.releaseId);
      assert.equal(resolve(row,{a:example.allow}).check,example.id);
      assert.equal(resolve(row,{a:example.raise}),undefined);
    }
  });
  it('recognizes synonymous roles in adjacent cited paragraphs without altering E11',()=>{
    const hit=resolve(roles,cabin);
    assert.deepEqual(hit.refs,['a','b']);
    assert.equal(hit.check,'T05');
    assert.equal(explicitPass(request,roles,cabin),undefined);
    assert.equal(explicitPass(request,roles,cabin,{generalize:true}),hit.reason);
    assert.deepEqual(resolve(roles,cabin,{anchor:'b'}),hit);
    assert.equal(resolve({...roles,refs:['a']},cabin),undefined);
    assert.equal(resolve(roles,{a:cabin.a,aside:'2. Methods',b:cabin.b}),undefined);
    assert.equal(resolve(roles,{a:'The observer estimates demand.',b:cabin.a+' '+cabin.b}),undefined);
    assert.equal(resolve({...roles,reason:'Which compressor settings are shared?'},cabin),undefined);
  });
  it('never joins observations to the wrong subject or context on shared measurement words',()=>{
    const tank={...roles,reason:'Which tank pressure is observed or commanded?'};
    const a='The monitor uses measured tank A pressure to predict leakage.';
    const b='The regulator sets a target for tank A pressure.';
    assert.ok(resolve(tank,{a,b}));
    for(const alt of [b.replace('tank A','tank B'),b.replace('tank A','another tank'),b.replace('sets','does not set'),
      b+' The corresponding readings conflict.'])assert.equal(resolve(tank,{a,b:alt}),undefined);
    assert.equal(resolve(tank,{a:'In simulation, '+a,b:'On hardware, '+b}),undefined);
    assert.equal(resolve(roles,{a:cabin.a,b:cabin.b.replace('cabin','engine')}),undefined);
    assert.equal(resolve({...roles,reason:'The cabin observations conflict with the targets.'},cabin),undefined);
    assert.equal(resolve({...roles,kind:'scope'},cabin),undefined);
    assert.equal(resolve({...roles,verdict:'duplicate'},cabin),undefined);
    assert.equal(resolve({...roles,verdict:'allow'},cabin),undefined);
  });
  it('requires a genuine inference and checks the same object for Chinese claims',()=>{
    const row={...roles,reason:'请区分水库的水位读数和目标设定值。'};
    const a='监测站根据水库甲的实测水位推算入流量。',b='规划器给出水库甲的目标水位。';
    assert.deepEqual(resolve(row,{a,b}).refs,['a','b']);
    for(const alt of [b.replace('甲','乙'),b.replace('甲','甲和水库乙'),b.replace('给出','并未给出')])
      assert.equal(resolve(row,{a,b:alt}),undefined);
    assert.equal(resolve(roles,{...cabin,a:'The estimator displays the measured cabin temperature.'}),undefined);
  });
  it('accepts an actual comparison but protects different interventions, unknown outcomes and scopes',()=>{
    const a='We compare traffic forecasts with and without smoothing.';
    const b='We evaluate if smoothing reduces delay.';
    assert.equal(resolve(compare,{a,b}).check,'T04');
    assert.equal(resolve(compare,{a,b:b.replace('smoothing','retraining')}),undefined);
    assert.equal(resolve(compare,{a,b:'We test whether smoothing is present.'}),undefined);
    assert.equal(resolve(compare,{a:'We compare routes with and without smoothing to test whether rerouting reduces delay.'}),undefined);
    assert.equal(resolve(compare,{a:'We ask whether adding smoothing reduces delay compared with traffic forecasts without smoothing.'}).check,'T04');
    assert.equal(resolve(compare,{a:'We ask whether adding smoothing reduces delay compared with traffic forecasts without rerouting.'}),undefined);
    assert.ok(resolve({...compare,reason:'加入滤波会降低噪声吗？'},{a:'我们比较有无滤波的轨迹。',b:'我们检验滤波是否降低噪声。'}));
  });
  it('passes a redundant base-plus-change request and leaves the independent research question open',()=>{
    const a='We preserve the nominal forecast while learning seasonal corrections.';
    assert.equal(resolve(parts,{a}).check,'T06');
    assert.equal(resolve({...parts,releaseId:'R03'},{a}).check,'T06');
    assert.equal(resolve({...parts,reason:'Why should the added corrections improve the forecast?'},{a}),undefined);
    assert.equal(resolve({...compare,reason:'Does the updated forecast improve on the prior estimate?'},{a}),undefined);
    assert.equal(resolve(parts,{a:'We combine a forecast with seasonal corrections.'}),undefined);
    assert.equal(resolve(parts,{a:'We retain the baseline forecast. The inventory policy adjusts capacity for shortages.'}),undefined);
    const zh={...parts,reason:'请区分原有的预报和新增的修正。'};
    assert.equal(resolve(zh,{a:'我们沿用原有预报，并学习季节性修正。'}).check,'T06');
    assert.equal(resolve(zh,{a:'我们沿用原有预报，并未学习季节性修正。'}),undefined);
  });
});
