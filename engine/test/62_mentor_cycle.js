'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {ReviewWorkspace}=require('../src/review_workspace');
const {Store}=require('../src/store');
const {Readable}=require('node:stream');
const scope={mentorId:'mentor',projectId:'grasp'};
const grant={allowModel:true,model:'test/primary'};
const first='Contact estimation improves grasp stability.';
const later='Controller K-private adjusts grip pressure using the estimate.';
const corrected='Please connect the estimate to the control action in the introduction.';
const rule={task:'writing',stage:'draft',trigger:'感知改进控制效果',attention:'核对估计到动作的衔接',
  pass:'已经交代中间动作',exception:'只讨论感知精度'};
const input={annotationId:null,issues:[
  {key:'fact',outcome:'resolved',evidence:[{ref:'p1#3',quote:'adjusts grip pressure'}]},
  {key:'intro',outcome:'open',...rule,...grant,reason:'导师备注 PRIVATE-123'},
  {key:'experiment',outcome:'dismissed',reason:'本轮不要求补实验'}
]};
const doc=(extra={})=>({title:'Robot hands',pages:[['Introduction',first,'Methods','New manuscript, new evidence.']],...extra});
const open=(dir,opts={})=>ReviewWorkspace.open(dir,{...scope,...opts});
async function fixture(run,options) {
  const dir=tmpDir('mentor-cycle');
  try { await run(open(dir,options),dir); }
  finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
function mock(log=[],status='support',hook) {
  const call=async req=>{
    log.push(req);
    if(!req.stage?.startsWith('mentor-'))return '[]';
    await hook?.();
    const {items,comments,requests}=JSON.parse(req.prompt.split('\n').at(-1));
    const answers=[{part:0,state:'covered',scope:'same',refs:['p1#1']}];
    if(requests)return JSON.stringify({decisions:requests.map(({id,memoryId})=>({id,memoryId,status,answers,reason:'Rechecked.'}))});
    return JSON.stringify({decisions:items.map(({id})=>({id:comments[0].id,memoryId:id,status,anchor:'p1#1',quote:first,
      ...(status==='pass'?{answers}:{}),reason:'The claim jumps from estimates to outcomes.'}))});
  };
  call.modelKey=grant.model;
  return call;
}
// A general-review result is a prerequisite for a phase 3 recheck.
function existing(ws,id,extra={}) {
  return ws.update(id,p=>{
    p.annotations=[{id:'baseline',source:'ai',status:'pending',page:1,x:.1,y:.2,excerpt:first,
      text:corrected,originalAiText:corrected,evidenceRefs:['p1#1'],writingRuleId:'W05',...extra}];
    p.status='waiting_for_check';
  });
}
async function source(ws) {
  const {id}=ws.importText(doc({pages:[['Introduction',first,'Methods',later]]}));
  await ws.runAutoReview(id,{callLlm:mock()});
  // Fixture matches a saved Edition 13 suggestion before the mentor intervenes.
  const a={id:'a',source:'ai',status:'pending',writingRuleId:'W05',page:1,x:.1,y:.2,excerpt:first,
    text:'No control interface is described. Run a closed-loop test.'};
  a.originalAiText=a.text;
  ws.update(id,p=>{p.annotations=[a];});
  const items=[{...a,status:'accepted',text:corrected}];
  const saved=ws.saveAnnotations(id,items);
  const issues=ws.recordCorrection(id,{...input,annotationId:a.id});
  ws.finalizeReview(id);
  return {id,items,issues,saved,proposal:()=>ws.proposePreference(id,issues[1].id,rule)};
}
const memoryCalls=log=>log.filter(c=>c.stage?.startsWith('mentor-'));
describe('Edition 14 从导师纠偏到返修、跨稿与撤权',()=>{
  it('keeps the original decision, tracks individual issues on explicit branches and requires revision evidence',()=>fixture(async(ws,dir)=>{
    const {id,issues}=await source(ws);
    const again=open(dir);
    const original=again.history(id).find(e=>e.type==='decision');
    assert.match(original.original,/closed-loop test/);
    assert.equal(original.final,corrected);
    assert.equal(original.anchor.excerpt,first);
    assert.equal(original.decision,'accepted');
    assert.ok(issues.every(i=>i.sourceId===original.id));
    assert.deepEqual(again.recordCorrection(id,{...input,annotationId:'a'}),issues);
    assert.throws(()=>again.recordCorrection(id,{...input,annotationId:'a',issues:[input.issues[0]]}),/already split/);
    const b=again.importText(doc());
    assert.equal(b.edition,1);
    assert.deepEqual(again.reviewMemory(b.id),{followups:[],preferences:[]});
    const next=()=>again.importText(doc({previousPaperId:id,title:'Renamed revision'}));
    const r=next();
    assert.equal(r.edition,2);
    assert.equal(r.lineageId,id);
    assert.equal(again.reviewMemory(r.id).followups[0].decision.final,corrected);
    assert.deepEqual(again.reviewMemory(r.id).followups.map(f=>f.id),[issues[1].id]);
    const log=[];
    existing(again,r.id);
    const revised=await again.recheckReview(r.id,{callLlm:mock(log,'pass')});
    assert.equal(revised.annotations.length,1);
    assert.equal(revised.annotations[0].status,'pending');
    assert.equal(revised.reviewCoverage.memory[0].status,'pass');
    assert.equal(revised.reviewCoverage.memory[0].kind,'followup');
    assert.ok(log.every(c=>!/K-private|PRIVATE-123|closed-loop test/.test(c.prompt)));
    assert.doesNotMatch(memoryCalls(log)[0].prompt,/New manuscript, new evidence/);
    assert.equal(again.reviewMemory(r.id).followups.length,1);
    const proof={ref:'p1#1',quote:first,reason:'导师逐项复核'};
    assert.throws(()=>again.resolveFollowup(b.id,issues[1].id,proof),/Not an open/);
    assert.throws(()=>again.resolveFollowup(r.id,issues[1].id,{...proof,quote:'K-private'}),/quote/);
    const resolved=again.resolveFollowup(r.id,issues[1].id,proof);
    assert.deepEqual(again.resolveFollowup(r.id,issues[1].id,proof),resolved);
    again.saveAnnotations(r.id,[{...revised.annotations[0],status:'rejected'}]);
    again.finalizeReview(r.id);
    assert.equal(again.reviewMemory(again.importText(doc({previousPaperId:r.id})).id).followups.length,0);
    assert.equal(again.reviewMemory(next().id).followups.length,1);
    assert.equal(again.get(id).annotations[0].originalAiText,original.original);
  }));
  it('separates annotation approval, local consent, model grants and effective scope, and can undo one of two grants',()=>fixture(async(ws,dir)=>{
    const {id,proposal,issues}=await source(ws);
    const other=ws.importText(doc());
    const selected=()=>open(dir).reviewMemory(other.id,{forModel:true,model:grant.model});
    const local=()=>ws.reviewMemory(other.id).preferences.map(p=>p.id);
    assert.deepEqual(selected(),[]);
    const a=proposal();
    assert.deepEqual(proposal(),a);
    assert.deepEqual(selected(),[]);
    assert.deepEqual(local(),[]);
    assert.throws(()=>ws.approvePreference(a.id,{allowModel:true}),/model/);
    assert.throws(()=>ws.revokePreference(a.id),/transition/);
    ws.approvePreference(a.id);
    assert.deepEqual(selected(),[]);
    assert.deepEqual(local(),[a.id]);
    assert.throws(()=>ws.approvePreference(a.id,grant),/Conflicting/);
    const request=operationId=>ws.proposePreference(id,issues[1].id,{...rule,operationId});
    const b=request('version2'),c=request('version3'),d=request('rejected');
    ws.rejectPreference(d.id,{reason:'Too broad'});
    assert.throws(()=>ws.approvePreference(d.id,grant),/transition/);
    const approval=ws.approvePreference(b.id,grant);
    assert.deepEqual(ws.approvePreference(b.id,grant),approval);
    ws.approvePreference(c.id,grant);
    assert.deepEqual(selected().map(r=>r.id),[b.id,c.id]);
    assert.deepEqual(ws.reviewMemory(other.id,{forModel:true,model:'test/other'}),[]);
    assert.deepEqual(ws.reviewMemory(ws.importText(doc({stage:'camera-ready'})).id).preferences,[]);
    assert.deepEqual(ws.reviewMemory(id).preferences,[]);
    const withdrawal=ws.revokePreference(b.id);
    assert.deepEqual(ws.revokePreference(b.id),withdrawal);
    assert.throws(()=>ws.approvePreference(b.id,grant),/transition/);
    assert.deepEqual(selected().map(r=>r.id),[c.id]);
    ws.revokePreference(c.id);
    assert.deepEqual(selected(),[]);
    assert.deepEqual(local(),[a.id]);
  },{rustMemory:false}));
  it('affects only the authorized first read, attaches evidence and an audit trail, and reverts on rerun',()=>fixture(async(ws,dir)=>{
    const {proposal,id}=await source(ws);
    const b=ws.importText(doc());
    const p=proposal();
    const log=[],callLlm=mock(log);
    const store=Store.open(dir);
    store.putNode({nodeType:'stance',content:'LEGACY-PRIVATE',id:'old'});
    const run=()=>ws.runAutoReview(b.id,{force:true,callLlm,store});
    const before=await run();
    assert.equal(memoryCalls(log).length,0);
    assert.equal(before.annotations.length,0);
    ws.approvePreference(p.id,grant);
    const empty=await run();
    assert.deepEqual(empty.annotations,[]);
    assert.equal(memoryCalls(log).length,0);
    existing(ws,b.id);
    const after=await ws.recheckReview(b.id,{callLlm});
    assert.equal(memoryCalls(log).length,1);
    assert.match(memoryCalls(log)[0].prompt,/核对估计/);
    assert.doesNotMatch(memoryCalls(log)[0].prompt,/New manuscript|K-private|PRIVATE-123|closed-loop test/);
    assert.ok(log.every(req=>!req.prompt.includes('LEGACY-PRIVATE')));
    assert.ok(log.filter(c=>!c.stage?.startsWith('mentor-')).every(c=>!c.prompt.includes('核对估计')));
    assert.equal(after.annotations.length,1);
    const [a]=after.annotations;
    assert.equal(a.status,'pending');
    assert.equal(a.text,corrected);
    assert.equal(a.excerpt,first);
    assert.equal(a.memoryIds,undefined);
    assert.equal(after.reviewCoverage.memory[0].id,p.id);
    assert.equal(after.reviewCoverage.memory[0].status,'support');
    assert.equal(after.reviewCoverage.memory[0].correctionId,p.sourceId);
    assert.equal(after.reviewCoverage.memory[0].annotationId,a.id);
    await assert.rejects(ws.exportAnnotatedPdf(b.id),/incomplete/);
    open(dir).revokePreference(p.id);
    assert.deepEqual(ws.reviewPlan(b.id).units[0].members[0].decisions,[]);
    await assert.rejects(run(),/Previous annotations were preserved/);
    const clean=await ws.recheckReview(b.id,{callLlm});
    assert.deepEqual(clean.annotations,after.annotations);
    assert.equal(memoryCalls(log).length,1);
    assert.deepEqual(clean.reviewCoverage.memory,[]);
    assert.equal(ws.history(b.id).filter(e=>e.type==='review').length,4);
    assert.equal(ws.get(id).annotations[0].text,corrected);
    assert.equal(ws.history().filter(e=>e.type==='proposal').length,1);
    assert.equal(store.proposals.size,0);
  }));
  it('cannot see foreign papers, approvals, revisions, private cases or a model input through a matching title',()=>fixture(async(ws,dir)=>{
    const {id,proposal}=await source(ws);
    const p=proposal();
    ws.approvePreference(p.id,grant);
    for(const opts of [{projectId:'../unrelated'},{mentorId:'other'}]) {
      const other=open(dir,opts);
      assert.notEqual(other.root,ws.root);
      assert.throws(()=>other.get(id),/Paper not found/);
      assert.throws(()=>other.importText(doc({previousPaperId:id})),/Paper not found/);
      assert.throws(()=>other.approvePreference(p.id,grant),/Unknown/);
      assert.deepEqual(other.history(),[]);
      const b=other.importText(doc()),log=[];
      await other.runAutoReview(b.id,{callLlm:mock(log)});
      assert.equal(memoryCalls(log).length,0);
      assert.doesNotMatch(JSON.stringify(log),/核对估计|K-private/);
    }
    assert.deepEqual(ReviewWorkspace.open(dir).listSummaries(),[]);
    assert.throws(()=>ReviewWorkspace.open(dir,{mentorId:'one'}),/projectId/);
    assert.throws(()=>open(dir,{publicPack:'../other'}),/public pack/);
    assert.ok(open(dir,{publicPack:'robotics-embodied-ai-global'}).publicStore.getNode('criterion:8'));
  }));
  it('discards a late result and does not erase the prior review',()=>fixture(async(ws,dir)=>{
    const {proposal}=await source(ws), p=proposal();
    const b=ws.importText(doc());
    await ws.runAutoReview(b.id,{callLlm:mock()});
    const prior=existing(ws,b.id);
    ws.approvePreference(p.id,grant);
    await assert.rejects(ws.recheckReview(b.id,{callLlm:mock([],'support',()=>open(dir).revokePreference(p.id))}),/authorization changed/);
    assert.equal(ws.get(b.id).updatedAt,prior.updatedAt);
    assert.equal(ws.history(b.id).filter(e=>e.type==='review').length,1);
  }));
  it('requires a fresh human decision before exporting an already accepted but withdrawn suggestion',()=>fixture(async(ws)=>{
    const {proposal}=await source(ws), p=proposal();
    const b=ws.importText(doc());
    ws.approvePreference(p.id,grant);
    // An already saved, pre-upgrade personal suggestion still needs independent confirmation.
    const {annotations:[a]}=existing(ws,b.id,{memoryOnly:true,memoryIds:[p.id]});
    ws.saveAnnotations(b.id,[{...a,status:'accepted'}]);
    assert.throws(()=>ws.reconfirmAnnotation(b.id,a.id,{reason:'preauthorize'}),/still active/);
    ws.finalizeReview(b.id);
    ws.revokePreference(p.id);
    await assert.rejects(ws.exportAnnotatedPdf(b.id),/Withdrawn/);
    ws.reconfirmAnnotation(b.id,a.id,{reason:'I independently checked the current paragraph.'});
    const result=await ws.exportAnnotatedPdf(b.id);
    assert.equal(result.buffer.subarray(0,5).toString(),'%PDF-');
    assert.equal(ws.history(b.id).filter(e=>e.type==='reconfirm').length,1);
  }));
  it('recovers paper decisions after an interrupted commit and neither counts retries nor interprets a rejection',()=>fixture(async(ws,dir)=>{
    const p=ws.ensureSeeded()[0];
    const [a,b]=p.annotations;
    const manual={id:'manual',source:'manual',page:1,x:.1,y:.1,status:'saved',text:'A human note'};
    const items=[{...a,status:'rejected'},{...b,status:'accepted'},manual];
    const commit=ws.memory.commit.bind(ws.memory);
    ws.memory.commit=rows=>{commit(rows);throw Error('interrupted after commit');};
    assert.throws(()=>ws.saveAnnotations(p.id,items),/interrupted/);
    const again=open(dir);
    const {annotations}=again.get(p.id);
    again.saveAnnotations(p.id,annotations);
    assert.equal(again.history().length,3);
    const edits=annotations.map(row=>row.id===b.id?{...row,text:'A corrected claim'}:row);
    const edited=again.saveAnnotations(p.id,edits);
    assert.equal(edited.annotations.find(row=>row.id===b.id).status,'pending');
    assert.throws(()=>again.recordCorrection(p.id,{annotationId:b.id,issues:input.issues}),/Review the annotation/);
    again.saveAnnotations(p.id,edits);
    again.finalizeReview(p.id);
    const rev=again.importText(doc({previousPaperId:p.id}));
    assert.deepEqual(again.reviewMemory(rev.id).followups.map(f=>f.decision.final).sort(),[manual.text,'A corrected claim'].sort());
    assert.deepEqual(again.reviewMemory(rev.id,{forModel:true,model:grant.model}),[]);
    assert.equal(again.history().filter(e=>e.decision==='rejected').length,1);
    fs.appendFileSync(again.memory.file,'{"type":"revoke"');
    assert.throws(()=>again.reviewMemory(rev.id),SyntaxError);
  },{seed:true}));
});

describe('Edition 14 scoped DSH, local mentor commands and file boundaries',()=>{
  it('routes DSH to a trusted project, consumes CLI-approved reminders and never grants via a model tool',()=>fixture(async(ws,dir)=>{
    const {apply}=await import('../../dsh/host.mjs');
    const {id,issues}=await source(ws);
    const b=ws.importText(doc());
    const cli=(action,args={})=>JSON.parse(require('node:child_process').execFileSync(process.execPath,
      [path.join(__dirname,'../../bin/mentor-memory.mjs'),action],
      {input:JSON.stringify({dataDir:dir,...scope,...args}),encoding:'utf8'}));
    const pref=cli('propose',{...rule,paperId:id,sourceId:issues[1].id});
    assert.deepEqual(cli('recall',{paperId:b.id}).preferences,[]);
    cli('approve',{targetId:pref.id,...grant});
    const routes=new Map(),tools=new Map(),log=[];
    const llm={async *stream({messages}) {
      const prompt=messages[0].content[0].text;
      const stage=prompt.includes(rule.attention)?'mentor-writing':'';
      yield {type:'text-delta',text:await mock(log)({prompt,stage})};
      yield {type:'finish',reason:{kind:'stop'}};
    }};
    const ctx={agents:{list:()=>[]},on(){},inject:(_,f)=>f(ctx),effect:f=>f(),
      get:name=>name==='llm'?llm:{currentSelection:()=>({model:'primary',provider:'test'})},
      tools:{register:t=>tools.set(t.name,t)},webServer:{register:r=>routes.set(r.path,r)}};
    assert.throws(()=>apply(ctx,{dataDir:dir,mentorId:'mentor'}),/projectId/);
    const bad={[Symbol.for('cosmokit.volatile.write')]:true,get(){throw Error('bad');}};
    assert.throws(()=>apply(ctx,{dataDir:dir,mentorId:bad,projectId:bad}),/Invalid workspace/);
    apply(ctx,{dataDir:dir,...scope});
    assert.ok(![...tools.keys()].some(name=>/preference|correction/.test(name)));
    const run=async()=>{
      const url='/advisor-memory/paper/recheck';
      const req=Readable.from([JSON.stringify({id:b.id,force:true,projectId:'spoof'})]);
      Object.assign(req,{url,method:'POST',headers:{'sec-fetch-site':'same-origin','content-type':'application/json'}});
      const res={statusCode:200,setHeader(){},end(data){this.data=data;}};
      await routes.get(url).handler(req,res);
      assert.equal(res.statusCode,200,res.data);
      return JSON.parse(res.data);
    };
    existing(ws,b.id);
    const after=await run();
    assert.equal(after.annotations[0].status,'pending');
    assert.equal(after.reviewCoverage.memory[0].id,pref.id);
    assert.equal(memoryCalls(log).length,1);
    cli('revoke',{targetId:pref.id});
    assert.deepEqual((await run()).annotations,after.annotations);
    assert.equal(memoryCalls(log).length,1);
    assert.deepEqual(cli('history').filter(e=>e.targetId===pref.id).map(e=>e.type),['approve','revoke']);
    assert.throws(()=>ReviewWorkspace.open(ws.root),/bound mentor/);
  }));
  it('cannot export into another archive or erase real text during pack installation',()=>fixture(async(ws,dir)=>{
    const {id}=await source(ws);
    const other=open(dir,{projectId:'other'});
    const b=other.importText(doc());
    const old=fs.readFileSync(other.file);
    assert.throws(()=>ws.externalInput(other.file),/outside the managed archive/);
    await assert.rejects(ws.exportAnnotatedPdf(id,{outputPath:other.file}),/outside the managed archive/);
    await assert.rejects(ws.exportAnnotatedPdf(id,{outputPath:path.join(other.dir,'source.pdf')}),/outside the managed archive/);
    assert.deepEqual(fs.readFileSync(other.file),old);
    await require('../src/packs').installPack({store:Store.open(other.root),packId:'robotics-embodied-ai-global',clearDemoPapers:true});
    assert.equal(other.get(b.id).title,b.title);
  }));
});
