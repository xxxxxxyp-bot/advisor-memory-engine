'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {ReviewWorkspace}=require('../src/review_workspace');
const {targetKey}=require('../src/review');

const scope={mentorId:'mentor',projectId:'grasp'};
const model='test/primary',grant={allowModel:true,model};
const criterion={id:'criterion:8',nodeType:'criterion',status:'active',metadata:{packId:'grasp'},
  content:'Specify the feedback source.',severity:'SHOULD_RAISE',triggerCondition:'Feedback claim',passCondition:'Named signal'};
const storeFor=node=>({getNode:id=>node.id===id?node:undefined});
const key=targetKey(criterion);
const keys=new Map([[criterion.id,key]]);
const finding={category:'science',rule:{id:criterion.id},targetKey:key,purpose:'identify-input',
  quote:'The controller received feedback.',comment:'Specify the feedback source.'};
const extra={task:'science',stage:'draft',trigger:'Closed loop',attention:'Feedback source',
  pass:'Signal identified',exception:'Offline analysis'};
const passage='PRIVATE source notes.';
const document=(ws,opts={})=>ws.importText({title:'Robot hand',pages:[[finding.quote]],...opts});
const open=(dir,opts={})=>{
  const ws=ReviewWorkspace.open(dir,{...scope,...opts});
  ws.publicStore=storeFor(criterion);
  return ws;
};
async function fixture(fn) {
  const dir=tmpDir('local-evidence');
  try {await fn(open(dir),dir);}
  finally {fs.rmSync(dir,{recursive:true,force:true});}
}
function source(ws,edits=[{}],issue,options={}) {
  const paper=document(ws,{pages:[[passage,finding.quote]],...options});
  const notes=edits.map((edit,i)=>({source:'ai',id:'n'+i,status:'pending',x:.1,y:.2,page:1,excerpt:passage,
    criterionId:criterion.id,targetKey:key,text:'PRIVATE reviewer note.',originalAiText:finding.comment,...edit}));
  ws.update(paper.id,p=>{p.status='waiting_for_check';p.annotations=notes;});
  ws.saveAnnotations(paper.id,notes.map(a=>({...a,status:'accepted'})));
  const [correction]=issue?ws.recordCorrection(paper.id,{annotationId:'n0',issues:[{key:'feedback',
    outcome:'open',reason:'PRIVATE adjudication',...issue}]}):[];
  ws.finalizeReview(paper.id);
  return {paper,correction,cases:ws.listCases().filter(c=>c.paperId===paper.id)};
}
const itemsFor=(ws,paper)=>ws.reviewMemory(paper.id,{forModel:true,model});
const lookup=(ws,paper,hits=[finding],items=[],options={})=>
  ws.memory.localEvidence(paper,ws.publicStore,hits,items,{model,ancestors:ws.ancestors(paper),keys,...options});
const blank={blockIds:[],passIds:[],exceptionIds:[],caseIds:[],correctionIds:[],memoryIds:[]};
describe('Edition 14 仅限本地的纠偏与 L2 案例',()=>{
  it('按原顺序列出相反案例，不自动裁决、不输出旧文、未核实和未批准案例不参与',()=>fixture((ws,dir)=>{
    const {cases:[b,p,e,rejected,pending,invalid]}=source(ws,[{},{},{},{},{},{excerpt:'Unverified'}]);
    ws.decideCase(b.id,'TRIGGERS_BLOCK');
    ws.decideCase(p.id,'SATISFIES_PASS');
    const limits={relation:'IGNORED_WHEN',stage:'draft',task:'science',purpose:finding.purpose};
    assert.throws(()=>ws.decideCase(e.id,{...limits,allowModel:true}),/scope/);
    assert.throws(()=>ws.decideCase(e.id,{...limits,stage:''}),/scope/);
    assert.deepEqual(ws.decideCase(e.id,limits),ws.decideCase(e.id,limits));
    assert.throws(()=>ws.decideCase(e.id,{...limits,stage:'*'}),/Conflicting/);
    ws.decideCase(rejected.id,'reject');
    ws.decideCase(invalid.id,'SATISFIES_PASS');
    const fresh=open(dir),next=document(fresh);
    const hits=[{...finding,category:'writing'},finding,{...finding,purpose:'identify-sensor'}];
    const before=structuredClone(hits);
    const result=lookup(fresh,next,hits);
    const unrestricted={...blank,caseIds:[b.id,p.id],blockIds:[b.id],passIds:[p.id]};
    assert.deepEqual(result,[blank,{...unrestricted,caseIds:[b.id,p.id,e.id],exceptionIds:[e.id]},unrestricted]);
    assert.deepEqual(lookup(fresh,document(fresh,{stage:'camera-ready'})),[unrestricted]);
    assert.deepEqual(hits,before);
    assert.deepEqual(itemsFor(fresh,next),[]);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
    assert.throws(()=>fresh.decideCase(pending.id,'revoke'),/transition/);
    assert.throws(()=>fresh.decideCase(rejected.id,'revoke'),/transition/);
  }));
  it('绑定项目、判据版本和有效批注，撤销持久化且不可重放批准',()=>fixture((ws,dir)=>{
    const {cases:[c]}=source(ws);
    ws.decideCase(c.id,'SATISFIES_PASS');
    const paper=document(ws);
    const compact={...finding,targetKey:undefined,rule:{...criterion,metadata:undefined}};
    assert.deepEqual(lookup(ws,paper,[compact])[0].passIds,[c.id]);
    for(const patch of [{status:'superseded'},{metadata:{packId:'other'}},{content:'Different rule'}]){
      const changed={...criterion,...patch};
      assert.deepEqual(ws.memory.localEvidence(paper,storeFor(changed),[{...finding,targetKey:targetKey(changed)}],[]),[blank]);
    }
    const stale=[{...finding,targetKey:'old'},{...finding,targetKey:undefined,annotationId:'legacy'},
      {...compact,rule:{...criterion,passCondition:'Stale definition'}}];
    assert.deepEqual(lookup(ws,paper,stale),[blank,blank,blank]);
    assert.deepEqual(lookup(ws,paper,[finding],[],{keys:new Map()}),[blank]);
    for(const opts of [{projectId:'other'},{mentorId:'other'}]){
      const other=open(dir,opts);
      assert.deepEqual(lookup(other,document(other)),[blank]);
    }
    assert.deepEqual(ws.decideCase(c.id,'revoke'),ws.decideCase(c.id,'revoke'));
    assert.throws(()=>ws.decideCase(c.id,'SATISFIES_PASS'),/revoked/);
    const fresh=open(dir);
    assert.equal(fresh.listCases()[0].status,'revoked');
    assert.deepEqual(lookup(fresh,paper),[blank]);
  }));
  it('复核模型授权与版本，偏好和案例各自审批，撤销偏好后缓存不能复活纠偏',()=>fixture(ws=>{
    const {paper,correction,cases:[c]}=source(ws,[{}],extra);
    const propose=operationId=>ws.proposePreference(paper.id,correction.id,{...extra,operationId});
    const local=propose('local'),approved=propose('approved'),second=propose('second');
    ws.approvePreference(local.id);
    ws.approvePreference(approved.id,grant);
    ws.approvePreference(second.id,grant);
    const next=document(ws);
    const selected=itemsFor(ws,next);
    const rows=[...selected,{...selected[0],id:local.id}];
    const [links]=lookup(ws,next,[finding],rows);
    assert.deepEqual(links,{...blank,correctionIds:[correction.id],memoryIds:[approved.id,second.id]});
    assert.doesNotMatch(JSON.stringify(links),/PRIVATE/);
    assert.deepEqual(lookup(ws,next,[finding],rows,{model:'wrong'}),[blank]);
    assert.deepEqual(lookup(ws,next,[finding],[{...selected[0],pass:'forged'}]),[blank]);
    assert.deepEqual(lookup(ws,next,[{...finding,category:'writing'}],rows),[blank]);
    assert.deepEqual(lookup(ws,document(ws,{stage:'revision'}),[finding],rows),[blank]);
    ws.decideCase(c.id,'SATISFIES_PASS');
    ws.revokePreference(approved.id);
    ws.revokePreference(second.id);
    assert.deepEqual(lookup(ws,next,[finding],rows),[{...blank,caseIds:[c.id],passIds:[c.id]}]);
  }));
  it('复核仅显示历史放行来源，禁止发送案例、自动处置和采用撤权途中的结果',()=>fixture(async ws=>{
    const {paper,correction,cases:[c]}=source(ws,[{}],extra);
    ws.decideCase(c.id,'SATISFIES_PASS');
    const next=document(ws);
    const note={id:'pending',source:'ai',page:1,status:'pending',excerpt:finding.quote,
      text:finding.comment,originalAiText:finding.comment,criterionId:criterion.id,targetKey:key};
    ws.update(next.id,p=>{p.status='waiting_for_check';p.annotations=[note];});
    const reviewed=await ws.recheckReview(next.id);
    const [link]=reviewed.reviewCoverage.memory;
    assert.deepEqual(reviewed.annotations,[note]);
    assert.equal(link.status,'reference');
    assert.deepEqual(link.local.passIds,[c.id]);
    assert.equal(ws.reviewPlan(next.id).requiredDecisions,1);
    assert.equal(ws.reviewPlan(next.id).units[0].kind,'compare-cases');
    const proposal=ws.proposePreference(paper.id,correction.id,extra);
    ws.approvePreference(proposal.id,grant);
    let prompt;
    const callLlm=async req=>{
      prompt=req.prompt;
      ws.decideCase(c.id,'revoke');
      return '{"decisions":[]}';
    };
    callLlm.modelKey=model;
    await assert.rejects(ws.recheckReview(next.id,{callLlm}),/evidence changed/);
    assert.ok(prompt.includes(proposal.id));
    for(const privateField of [c.id,correction.id,passage,'PRIVATE'])
      assert.ok(!prompt.includes(privateField));
    assert.deepEqual(ws.get(next.id).annotations,[note]);
    assert.deepEqual(ws.reviewPlan(next.id).units[0].members[0].decisions,[]);
  }));
  it('同稿只关联当前分支未关闭的纠偏，旁支案例不能反向影响祖先或兄弟稿',()=>fixture(ws=>{
    const {paper,correction}=source(ws,[{}],{...extra,...grant});
    const child=()=>document(ws,{previousPaperId:paper.id});
    const a=child(),b=child();
    const selected=itemsFor(ws,a);
    const followup={...blank,correctionIds:[correction.id],memoryIds:[correction.id]};
    const {paper:sibling,cases:[c]}=source(ws,[{}],undefined,{previousPaperId:paper.id});
    ws.decideCase(c.id,'IGNORED_WHEN');
    assert.deepEqual(lookup(ws,paper),[blank]);
    const descendant=document(ws,{previousPaperId:sibling.id});
    assert.deepEqual(lookup(ws,descendant)[0].exceptionIds,[c.id]);
    assert.deepEqual(lookup(ws,a,[finding],selected),[followup]);
    ws.resolveFollowup(a.id,correction.id,{ref:'p1#0',quote:finding.quote,reason:'Mentor confirmed'});
    assert.deepEqual(lookup(ws,a,[finding],selected),[blank]);
    assert.deepEqual(lookup(ws,b,[finding],selected),[followup]);
    assert.deepEqual(lookup(ws,document(ws),[finding],selected)[0].correctionIds,[]);
  }));
  it('无判据的返修意见要求同时匹配具体修改目的和唯一原文',()=>fixture(ws=>{
    const {paper,correction}=source(ws,[{criterionId:undefined,targetKey:undefined,excerpt:finding.quote}],{...extra,...grant});
    const child=document(ws,{previousPaperId:paper.id});
    const hit={quote:finding.quote,comment:'Report the feedback source.'};
    const selected=itemsFor(ws,child);
    const actual=hits=>lookup(ws,child,hits,selected);
    assert.deepEqual(actual([hit])[0].correctionIds,[correction.id]);
    assert.deepEqual(actual([{...hit,quote:'Another controller.'},{...hit,comment:'Report the feedback unit.'}]),[blank,blank]);
    assert.deepEqual(actual([hit,{...hit}]),[blank,blank]);
    const repeated=document(ws,{previousPaperId:paper.id,pages:[[finding.quote],[finding.quote]]});
    assert.deepEqual(lookup(ws,repeated,[hit],selected),[blank]);
  }));
  it('纠偏、结稿案例和返修关闭使用相同的连续跨块原文，拒绝缺块或跨页拼接',()=>fixture(ws=>{
    const excerpt=passage+' '+finding.quote;
    const {paper,cases:[c]}=source(ws,[{excerpt}]);
    const refs=['p1#0','p1#1'];
    assert.equal(c.excerptVerified,true);
    assert.deepEqual(c.excerptRefs,refs);
    const record=quote=>ws.recordCorrection(paper.id,{annotationId:'n0',issues:[
      {key:'first',outcome:'resolved',evidence:[{ref:'p1#0',quote:passage}]},
      {key:'second',outcome:'open',evidence:[{ref:'p1#0',quote}]}
    ]});
    assert.throws(()=>record('PRIVATE source notes. The controller did not receive feedback.'),/quote/);
    assert.equal(ws.history().filter(r=>r.type==='correction').length,0);
    const [single,span]=record(excerpt);
    assert.deepEqual(single.evidence,[{ref:'p1#0',quote:passage}]);
    assert.deepEqual(span.evidence,[{ref:'p1#0',quote:passage+'\n'+finding.quote,refs}]);
    assert.deepEqual(record(excerpt),[single,span]);
    const close=pages=>{
      const child=document(ws,{previousPaperId:paper.id,pages});
      return ws.resolveFollowup(child.id,span.id,{ref:'p1#0',quote:'The controller received feedback.',reason:'Verified signal path'});
    };
    assert.throws(()=>close([['The controller'],['received feedback.']]),/quote/);
    assert.throws(()=>close([['The controller','actually','received feedback.']]),/quote/);
    assert.deepEqual(close([['The controller','received feedback.']]).evidence,
      {ref:'p1#0',quote:'The controller\nreceived feedback.',refs});
  }));
});

describe('Edition 14 显式放行与豁免',()=>{
  for(const pinned of [false,true])it('拒绝和记录纠偏不会自动授权，'+(pinned?'判据锁定后允许跨稿复用':'无判据仅能精确复用在同稿返修'),()=>fixture(async ws=>{
    const original=document(ws,{pages:[[finding.quote,'Already','explained.']]});
    const note={id:'candidate',source:'ai',status:'pending',page:1,x:.1,y:.2,text:finding.comment,
      originalAiText:finding.comment,excerpt:finding.quote,evidenceRefs:['p1#0'],
      ...(pinned?{criterionId:criterion.id,targetKey:key}:{})};
    const seed=id=>ws.update(id,p=>{p.status='waiting_for_check';p.annotations=[note];});
    seed(original.id);
    ws.saveAnnotations(original.id,[{...note,status:'rejected'}]);
    const relation=pinned?'SATISFIES_PASS':'IGNORED_WHEN';
    const [issue,unexplained]=ws.recordCorrection(original.id,{annotationId:note.id,issues:[
      {key:'known',outcome:pinned?'resolved':'dismissed',reason:'Explicit evidence',evidence:[{ref:'p1#1',quote:'Already explained.'}]},
      {key:'unknown',outcome:'unknown'}]});
    const propose=()=>ws.proposeRelease(original.id,issue.id,relation);
    assert.throws(propose,/finalized/);
    ws.finalizeReview(original.id);
    assert.deepEqual(ws.listCases(),[]);
    assert.throws(()=>ws.proposeRelease(original.id,unexplained.id,relation),/matching relation/);
    const c=propose();
    assert.deepEqual(propose(),c);
    assert.deepEqual(c.excerptRefs,['p1#1','p1#2']);
    const fresh=document(ws),revision=document(ws,{previousPaperId:original.id});
    seed(fresh.id);seed(revision.id);
    const recheck=async id=>(await ws.recheckReview(id)).reviewCoverage.memory;
    assert.deepEqual(await recheck(revision.id),[]);
    assert.throws(()=>ws.decideCase(c.id,'TRIGGERS_BLOCK'),/relation/);
    ws.decideCase(c.id,relation);
    assert.equal((await recheck(fresh.id)).length,pinned?1:0);
    const [d]=await recheck(revision.id);
    assert.deepEqual(d.local[pinned?'passIds':'exceptionIds'],[c.id]);
    assert.equal(d.status,'reference');
    assert.equal(ws.get(revision.id).annotations[0].status,'pending');
    ws.decideCase(c.id,'revoke');
    assert.deepEqual(await recheck(revision.id),[]);
  }));
});
