'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {ReviewWorkspace}=require('../src/review_workspace');
const {findWorkingPython}=require('../src/python_env');

async function setup(fn){
  const dir=tmpDir('formats');
  const open=(projectId='hand')=>ReviewWorkspace.open(dir,{mentorId:'mentor',projectId,rustMemory:false});
  const ws=open(),add=ws=>ws.importText({title:'Study',pages:[['Introduction','We compare the two measured signals.']]}).id;
  try{await fn(ws,add(ws),open,add);}finally{fs.rmSync(dir,{recursive:true,force:true});}
}
describe('Edition 14 独立格式规范和学术纠偏',()=>{
  it('旧工作区提案和补例也不能把格式条件加入学术图，历史待审项仍可驳回',()=>{
    const {propose,decide}=require('../src/review');
    const draftCriterion={severity:'SHOULD_RAISE',content:'Raise the figure font size.'};
    const store={proposals:new Map(),saveProposal(p){this.proposals.set(p.id,p);return p;}};
    assert.throws(()=>propose(store,{action:'adopt',draftCriterion}),/format policy/);
    const target={...draftCriterion,content:'Explain the control law.',id:'c',status:'active',nodeType:'criterion'};
    store.getNode=()=>target;
    const episode={verdict:'BLOCK',reviewComment:draftCriterion.content,manuscriptExcerpt:'Pressure'};
    assert.throws(()=>propose(store,{action:'append',targetCriterionId:'c',evidenceEpisode:episode}),/format policy/);
    assert.equal(store.proposals.size,0);
    store.saveProposal({id:'old',status:'pending',draftCriterion,episodes:[],grounds:[]});
    assert.throws(()=>decide(store,'old',true),/format policy/);
    assert.equal(decide(store,'old',false).status,'rejected');
    const mixed={...draftCriterion,content:'Increase the font size and resolve the mismatch between the axis units and the legend.'};
    assert.equal(propose(store,{action:'adopt',draftCriterion:mixed}).status,'pending');
  });
  it('审批、版本、论文例外、跨项目隔离和撤销均与学术事件分离',()=>setup((ws,id,open,add)=>{
    const b=add(ws),other=open('other'),c=add(other),history=ws.history();
    const propose=(layer,n)=>ws.proposeFormatPolicy(id,{layer,overrides:{minFigureFontPt:n}});
    const decide=(p,action='approve')=>ws.decideFormatPolicy(id,p.id,action);
    const first=propose('institution',7);
    assert.equal(ws.formatPolicy(id).policy.minFigureFontPt,8);
    decide(first);
    const paper=propose('paper',6);decide(paper);
    const project=propose('project',9);decide(project);
    assert.equal(ws.formatPolicy(id).policy.minFigureFontPt,6);
    assert.equal(open().formatPolicy(b).policy.minFigureFontPt,9);
    assert.equal(other.formatPolicy(c).policy.minFigureFontPt,8);
    assert.throws(()=>ws.decideFormatPolicy(b,paper.id,'revoke'));
    assert.throws(()=>other.decideFormatPolicy(c,project.id,'revoke'));
    decide(paper,'revoke');decide(project,'revoke');
    assert.equal(ws.formatPolicy(id).policy.minFigureFontPt,7);
    const rejected=propose('venue',11);decide(rejected,'reject');
    assert.throws(()=>decide(rejected));
    assert.throws(()=>decide(first));
    assert.throws(()=>propose('science',10));
    assert.throws(()=>ws.proposeFormatPolicy(id,{overrides:{attention:'Private'}}));
    assert.deepEqual(ws.history(),history);
    assert.deepEqual(ws.reviewMemory(id),{preferences:[],followups:[]});
    assert.equal(fs.existsSync(path.join(ws.dir,'format-policies.jsonl')),true);
  }));
  it('正文稿缺 PDF 时标为不可测。格式指令无法经预设、父稿或学术纠偏注入',()=>setup(async(ws,id)=>{
    assert.equal((await ws.lintPaper(id)).status,'unavailable');
    const rule={task:'science',stage:'draft',attention:'Enlarge the legend font.',trigger:'Small labels',pass:'Large labels',exception:'None'};
    const grant={allowModel:true,model:'test'};
    const manual=(id,text)=>({id,source:'manual',page:1,x:.1,y:.3,status:'saved',text});
    ws.update(id,p=>{p.status='waiting_for_check';});
    const saved=ws.saveAnnotations(id,[manual('f','请放大图例字号。'),manual('s','Please verify the force unit and axis mapping.')]);
    const history=ws.history();
    const issue={key:'note',outcome:'open'};
    assert.throws(()=>ws.recordCorrection(id,{annotationId:'f',issues:[issue]}),/format policy/);
    assert.throws(()=>ws.recordCorrection(id,{annotationId:'s',issues:[{...issue,...rule,...grant}]}),/format policy/);
    assert.deepEqual(ws.history(),history);
    const [row]=ws.recordCorrection(id,{annotationId:'s',issues:[issue]});
    ws.finalizeReview(id);
    assert.throws(()=>ws.proposePreference(id,row.id,rule),/format policy/);
    const rev=ws.importText({title:'Study',previousPaperId:id,pages:[['Revised']]});
    const selected=ws.reviewMemory(rev.id);
    assert.equal(selected.followups.length,1);
    assert.equal(selected.followups[0].decision.annotationId,'s');
    assert.equal(saved.annotations.length,2);
    assert.deepEqual(ws.reviewMemory(rev.id,{forModel:true,model:'test'}),[]);
  }));
  it('本地报告不改原稿、批注或审批，模型看不到阈值，缺失时学术审稿仍完成',()=>setup(async(ws,id)=>{
    const python=findWorkingPython();
    if(!python)return;
    const buffer=execFileSync(python.executable,['-c',[
      'import pymupdf as fitz, sys','d=fitz.open()','p=d.new_page()',
      'p.insert_text((55,60),"Introduction")','p.insert_text((55,100),"We measured the grasp pressure under several conditions.")',
      'p.insert_text((80,150),"Test labels",fontsize=6)','p.insert_text((80,210),"Fig. 1. Calibration plot.")',
      'sys.stdout.buffer.write(d.tobytes())'].join('\n')]);
    const p=await ws.importPdf({title:'Study',filename:'test.pdf',buffer});
    const f=ws.proposeFormatPolicy(p.id,{overrides:{minFigureFontPt:9.123}});
    ws.decideFormatPolicy(p.id,f.id,'approve');
    const history=ws.history(),before=ws.get(p.id);
    const report=await ws.lintPaper(p.id);
    assert.equal(report.policy.minFigureFontPt,9.123);
    assert.equal(report.coverage.pages,1);
    assert.ok(!JSON.stringify(report).includes('grasp pressure'));
    assert.deepEqual(ws.get(p.id),before);
    assert.deepEqual(ws.history(),history);
    const prompts=[];
    const callLlm=async({prompt})=>{prompts.push(prompt);return '[]';};
    const opts={callLlm,visualReview:false};
    const auto=await ws.runAutoReview(p.id,opts);
    assert.equal(auto.formatCheck.status,'completed');
    assert.equal(auto.annotations.length,0);
    assert.ok(prompts.length&&!prompts.join(' ').includes('9.123'));
    ws.lintPaper=async()=>{throw Error('offline');};
    const again=await ws.runAutoReview(p.id,{...opts,force:true});
    assert.equal(again.formatCheck.status,'unavailable');
    assert.equal(again.status,'waiting_for_check');
    assert.deepEqual(fs.readFileSync(path.join(ws.dir,p.pdfPath)),buffer);
  }));
});
