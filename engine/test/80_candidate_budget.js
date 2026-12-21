'use strict';
const assert=require('node:assert/strict');
const {applyBudget,validateLimit}=require('../src/candidate_budget');
const {ReviewWorkspace}=require('../src/review_workspace');

function pool(n=24){
  const pages=Array.from({length:n},(_,i)=>({pageNumber:i+1,textBlocks:[{text:'Trial '+i}]}));
  const annotations=pages.map(({pageNumber:page},i)=>{
    const text='Reconcile the inconsistent results for experiment '+i;
    return {id:'ai'+i,page,x:.2,y:.3,source:'ai',status:'pending',text,originalAiText:text,
      category:'science',severity:'SHOULD_RAISE',excerpt:'Trial '+i,evidenceRefs:['p'+page+'#0']};
  });
  return {id:'draft',pages,annotations,reviewCoverage:{}};
}
function apply(p,limit){applyBudget(p,p.reviewCoverage,limit,false);return p;}
function ready(){
  const ws=ReviewWorkspace.open(tmpDir('compact'),{mentorId:'mentor',projectId:'p',rustMemory:false});
  const paper=pool();
  const {id}=ws.importText({title:'Draft',pages:paper.pages.map(p=>[p.textBlocks[0].text])});
  const result=ws.update(id,p=>{
    Object.assign(p,{status:'waiting_for_check',annotations:paper.annotations,reviewCoverage:{}});
    apply(p);
  });
  return {ws,id,result};
}

describe('Edition 14 单稿待审条数',()=>{
  it('默认每稿最多十二条，未入选原文和证据可完整还原，短稿不凑数',()=>{
    const p=pool(),before=structuredClone(p.annotations);
    apply(p);
    assert.equal(p.annotations.length,12);
    assert.ok(p.candidateReserve.every(a=>a.status==='deferred'));
    assert.deepEqual([...p.annotations,...p.candidateReserve.map(a=>({...a,status:'pending'}))].sort((a,b)=>a.page-b.page),before);
    assert.equal(apply(pool(2)).annotations.length,2);
    assert.equal(apply(pool(),null).annotations.length,24);
    for(const value of [0,-1,NaN,Infinity,'5',2.1,false])assert.throws(()=>validateLimit(value),/positive/);
  });
  it('明确阻塞、导师修改、争议和复查任务不因超额移出，手工意见不占名额',()=>{
    const p=pool(),rows=p.annotations;
    rows[11].severity='MUST_BLOCK';rows[12].text='Edited';rows[13].visualConflict=true;
    rows[15].source='manual';rows[16].status='accepted';rows[17].status='rejected';
    p.reviewCoverage.memory=[{annotationId:rows[14].id,kind:'followup'}];
    apply(p,2);
    assert.deepEqual(p.annotations.map(a=>a.id),[11,12,13,14,15,16,17].map(i=>'ai'+i));
    assert.equal(p.reviewCoverage.candidateBudget.overflow,2);
    assert.equal(p.reviewCoverage.candidateBudget.protectedCount,4);
  });
  it('同一要求出现多次仅送审一次，重复的强制阻塞项仍保留',()=>{
    const p=pool();for(const a of p.annotations)a.text=a.originalAiText='核查训练集与评测集的划分是否独立。';
    apply(p);
    assert.equal(p.annotations.length,1);
    assert.equal(p.candidateReserve.length,23);
  });
  it('后备不进入导师决策或记忆，处理已送审意见即可结束审稿',()=>{
    const {ws,id,result}=ready();
    assert.equal(ws.reviewPlan(id).units.flatMap(u=>u.members).length,12);
    assert.ok(!('candidateReserve' in ws.listSummaries()[0]));
    assert.throws(()=>ws.finalizeReview(id),/incomplete/);
    const hidden=result.candidateReserve.map(a=>a.id);
    ws.saveAnnotations(id,result.annotations.map(a=>({...a,status:'rejected'})));
    const p=ws.finalizeReview(id);
    assert.equal(p.status,'finalized');assert.equal(p.candidateReserve.length,12);
    assert.ok(ws.history().every(e=>!hidden.includes(e.annotationId)));
    assert.throws(()=>ws.restoreCandidate(id,hidden[0]),/finalized/);
  });
  it('只能恢复为待审，阻止冒用后备 ID、过期、重复或跨稿恢复',()=>{
    const {ws,id,result:p}=ready(),a=p.candidateReserve[0];
    assert.throws(()=>ws.saveAnnotations(id,[...p.annotations,{...a,source:'manual',status:'saved'}]),/Restore/);
    assert.throws(()=>ws.restoreCandidate('other',a.id),/missing/);
    const prior=ws.history(),restored=ws.restoreCandidate(id,a.id,{baseUpdatedAt:p.updatedAt});
    assert.deepEqual(restored.annotations.find(r=>r.id===a.id),{...a,status:'pending'});
    assert.deepEqual(ws.history(),prior);
    assert.throws(()=>ws.restoreCandidate(id,a.id),/Unknown/);
    assert.throws(()=>ws.restoreCandidate(id,p.candidateReserve[1].id,{baseUpdatedAt:p.updatedAt}),/changed/);
    assert.equal(ws.get(id).candidateReserve.length,11);
  });
});
