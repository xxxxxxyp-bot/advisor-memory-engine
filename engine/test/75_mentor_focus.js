'use strict';
const assert=require('node:assert/strict');
const {focusCandidates}=require('../src/mentor_focus');
const {ReviewWorkspace}=require('../src/review_workspace');

const quote='A private calibration passage.';
function row(id,patch={}){
  const text='Increase the figure font size.';
  return {source:'ai',status:'pending',id:'a'+id,text,originalAiText:text,page:1,excerpt:quote,x:.3,y:.4,
    category:'visual',purpose:'figure-readability',severity:'SHOULD_RAISE',evidenceRefs:['p1#0'],...patch};
}
function fixture(n=28){
  const annotations=Array.from({length:n},(_,i)=>row(i));
  const paper={id:'paper',annotations,stage:'draft',updatedAt:10,pages:[{pageNumber:1,textBlocks:[{text:quote}]}]};
  const plan={paperId:paper.id,baseUpdatedAt:paper.updatedAt,units:annotations.map(a=>({members:[{annotationId:a.id}]}))};
  return {paper,plan,rows:annotations};
}
const ids=rows=>rows.map(r=>r.annotationId??r.id);
function suite(rust,test){
  test('每篇分别取首轮候选，所有路径保留未决集合，不将相似项作为同一审批',()=>{
    const {paper,rows,plan}=fixture();
    const original=JSON.stringify(paper);
    const runs=Array.from('ABCDE',route=>focusCandidates(paper,plan,{rust,route}));
    assert.deepEqual(runs.map(r=>r.priority.length),[28,20,10,5,1]);
    assert.deepEqual(ids(runs[0].priority),ids(rows));
    assert.deepEqual(ids(runs[1].priority).slice(0,10),ids(runs[2].priority));
    assert.deepEqual(ids(runs[2].priority).slice(0,5),ids(runs[3].priority));
    for(const out of runs){
      assert.deepEqual(ids([...out.priority,...out.reserve]).sort(),ids(rows).sort());
      assert.equal(out.requiredDecisions,28);
      assert.equal(out.overflow,0);
    }
    assert.ok(runs[4].reserve.every(r=>r.reasons.includes('similar-request')));
    assert.equal(JSON.stringify(paper),original);
  });
  test('明确保护项可超过目标条数，旧稿参考不会替当前稿作决定',()=>{
    const {paper,rows,plan}=fixture();
    rows[7].severity='MUST_BLOCK';
    rows[8].text='Mentor edit pending confirmation';
    rows[9].visualConflict=true;
    plan.units[10].members[0].issues=[{mentor:{outcome:'open'}}];
    plan.units[11].members[0].decisions=[{status:'contradicted'}];
    plan.units[12].members[0].decisions=[{kind:'followup'}];
    plan.units[13].members[0].issues=[{references:[{previousOutcome:'open'}]}];
    const out=focusCandidates(paper,plan,{rust,route:'D'});
    assert.equal(out.overflow,1);assert.equal(out.protectedCount,6);
    assert.deepEqual(ids(out.priority).sort(),[7,8,9,10,11,12].map(i=>'a'+i).sort());
    assert.ok(out.reserve.every(r=>!r.protected));
  });
  test('高风险划分问题、长文末尾的量化矛盾及独立议题优先，固定顺序可复现',()=>{
    const {paper,rows,plan}=fixture();
    function set(i,text){
      rows[i]=row(i,{category:'science',purpose:undefined,text,originalAiText:text});
    }
    set(14,'请详细说明训练集和评测集是否存在数据泄漏');
    set(15,'请详细说明训练集和评测集是否存在数据泄漏');
    set(19,'Evidence '.repeat(12000)+'Reconcile conflicting error aggregation.');
    const get=()=>focusCandidates(paper,plan,{rust,route:'D'});
    const out=get();assert.deepEqual(out,get());
    assert.deepEqual(ids(out.priority).slice(0,2),['a14','a19']);
    assert.equal(out.priority.filter(m=>m.annotationId==='a15')[0].reasons.includes('similar-request'),true);
    assert.ok(!JSON.stringify(out).includes('Evidence'));
  });
  test('空队列与无效路由、重复、过期、缺失或跨稿 ID 的处理',()=>{
    const empty=fixture(0);
    assert.deepEqual(focusCandidates(empty.paper,empty.plan,{rust,route:'E'}).priority,[]);
    const {paper,plan}=fixture(1);
    assert.throws(()=>focusCandidates(paper,plan,{rust,route:'constructor'}),/route/);
    for(const bad of [{...plan,paperId:'other'},{...plan,baseUpdatedAt:9},{...plan,reviewId:'stale'},
      {...plan,units:[]},{...plan,units:plan.units.concat(plan.units)}])
      assert.throws(()=>focusCandidates(paper,bad,{rust}),/ambiguous/);
    paper.annotations.push(row(0));
    assert.throws(()=>focusCandidates(paper,plan,{rust}),/ambiguous/);
  });
  test('准备投稿时可提升提交规范的优先级，单条维护项不会覆盖科学问题',()=>{
    const {paper,rows,plan}=fixture(6);
    rows[3]=row(3,{category:'submission',severity:'SHOULD_RAISE',purpose:undefined});
    const selected=()=>ids(focusCandidates(paper,plan,{rust,route:'E'}).priority);
    assert.ok(!selected().includes('a3'));
    paper.stage='submission';
    assert.ok(selected().includes('a3'));
  });
}
if(typeof describe==='function')describe('Edition 14 候选筛选与保留',()=>{
  suite(false,it);
  it('工作区不写入筛选记录，不改变批注或审批数，缓存前后一致',()=>{
    const root=tmpDir('focus'),ws=ReviewWorkspace.open(root,{mentorId:'teacher',projectId:'p',rustMemory:false});
    const {id}=ws.importText({title:'Study',pages:[[quote]]});
    ws.update(id,p=>{p.status='waiting_for_check';p.annotations=fixture(12).rows;});
    const original=ws.get(id),prior=ws.history();
    const view=ws.focusPlan(id,{route:'D',baseUpdatedAt:original.updatedAt});
    assert.equal(view.priority.length,5);
    assert.deepEqual(ws.get(id),original);
    assert.deepEqual(ws.history(),prior);
    assert.equal(ws.focusPlan(id).priority.length,12);
    assert.throws(()=>ws.finalizeReview(id),/incomplete/);
    ws.indexIssues(id);
    assert.deepEqual(ws.focusPlan(id,{route:'D'}).priority,view.priority);
    assert.throws(()=>ws.focusPlan(id,{route:'D',baseUpdatedAt:original.updatedAt}),/changed/);
    const other=ReviewWorkspace.open(root,{mentorId:'teacher',projectId:'other',rustMemory:false});
    assert.throws(()=>other.focusPlan(id,{route:'D'}),/not found/);
    assert.throws(()=>ReviewWorkspace.open(root).focusPlan(id),/mentor/);
    const reviewed=ws.get(id).annotations.map((a,i)=>i===11?{...a,status:'rejected'}:a);
    ws.saveAnnotations(id,reviewed);
    assert.equal(ws.focusPlan(id,{route:'D'}).requiredDecisions,11);
  });
  it('导师逐项批准与撤销后即时改变保护状态，排到后面不会变成负偏好',()=>{
    const ws=ReviewWorkspace.open(tmpDir('focus2'),{mentorId:'teacher',projectId:'test',rustMemory:false});
    const {id}=ws.importText({title:'Example',pages:[[quote]]});
    const text='State the number of held-out trajectories. Specify the data split.';
    ws.update(id,p=>{
      p.status='waiting_for_check';
      p.annotations=[row(1,{category:'science',purpose:undefined,text,originalAiText:text})];
    });
    const issue=ws.indexIssues(id).index.entries[0].issues[0];
    const draft=ws.proposeIssue(id,{annotationId:'a1',key:issue.key,outcome:'open',reason:'Check'});
    const get=()=>ws.focusPlan(id,{route:'E'}).protectedCount;
    assert.equal(get(),0);
    ws.decideIssue(id,draft.id,'approve');assert.equal(get(),1);
    ws.decideIssue(id,draft.id,'revoke');assert.equal(get(),0);
    assert.equal(ws.get(id).annotations[0].status,'pending');
    assert.equal(ws.history().filter(e=>e.type==='proposal').length,0);
  });
});
module.exports={fixture,suite};
