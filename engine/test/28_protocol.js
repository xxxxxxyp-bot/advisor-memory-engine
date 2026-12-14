'use strict';
const assert=require('node:assert/strict');
const {auditWholeComments}=require('../src/global_review');
const {inspectProtocol,applyProtocol,protocolLeads}=require('../src/protocol_review');
const {resolveProtocol}=require('../src/protocol_resolution');
const {verifyRoles}=require('../src/protocol_roles');
const {applyExperimentalScope}=require('../src/experimental_scope');
const exact=(s,q)=>q&&s.includes(q)?q:null;
const failure=()=>'unavailable';
function state(manuscript){
  return {manuscript,blocks:new Map(Object.entries(manuscript).map(([k,text])=>[k,{block:{text},page:1}])),
    records:new Map(),accepted:new Map(),coverage:{controllerFacts:[]},unreadPages:[]};
}
const observed={
  'p1#2':'The frozen policy learns demonstration residuals.',
  'p3#1':'We compared policies across 26 prespecified terrain conditions. Policy checkpoints were selected by',
  'p3#2':'3','p4#0':'validation error. All weights were fixed during evaluation.',
  'p6#0':'A separate contact estimator used nine held-out trajectories.'
};
const dual={models:['a','b'],facts:[],failure};
const answer=async(m,q)=> (await auditWholeComments(async()=>[{id:0,status:'partial',ref:'p3#1',quote:q,
  answer:'Metric known.',availability:'mixed',gap:'Unit missing.',impact:'Interpretation.',residual:'Specify the split.'}],
  m,[{id:0}])).get(0);
const rows=(leads,status='missing')=>Object.entries(leads).map(([field,q])=>({field,ref:q.anchor,status,reason:'Study checked.'}));
describe('Protocol evidence and independent questions',()=>{
  it('reconstructs only a unique contiguous page boundary and saves both exact source spans',async()=>{
    const q='Policy checkpoints were selected by validation error.';
    const a=await answer(observed,q);
    assert.equal(a.verified,true);
    assert.equal(a.originalQuote,q);
    assert.deepEqual(a.quoteParts,[{ref:'p3#1',quote:'Policy checkpoints were selected by'},{ref:'p4#0',quote:'validation error.'}]);
    for(const m of [{...observed,'p3#2':'some other paragraph'},{...observed,'p4#0':'prior validation error.'},
      {...observed,'p5#0':observed['p3#1'],'p6#1':observed['p4#0']}])
      assert.equal((await answer(m,q)).verified,false);
    assert.equal((await answer(observed,q.replace('validation','test'))).verified,false);
  });
  it('requires actual policy fitting and comparison context, not merely a held-out estimator or prior work',()=>{
    assert.deepEqual(protocolLeads({'p1#1':observed['p6#0']},[]),{});
    assert.deepEqual(protocolLeads({...observed,'p1#2':observed['p1#2']+' [12]'},[]),{});
  });
  it('keeps split, evaluation overlap and training parity independent from an unseen-entity rule',async()=>{
    const s=state(observed);
    const routes=[];
    const audit=await inspectProtocol({...dual,manuscript:observed,ask:async(i,{leads},part,route)=>{
      routes.push(route);return rows(leads).map(r=>route?{...r,field:leads[r.field].question}:r);
    }});
    applyProtocol(s,audit);
    assert.deepEqual(routes,[false,'peer-protocol']);
    const note=s.accepted.get(0);
    assert.match(note.comment,/source and number/);
    assert.match(note.comment,/training, validation and evaluation split/);
    assert.match(note.comment,/whether any of the 26 prespecified terrain conditions/);
    assert.match(note.comment,/same demonstrations/);
    assert.doesNotMatch(note.comment,/leakage|retrain/);
    assert.equal(note.rule,undefined);
    assert.ok(note.refs.includes('p4#0')&&!note.refs.includes('p6#0'));
  });
  it('withholds unsupported missing fields on broken citations, disagreement, external data, unread pages and reader outage',async()=>{
    for(const fault of ['wrong','duplicate','reported','external','failed','unread']){
      const s=state(observed);
      const audit=await inspectProtocol({...dual,manuscript:observed,ask:async(i,{leads},part,route)=>{
        if(!route||fault==='unread')return rows(leads);
        if(fault==='wrong')return rows(leads).map(r=>({...r,ref:'p6#0'}));
        if(fault==='duplicate')return rows(leads).concat(rows(leads));
        if(fault==='failed')throw Error('private');
        return rows(leads,fault);
      }});
      if(fault==='unread')s.unreadPages.push(7);
      applyProtocol(s,audit);
      assert.equal(s.accepted.size,0,fault);
      assert.ok(!JSON.stringify(audit).includes('private'));
    }
  });
  it('rejects inference from shared evaluation settings when actual training data are specified elsewhere',async()=>{
    for(const reported of [true,false]){
      const m={...observed,'p5#0':'We compared policies across tasks. The methods shared the scene and seed.'};
      if(reported)m['p5#1']='All policies used the same demonstrations.';
      const s=state(m);
      const a=await inspectProtocol({...dual,manuscript:m,ask:async(i,{leads})=>rows(leads,'reported').map(r=>({...r,ref:'p5#0'}))});
      await resolveProtocol(s,a,{ask:async()=>[{key:'shared',ref:'p5#0',quote:m['p5#0'],status:'reported',
        reason:'The demonstration sharing is not stated.'}],sourceQuote:exact,failure});
      assert.equal(a.missing.includes('shared'),!reported);
    }
  });
  it('requires explicit source evidence to narrow the tracking question without borrowing a policy force limit',()=>{
    for(const known of [true,false]){
      const m={a:'Force tracking runs never invoked protection.',b:'Limit 9 N for policy and real-world evaluation.',
        c:'The duration and force tracking RMSE refer to the final evaluation window here.'};
      if(known)m.d='During force tracking we also used the 9 N limit.';
      const s=state(m);
      s.accepted.set(0,{quote:m.a,anchor:'a',refs:['a','c'],comment:'State the evaluation window for the force-tracking RMSE, whether peaks are aggregated, and which quantity is compared to the 9 N limit.'});
      s.records.set(0,{status:'keep'});
      applyExperimentalScope(s);
      const {comment,refs}=s.accepted.get(0);
      assert.equal(comment.includes('9 N'),known);
      if(!known){assert.ok(refs.includes('b'));assert.match(comment,/bounds.*final window/);}
    }
  });
  it('does not identify a logged command as an input or override an explicit feedback path',()=>{
    for(const feedback of [true,false]){
      const m={a:'Force-vibration-motion signals are encoded as fast tokens.',b:'Contact observations, policy endpoints, and application commands were logged.',c:'40 ms policy cycle.'};
      if(feedback)m.d='Endpoints are fed back as an input.';
      const s=state(m);
      s.records.set(0,{status:'keep'});
      s.accepted.set(0,{quote:m.a,anchor:'a',refs:['a','c'],comment:'Explain how 25 Hz endpoints are aggregated into each fast token.'});
      applyExperimentalScope(s);
      assert.equal(s.accepted.get(0).comment.includes('25 Hz'),feedback);
    }
  });
  it('distinguishes an evaluation camera from the onboard estimator, preserving real sensor definitions',async()=>{
    for(const supplied of [true,false]){
      const m={a:'The calibrated onboard angle estimate controls motion.',b:'The fixed camera is for evaluation only.'};
      if(supplied)m.c='The onboard angle estimate is derived from a shaft encoder.';
      const s=state(m);
      await verifyRoles(s,{ask:async()=>[{key:'observer',ref:'a',status:'reported',quote:m.a,reason:'Likely proprioception.'}],sourceQuote:exact,failure});
      assert.equal(s.accepted.size,supplied?0:1);
      if(!supplied)assert.ok(s.accepted.get(0).peerWarning);
    }
  });
  it('restores a population question only with two calibrated readings and independent source confirmation',async()=>{
    for(const mode of ['summary','explicit','invalid','single']){
      const m={c:'Fig. 5 Error against reference.',s:'RMSE 1.2',r:mode==='explicit'?'A subset of measurements is shown.':'Camera RMSE is 1.2.'};
      const s=state(m);
      s.records.set(0,{id:0,anchor:'c',source:'visual',status:'drop',refs:['c','s'],issue:'Visible gap',peerReview:{
        status:'answered',availability:'known',request:'Which markers?',verified:true,answer:'Likely a subset.',ref:'r',quote:m.r}});
      const read={summaryVerified:true,axesVerified:true,separationVerified:true};
      s.coverage.vision={plots:[{label:'Fig. 5',decisionId:0,dual:mode!=='single',caption:m.c,
        reads:[{...read,model:'a'},{...read,model:'b'}],calibration:{summary:{separated:true}}}]};
      await resolveProtocol(s,null,{ask:async()=>[{key:'plot-0',status:'missing',ref:'c',
        quote:mode==='invalid'?'RMSE 2':m.s,reason:'Population missing.'}],sourceQuote:exact,failure});
      assert.equal(s.accepted.size,mode==='summary'?1:0);
      if(mode==='summary')assert.equal(s.records.get(0).protocolCheck.ref,'s');
    }
  });
});
