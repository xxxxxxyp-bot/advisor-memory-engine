'use strict';
const assert=require('node:assert/strict');
const {flagPendingRestores,reconcileFindings}=require('../src/review_editor');

function review(...paragraphs){
  const manuscript=Object.fromEntries(paragraphs.map((t,i)=>['p'+(i+1)+'#0',t]));
  const blocks=new Map(Object.entries(manuscript).map(([ref,text],i)=>[ref,{page:i+1,block:{text}}]));
  return {manuscript,blocks,records:new Map(),accepted:new Map(),unreadPages:[]};
}
function method(state,id,issue,ref='p1#0'){
  const record={id,issue,anchor:ref,refs:[ref],source:'method-check',status:'drop',
    editorAudit:{status:'drop'},reason:'The application does not trigger the selected rubric.'};
  state.records.set(id,record);
  return record;
}
function hit(state,id,comment,anchor='p1#0',patch={}){
  state.accepted.set(id,{comment,anchor,refs:[anchor],quote:state.manuscript[anchor],...patch});
  state.records.set(id,{id,anchor,status:'keep',refs:[anchor]});
}
function contested(request){
  const answer={verified:true,status:'missing',availability:'unknown',ref:'p1#0',
    quote:'We tested four controllers',residual:request,gap:'Order unknown',impact:'Potential order effects.'};
  return {id:0,anchor:'p1#0',refs:['p1#0'],status:'drop',category:'science',answerAudit:[answer],
    editorAudit:{status:'keep',availability:'unknown',action:request},scopeAudit:{keep:[],reason:'No literal trigger.'}};
}

describe('Independent recovery of contested decisions',()=>{
  it('queues reproducibility gaps once with actual quotes, never publishes them without a peer reply',()=>{
    const s=review('The median relative error was 14.7%.','Training used greater loss weight on translation.',
      'Contact samples were labeled using measured velocity.','Three controllers were tested, including a reference governor.',
      'The denominator N includes all trials.');
    for(const [index,topic] of ['Relative error','Loss weights','Reference labels','Reference governor'].entries())
      method(s,index,topic,'p'+(index+1)+'#0');
    const pending=flagPendingRestores(s);
    assert.equal(pending.length,4);
    for(const row of pending){
      assert.equal(row.status,'unverified');
      assert.equal(row.pendingRestore,true);
      const {quote,ref,request,previousStatus}=row.restoreEvidence;
      assert.ok(s.manuscript[ref].includes(quote));
      assert.equal(previousStatus,'drop');
      assert.ok(request);
    }
    assert.deepEqual(flagPendingRestores(s),[]);
    reconcileFindings(s);
    assert.equal(s.accepted.size,0);
    assert.ok(pending.every(r=>r.pendingRestore));
  });

  it('repairs an ordered ellipsis only from one cited block, preserving the original PDF text',()=>{
    const s=review('Hardware trials used a reference governor.',
      'Three controllers were tested, including normal-\nforce feedback with a reference\ngovernor.');
    const row=method(s,0,'Reference governor');
    row.refs.push('p2#0');
    row.status='unverified';
    row.editorAudit={status:'keep',ref:'p2#0',quote:'Three controllers were tested... normal-force feedback with a reference governor.'};
    const [pending]=flagPendingRestores(s);
    assert.equal(pending.restoreEvidence.ref,'p2#0');
    assert.equal(pending.restoreEvidence.quote,s.manuscript['p2#0']);
    const malformed=review(s.manuscript['p2#0']);
    const bad=method(malformed,0,'Reference governor');
    bad.status='unverified';
    bad.editorAudit={status:'keep',ref:'p1#0',quote:'Three controllers were tested... in orbit.'};
    assert.deepEqual(flagPendingRestores(malformed),[]);
    assert.equal(bad.pendingRestore,undefined);
  });

  it('respects explicit definitions anywhere, unreadable pages, external evidence and prior authoritative answers',()=>{
    const s=review('The median relative error was 14.7%.','Training used greater loss weight on translation.',
      'Contact samples were labeled using measured velocity.','Three controllers were tested, including a reference governor.',
      'Relative error was defined as a ratio of norms. The rotation weight was 4. Velocity threshold was 0.4 m/s. The governor update law is given in Eq. 4.');
    for(const [index,topic] of ['Relative error','Loss weights','Reference labels','Reference governor'].entries())
      method(s,index,topic,'p'+(index+1)+'#0');
    assert.deepEqual(flagPendingRestores(s),[]);
    delete s.manuscript['p5#0'];
    s.unreadPages=[5];
    assert.deepEqual(flagPendingRestores(s),[]);
    s.unreadPages=[];
    for(const d of s.records.values())d.reason='See Supplementary Table S2.';
    s.records.get(0).reason='Answered';
    s.records.get(0).answerAudit=[{verified:true,status:'answered'}];
    assert.deepEqual(flagPendingRestores(s),[]);
  });

  it('separates failed rubric binding from an unanswered operational question and honors later dispositions',()=>{
    const s=review('We tested four controllers in ten trials.');
    const d=contested('Describe trial order across controllers.');
    s.records.set(0,d);
    assert.deepEqual(flagPendingRestores(s),[d]);
    assert.equal(d.restoreEvidence.request,d.editorAudit.action);
    d.status='drop';
    d.reason='Peer located the procedure.';
    reconcileFindings(s);
    assert.equal(d.pendingRestore,undefined);
    assert.deepEqual(flagPendingRestores(s),[]);
    assert.equal(s.accepted.size,0);
  });

  it('does not reopen count, common-cache, visual-only, ungrounded or conclusively answered objections',()=>{
    const s=review('We tested four controllers in ten trials. One batch of 2,800 samples came from one record. All variants used a cache of 0.4 s.');
    for(const [i,question] of ['State the number of records.','Confirm the common 0.4 s cache.',
      'Explain this plot.','State the starting pose.','Clarify controller order.'].entries()){
      const d=contested(question);
      d.id=i;
      if(i===2)d.source='visual';
      if(i===3)d.answerAudit[0].quote='Invented quote';
      if(i===4)d.scopeAudit.reason='This is a reconfirmation of a closed request. No trigger.';
      s.records.set(i,d);
    }
    assert.deepEqual(flagPendingRestores(s),[]);
  });
});

describe('Cross-batch request reconciliation',()=>{
  it('merges relative-error paraphrases with the same source, preserves all evidence, redirects prior merges and is idempotent',()=>{
    const s=review('Median relative error was\n24.7%.','Appendix A');
    hit(s,8,'Specify whether the 24.7% median relative error is per-condition or per-sample and what the metric divides by.');
    hit(s,45,'Define the denominator of the 24.7% relative error and how it was aggregated.','p1#0',
      {refs:['p1#0','p2#0'],visualEvidence:[{page:2,label:'Table'}],visualConflict:true});
    s.records.get(45).source='method-check';
    s.records.set(30,{id:30,status:'merge',targetId:45});
    reconcileFindings(s);
    assert.deepEqual([...s.accepted.keys()],[8]);
    assert.deepEqual(s.accepted.get(8).refs,['p1#0','p2#0']);
    assert.equal(s.accepted.get(8).visualEvidence[0].label,'Table');
    assert.equal(s.accepted.get(8).visualConflict,true);
    for(const id of [30,45]){
      assert.equal(s.records.get(id).status,'merge');
      assert.equal(s.records.get(id).targetId,8);
    }
    const once=structuredClone(s);
    reconcileFindings(s);
    assert.deepEqual(s,once);
  });

  it('keeps independent quantities, separate experiments, distinct metrics and multi-clause followups',()=>{
    const s=review('Median relative error was 24.7%.','Mean relative error was 24.7%.');
    hit(s,0,'Define the denominator and aggregation of the 24.7% relative error.');
    hit(s,1,'Define the denominator and aggregation of the 24.7% relative error.','p2#0');
    hit(s,2,'Define the denominator and aggregation of the 17% relative error.');
    hit(s,3,'Define the denominator and aggregation of the mean relative error.');
    hit(s,4,'Define the denominator and aggregation of the 24.7% relative error. Report the calibration procedure.');
    hit(s,5,'Define the denominator of the qualification rate.');
    reconcileFindings(s);
    assert.equal(s.accepted.size,6);
  });

  it('retains the stronger graded duplicate and never combines two bound criteria',()=>{
    const s=review('The controller uses a feedback gain.');
    hit(s,0,'Please specify the feedback gain.');
    hit(s,1,'Report the feedback gain.','p1#0',{severity:'MUST_BLOCK',rule:{id:'gain'}});
    hit(s,2,'Report the feedback gain.','p1#0',{severity:'SHOULD_RAISE',rule:{id:'other'}});
    reconcileFindings(s);
    assert.deepEqual([...s.accepted.keys()],[1,2]);
    assert.equal(s.records.get(0).targetId,1);
  });
});
