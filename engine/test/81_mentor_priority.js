'use strict';
const assert=require('node:assert/strict');
const {prioritize}=require('../src/mentor_priority');
const {terms}=require('../src/mentor_focus');
const {applyBudget}=require('../src/candidate_budget');
const {ReviewWorkspace}=require('../src/review_workspace');

function select(prefs,rust=false,graded=false,reserveScore=55){
  const notes=Array.from({length:19},(_,i)=>({
    id:'question'+i,category:'science',
    text:i<12?'How is sensor calibration performed?':'Why is baseline '+i+' absent from the ablation study?'
  }));
  if(graded)notes[0].valueReviewId=0;
  notes[12].peerWarning=true;
  notes[13].severity='TIER2_RADAR';
  const rows=notes.map(({id},i)=>({annotationId:id,score:i<12?60:reserveScore,protected:i===8,
    reasons:i===14?['check-release']:[]}));
  const ranked={priority:rows.slice(0,12),reserve:rows.slice(12)};
  const audit=prioritize(ranked,notes,prefs,terms,rust);
  assert.deepEqual(ranked.priority.slice(0,9),rows.slice(0,9));
  assert.equal(new Set([...ranked.priority,...ranked.reserve]).size,19);
  return audit;
}
const pref={task:'science',trigger:'优先检查基线和消融',attention:'比较是否公平',
  pass:'有可比对照',exception:'不涉及实证比较'};
if(typeof describe==='function')describe('Edition 14 跨稿优先级',()=>{
  it('仅批准且明确授权的本地偏好可换入，撤销即恢复，项目和模型授权独立',()=>{
    const root=tmpDir('priority');
    const open=projectId=>ReviewWorkspace.open(root,{mentorId:'m',projectId,rustMemory:false});
    const ws=open('A');
    const {id}=ws.importText({title:'Source',pages:[['Results']]});
    const a={id:'case',x:.3,y:.5,page:1,status:'pending',text:'baseline?',originalAiText:'baseline?',excerpt:'Results',source:'ai'};
    ws.update(id,p=>{p.status='waiting_for_check';p.annotations=[a];});
    ws.saveAnnotations(id,[{...a,status:'accepted'}]);
    const [c]=ws.recordCorrection(id,{annotationId:a.id,issues:[{key:'one',outcome:'open',...pref,reason:'Unmatched controls'}]});
    ws.finalizeReview(id);
    const t=ws.importText({title:'New',pages:[['Introduction']]});
    const rules=()=>ws.reviewMemory(t.id).preferences;
    const propose=prioritize=>ws.proposePreference(id,c.id,{...pref,stage:t.stage,prioritize});
    assert.throws(()=>propose('true'),/flag/);
    ws.approvePreference(propose(false).id,{allowModel:false});
    const r=propose(true);
    assert.deepEqual(select(rules()).moves,[]);
    ws.approvePreference(r.id,{allowModel:false});
    const before=ws.history();
    assert.deepEqual(select(rules()).moves,[{in:'question15',out:'question9'},{in:'question16',out:'question10'}]);
    assert.deepEqual(ws.history(),before);
    assert.deepEqual(ws.reviewMemory(t.id,{forModel:true,model:'test'}),[]);
    const other=open('B'),target=other.importText({title:'Different',pages:[['Introduction']]});
    assert.deepEqual(other.reviewMemory(target.id).preferences,[]);
    ws.revokePreference(r.id);
    assert.deepEqual(select(rules()).moves,[]);
  });
  it('全文核验后仅允许同分优先，首个核验编号 0 也受保护',()=>{
    const rules=[{...pref,type:'proposal',prioritize:true}];
    assert.deepEqual(select(rules,false,true,59).moves,[]);
    assert.equal(select(rules,false,true,60).moves.length,2);
  });
  it('保护项超过十二条时保留导师改写并记录后备，绝不替导师批准',()=>{
    const annotations=Array.from({length:16},(_,i)=>({id:String(i),page:1,source:'ai',
      text:i===15?'导师改写':'question '+i,originalAiText:'question '+i,status:'pending',severity:'MUST_BLOCK'}));
    const p={id:'draft',pages:[{pageNumber:1,textBlocks:[]}],annotations},coverage={};
    applyBudget(p,coverage,12,false);
    assert.equal(p.annotations.length,12);
    assert.ok(p.annotations.some(a=>a.id==='15'));
    assert.ok(p.annotations.every(a=>a.status==='pending'));
    assert.deepEqual(coverage.candidateBudget.overflowIds,p.candidateReserve.map(a=>a.id));
    assert.equal(coverage.candidateBudget.overflowIds.length,4);
  });
});
module.exports={select,pref};
