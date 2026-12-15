'use strict';
const assert=require('node:assert/strict');
const {reasksRecord}=require('../tools/check_gripper_regression');
const {inspectProtocol}=require('../src/protocol_review');
const {verifyRoles}=require('../src/protocol_roles');
const {resolveProtocol}=require('../src/protocol_resolution');
const sourceQuote=(s,q)=>s.includes(q)?q:null;
const failure=()=>'unavailable';
function state(manuscript){
  return {manuscript,blocks:new Map(Object.entries(manuscript).map(([k,text])=>[k,{block:{text},page:1}])),
    records:new Map(),accepted:new Map(),coverage:{controllerFacts:[]},unreadPages:[]};
}
describe('Evidence from the same experiment',()=>{
  it('normalizes single block role references and rejects ambiguous types',async()=>{
    const m={a:'The calibrated onboard angle estimate controls motion.',b:'The fixed camera is for evaluation only.'};
    for(const ref of [['a'],['a','b'],[['a']],null]){
      const s=state(m);
      await verifyRoles(s,{ask:async()=>[{key:'observer',ref,status:'missing',quote:m.a,reason:'Sensor unknown.'}],sourceQuote,failure});
      const valid=Array.isArray(ref)&&ref.length===1&&ref[0]==='a';
      assert.equal(s.accepted.size,Number(valid));
      if(valid)assert.equal(s.coverage.roleReview.checks[0].ref,'a');
    }
  });
  it('rechecks a misplaced policy citation with the same reader and never infers a missing count from an outage',async()=>{
    const manuscript={a:'The frozen policy learns demonstration residuals.',b:'We compared policies across 8 conditions.',c:'Calibration protocol.'};
    for(const success of [true,false]){
      const checked=[];
      const a=await inspectProtocol({manuscript,models:['a','b'],facts:[],failure,ask:async(i,{leads},partition,route)=>{
        if(Object.keys(leads).length===1){
          checked.push([route,Object.keys(leads)]);
          if(!success)throw Error('secret');
          return [{field:'count',status:'missing',ref:['a'],reason:'Size unknown.'}];
        }
        return Object.keys(leads).map(field=>({field,status:'missing',ref:field==='count'&&route?'c':'a',reason:'Test.'}));
      }});
      assert.deepEqual(checked,[['peer-protocol',['count']]]);
      assert.equal(a.missing.includes('count'),success);
      assert.ok(a.missing.includes('split'));
      assert.ok(!JSON.stringify(a).includes('secret'));
    }
  });
  it('separates a frozen base, paired evaluation and post-release criteria from actual training data and timing',async()=>{
    const m={a:'A frozen BC policy provides the base. We learn demonstration residuals.',
      b:'Policies were paired across prespecified conditions.',c:'Final evaluation includes a post-release test.',
      d:'The closure speed limit is fixed.'};
    const refs={shared:'a',overlap:'b',phases:'c'};
    for(const supplied of [false,true]){
      const s=state(supplied?{...m,e:'The policies used the same demonstrations. Release starts after settling.'}:m);
      const audit={missing:[],unresolved:Object.keys(refs),leads:{},readers:[{checks:{}},{checks:{}}]};
      for(const [key,ref] of Object.entries(refs)){
        audit.leads[key]={anchor:ref,refs:[ref]};
        for(const r of audit.readers)r.checks[key]={status:'reported',ref,quote:m[ref]};
      }
      await resolveProtocol(s,audit,{failure,sourceQuote,ask:async(i,{work})=>work.map(({key,anchor:ref})=>({
        key,ref,quote:m[ref],status:key==='overlap'?'missing':'reported',
        reason:key==='phases'?'Release timing follows from rate limits.':'The paper never states that the training demonstrations are identical.'
      }))});
      assert.deepEqual(audit.missing,supplied?['overlap']:['shared','overlap','phases']);
    }
  });
  it('flags repeated record counts for the forecast without swallowing other evaluation cohorts',()=>{
    const m={a:'Forecast target times from one record.',b:'On held-out simulation trajectories, F1 improved.',c:'We used four perturbation datasets.'};
    const probe=(text,ref)=>reasksRecord({text,evidenceRefs:[ref]},m);
    assert.ok(probe('Give the record count for the forecast.','a'));
    assert.ok(probe('How many records were used?','a'));
    assert.ok(probe('How many records for the forecast and the held-out trajectories?','b'));
    assert.ok(!probe('Are the held-out trajectories segments from a smaller number of records?','b'));
    assert.ok(!probe('Report record counts for the fitting datasets and held-out conditions.','c'));
    assert.ok(probe('Report record counts for the fitting datasets and held-out conditions.','a'));
  });
});

describe('References, equations and instrument provenance',()=>{
  it('does not treat an equation borrowed from another controller as a proven mapping for a displacement command',async()=>{
    const a='The test used a displacement reference and a speed limit.';
    for(const b of ['The other system uses force feedback.','The slider displacement reference follows Eq. (2).','The displacement tracking controller uses the following gain.']){
      const s=state({a,b});
      const check={ref:'a',quote:a};
      const audit={leads:{closure:{anchor:'a',refs:['a']}},readers:['reported','missing'].map(status=>({checks:{closure:{...check,status}}})),
        missing:[],unresolved:['closure']};
      await resolveProtocol(s,audit,{sourceQuote,failure,ask:async()=>[{key:'closure',...check,status:'reported',
        reason:'The controller is assumed to use the feedback gain in Eq. (2).'}]});
      assert.equal(audit.missing.includes('closure'),b.startsWith('The other'));
    }
  });
  it('requires an identified measurement source when a reviewer relies solely on the word calibrated',async()=>{
    const a='A calibrated onboard angle estimate drives the update.';
    for(const known of [false,true]){
      const s=state({a,b:'The fixed camera is for evaluation only.',c:known?'The onboard angle estimate is obtained from an encoder.':'The other sensors are digital.'});
      await verifyRoles(s,{sourceQuote,failure,ask:async()=>[{key:'observer',status:'reported',ref:'a',quote:a,
        reason:'The sensor type is not specified. Calibration follows from the word calibrated.'}]});
      assert.equal(s.accepted.size,known?0:1);
    }
  });
});
