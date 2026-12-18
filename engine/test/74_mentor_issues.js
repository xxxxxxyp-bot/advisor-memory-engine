'use strict';
const assert=require('node:assert/strict');
const {ReviewWorkspace}=require('../src/review_workspace');
const {targetKey}=require('../src/review');
const {buildIssueIndex}=require('../src/mentor_issues');
const quote='On eight held-out trajectories, the error decreased.';
const comment='Report the number of held-out trajectories and the per-class sample counts. Confirm whether any trajectory or scene from the held-out set contributed to estimator training.';
const key='sample-count:trajectory';
const sample={annotationId:'a',key,outcome:'resolved',reason:'The trajectory count is explicit.',evidence:[{ref:'p1#0',quote}]};
const isolated=()=>ReviewWorkspace.open(tmpDir('issues'),{mentorId:'teacher',projectId:'research',rustMemory:false});
function attach(ws,{parent,text=comment,excerpt=quote,extra={},anchor=excerpt}={}){
  const {id}=ws.importText({title:'Study',pages:[[anchor,'Another experimental setting.']],previousPaperId:parent});
  ws.update(id,p=>{
    p.status='waiting_for_check';
    p.annotations=[{id:'a',page:1,x:.1,y:.1,text,originalAiText:text,source:'ai',excerpt,status:'pending',
      category:'science',evidenceRefs:['p1#0'],...extra}];
  });
  return id;
}
const issues=(ws,id)=>ws.reviewPlan(id).units[0].members[0].issues||[];
const finish=(ws,id)=>{
  ws.saveAnnotations(id,ws.get(id).annotations.map(a=>({...a,status:'accepted'})));
  ws.finalizeReview(id);
};
function approved(ws,id,opts={}){
  const p=ws.proposeIssue(id,{...sample,...opts});
  ws.decideIssue(id,p.id,'approve');
  return p;
}

describe('Edition 14 本地逐项证据索引与纠偏',()=>{
  it('仅处理已有科学问题，数量不回答划分、类别或泄漏，未决批注不能导出',async()=>{
    const ws=isolated(),id=attach(ws),original=ws.get(id).annotations;
    let calls=0;
    await ws.recheckReview(id,{issueIndex:true,callLlm:async()=>{calls++;throw Error()}});
    assert.equal(calls,0);
    assert.deepEqual(ws.get(id).annotations,original);
    const list=issues(ws,id);
    assert.deepEqual(list.filter(x=>x.finding==='answer-candidate').map(i=>i.key),[key]);
    assert.ok(list.some(i=>i.key==='split-overlap/scene'));
    assert.ok(list.every(i=>i.text===comment.slice(i.start,i.end)&&(!i.focus||i.text.includes(i.focus))));
    assert.equal(ws.reviewPlan(id).requiredDecisions,1);
    assert.throws(()=>ws.finalizeReview(id),/incomplete/);
    for(const patch of [{category:'writing'},{category:'visual'},{writingRuleId:'intro'},{memoryOnly:true},{text:'Changed'}]){
      const other=attach(ws,{extra:patch});
      assert.equal(ws.indexIssues(other).built,0);
    }
  });
  it('按稿件与逐条批注指纹复用，文本或请求改变立刻失效，旧快照不能批准',()=>{
    const ws=isolated(),id=attach(ws),p=ws.get(id);
    const first=ws.indexIssues(id),updatedAt=ws.get(id).updatedAt;
    assert.equal(first.built,1);
    assert.equal(ws.indexIssues(id).reused,1);
    assert.equal(ws.get(id).updatedAt,updatedAt);
    assert.throws(()=>ws.indexIssues(id,{baseUpdatedAt:p.updatedAt}),/changed/);
    const draft=ws.proposeIssue(id,sample);
    ws.update(id,p=>{p.pages[0].textBlocks[1].text+=' New text.';});
    assert.deepEqual(issues(ws,id),[]);
    assert.throws(()=>ws.decideIssue(id,draft.id,'approve'),/Stale/);
    assert.equal(ws.indexIssues(id).built,1);
    assert.throws(()=>ws.decideIssue(id,draft.id,'approve'),/Stale/);
    ws.update(id,p=>{p.annotations[0].originalAiText=p.annotations[0].text=comment+' Indicate the limitations.';});
    assert.equal(ws.indexIssues(id).built,1);
  });
  it('同一锚点不同请求不共用，否定、范围不明、关键警告均不作直接答案',()=>{
    const ws=isolated();
    for(const options of [{excerpt:'We did not use eight held-out trajectories.'},
      {excerpt:'On eight test trajectories, the error decreased.'},
      {extra:{visualConflict:true}},{extra:{severity:'MUST_BLOCK'}},{extra:{peerWarning:true}}]){
      const id=attach(ws,options);ws.indexIssues(id);
      assert.ok(issues(ws,id).every(p=>p.finding!=='answer-candidate'));
    }
    const pages=[{pageNumber:1,textBlocks:[{text:quote}]}];
    const a={annotationId:'1',category:'science',anchor:'p1#0',refs:['p1#0'],quote,comment};
    const b={...a,annotationId:'2',comment:'Explain the alternative.'};
    const first=buildIssueIndex(pages,[a,b],{rust:false});
    const next=buildIssueIndex(pages,[{...b,comment:'Explain the rotational dynamics.'},a],{rust:false,previous:first.index});
    assert.equal(next.built,1);assert.equal(next.reused,1);
    assert.deepEqual(next.index.entries[1],first.index.entries[0]);
  });
  it('无效证据、伪造键、模型授权、同级冲突不能写入，审批可撤销并重新纠偏',()=>{
    const ws=isolated(),id=attach(ws);ws.indexIssues(id);
    for(const patch of [{key:'forged'},{scope:'project'},{reason:''},{evidence:[]},{allowModel:true},
      {evidence:[{ref:'p1#1',quote}]}])assert.throws(()=>ws.proposeIssue(id,{...sample,...patch}));
    const draft=ws.proposeIssue(id,sample);
    assert.equal(ws.proposeIssue(id,sample).id,draft.id);
    assert.ok(issues(ws,id).every(i=>!i.mentor));
    ws.decideIssue(id,draft.id,'reject');
    assert.throws(()=>ws.decideIssue(id,draft.id,'approve'));
    const accepted=approved(ws,id);
    assert.notEqual(accepted.id,draft.id);
    assert.throws(()=>ws.proposeIssue(id,{...sample,outcome:'open'}),/previous/);
    const other=approved(ws,id,{key:'split-overlap/scene',outcome:'open',evidence:[]});
    assert.deepEqual(issues(ws,id).filter(i=>i.mentor).map(i=>i.mentor.outcome),['resolved','open']);
    ws.decideIssue(id,accepted.id,'revoke');
    assert.throws(()=>ws.decideIssue(id,accepted.id,'approve'));
    assert.deepEqual(issues(ws,id).filter(i=>i.mentor).map(i=>i.mentor.id),[other.id]);
    assert.deepEqual(ws.reviewMemory(id,{forModel:true,model:'test'}),[]);
    assert.equal(ws.get(id).annotations[0].status,'pending');
    assert.equal(ws.history().filter(r=>r.type==='issueProposal').length,3);
  });
  it('返修中只复用对应子项作为参考，跨稿、异项目、异请求不串案，撤销即时投影',()=>{
    const ws=isolated(),id=attach(ws);ws.indexIssues(id);
    const draft=approved(ws,id);
    finish(ws,id);
    const next=attach(ws,{parent:id});
    ws.indexIssues(next);
    assert.deepEqual(issues(ws,next).filter(i=>i.references).map(i=>i.key),[key]);
    assert.ok(issues(ws,next).every(i=>!i.mentor));
    for(const opts of [{},{parent:id,excerpt:'On three held-out trajectories, the error decreased.'},
      {parent:id,text:comment.replace('number','distribution')}]){
      const other=attach(ws,opts);ws.indexIssues(other);
      assert.ok(issues(ws,other).every(i=>!i.references));
    }
    const other=ReviewWorkspace.open(ws.archive,{mentorId:'teacher',projectId:'different',rustMemory:false});
    assert.equal(other.history().length,0);
    assert.throws(()=>other.decideIssue(id,draft.id,'revoke'),/not found/);
    ws.decideIssue(id,draft.id,'revoke');
    assert.ok(issues(ws,next).every(i=>!i.references));
  });
  it('跨稿需要明确项目授权、相同原句与有效判据版本',()=>{
    const ws=isolated();
    const rule={type:'criterion',id:'rule',content:'Sample counts.',status:'active',severity:'SHOULD_RAISE'};
    ws.publicStore={getNode:id=>id===rule.id?rule:null};
    const extra={criterionId:rule.id,targetKey:targetKey(rule)};
    const source=attach(ws,{extra});ws.indexIssues(source);
    approved(ws,source,{scope:'project'});
    const other=attach(ws,{extra});ws.indexIssues(other);
    assert.ok(issues(ws,other).every(i=>!i.references));
    finish(ws,source);
    assert.deepEqual(issues(ws,other).filter(i=>i.references).map(i=>i.key),[key]);
    const revision=attach(ws,{parent:source,extra});ws.indexIssues(revision);
    assert.ok(issues(ws,revision).every(i=>!i.references));
    rule.status='superseded';
    assert.ok(issues(ws,other).every(i=>!i.references));
  });
  it('独立的后续问题变化不覆盖原子项，改变限定语或重复引文时弃权',()=>{
    const ws=isolated(),id=attach(ws);ws.indexIssues(id);
    approved(ws,id);finish(ws,id);
    const next=attach(ws,{parent:id,text:comment.split('. ')[0]+'.'});
    ws.indexIssues(next);
    assert.deepEqual(issues(ws,next).filter(i=>i.references).map(i=>i.key),[key]);
    ws.update(next,p=>{p.pages[0].textBlocks[1].text=quote;});
    ws.indexIssues(next);
    assert.ok(issues(ws,next).every(i=>!i.references));
    const changed=attach(ws,{parent:id,text:'Describe the hardware setting. '+comment});
    ws.indexIssues(changed);
    assert.ok(issues(ws,changed).every(i=>!i.references));
  });
  it('重置原意见使未审批和已批准的子项失效，来源正文变化不会在结稿后复活',()=>{
    const ws=isolated(),id=attach(ws);ws.indexIssues(id);
    approved(ws,id);
    const pending=ws.proposeIssue(id,{...sample,key:'split-overlap/scene',outcome:'open',evidence:[]});
    ws.saveAnnotations(id,ws.get(id).annotations.map(a=>({...a,status:'reset'})));
    assert.ok(issues(ws,id).every(i=>!i.mentor));
    assert.throws(()=>ws.decideIssue(id,pending.id,'approve'),/Stale/);
    approved(ws,id);
    ws.update(id,p=>{p.pages[0].textBlocks[1].text='Corrections to the current study.';});
    ws.indexIssues(id);
    finish(ws,id);
    const next=attach(ws,{parent:id});ws.indexIssues(next);
    assert.ok(issues(ws,next).every(i=>!i.references));
  });
  it('被替代的判据不能用于稿内或同稿返修，旧纠偏仍可撤销',()=>{
    const ws=isolated();
    const rule={type:'criterion',id:'rule',content:'Reproduction.',status:'active',severity:'SHOULD_RAISE'};
    ws.publicStore={getNode:id=>id===rule.id?rule:null};
    const extra={criterionId:rule.id,targetKey:targetKey(rule)};
    const source=attach(ws,{extra});ws.indexIssues(source);
    const draft=approved(ws,source);
    rule.status='superseded';
    assert.ok(issues(ws,source).every(i=>!i.mentor));
    rule.status='active';finish(ws,source);
    const rev=attach(ws,{extra,parent:source});ws.indexIssues(rev);
    assert.equal(issues(ws,rev).filter(i=>i.references).length,1);
    rule.status='superseded';
    assert.ok(issues(ws,rev).every(i=>!i.references));
    ws.decideIssue(source,draft.id,'revoke');
  });
  it('旧版整条放行建议遇到部分未决或导师要求追问时降为参考',()=>{
    const ws=isolated(),id=attach(ws);
    ws.update(id,p=>{p.reviewId='r';});
    ws.memory.commit([{type:'review',id:'r',paperId:id,decisions:[{annotationId:'a',status:'pass',
      sufficiency:'complete',verification:{answers:[{}]},evidence:[{quote}]}]}]);
    const status=()=>ws.reviewPlan(id).units[0].members[0].decisions[0].status;
    assert.equal(status(),'pass');
    ws.indexIssues(id);approved(ws,id);
    assert.equal(status(),'reference');
    approved(ws,id,{key:'split-overlap/scene',outcome:'open',evidence:[]});
    assert.equal(status(),'reference');
    assert.equal(ws.history().find(r=>r.id==='r').decisions[0].status,'pass');
  });
  it('逐项检索不会把其他意见的补充来源交给当前问题',()=>{
    const {localSource}=require('../src/mentor_issues');
    const index=localSource({hash:'h',entries:[
      {annotationId:'a',issues:[{candidates:['p1#0']},{candidates:['p2#0']}]},
      {annotationId:'b',issues:[{candidates:['p2#1']}]}]});
    assert.deepEqual(index.byAnnotation.get('a'),[{refs:['p1#0']},{refs:['p2#0']}]);
    assert.deepEqual(index.byAnnotation.get('b'),[{refs:['p2#1']}]);
  });
});
