'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {Readable}=require('node:stream');
const assert=require('node:assert/strict');
const {ReviewWorkspace}=require('../src/review_workspace');
const {MemoryEngine}=require('../src/engine');

async function fixture(test){
  const dir=tmpDir('mentor-gate');
  try{
    const ws=ReviewWorkspace.open(dir,{seed:true});
    const paper=ws.ensureSeeded().find(p=>p.status==='waiting_for_check');
    const engine=await MemoryEngine.open({dir});
    const {viewerRoutes}=await import('../../dsh/viewer-routes.mjs');
    const routes=viewerRoutes(engine.store,engine);
    const dest=path.join(dir,'reviewed.pdf');
    async function blocked(endpoint,body,reason){
      const url='/advisor-memory/paper/'+endpoint;
      const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
      Object.assign(req,{url,method:body?'POST':'GET',headers:{'sec-fetch-site':'same-origin','content-type':'application/json'}});
      const res={statusCode:200,setHeader(){},end(data){this.data=data;}};
      await routes.find(r=>r.path===url.split('?')[0]).handler(req,res);
      assert.equal(res.statusCode,400);
      assert.match(JSON.parse(res.data).error,reason);
      assert.equal(fs.existsSync(dest),false);
    }
    await test({ws,engine,paper,id:paper.id,a:paper.annotations[0],b:paper.annotations[1],blocked,dest});
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
const approve=a=>({...a,status:'accepted'});
const reject=a=>({...a,status:'rejected'});

describe('Mentor approval before export and memory proposals',()=>{
  it('blocks partial reviews in direct calls and HTTP GET/POST without any side effects',()=>fixture(async({ws,engine,paper,id,a,b,blocked,dest})=>{
    const partial=ws.saveAnnotations(id,[approve(a),b]);
    assert.throws(()=>ws.findPaperForExport({title:paper.title}),/No reviewed paper/);
    assert.throws(()=>ws.finalizeReview(id,{engine}),/Review incomplete/);
    await assert.rejects(ws.exportAnnotatedPdf(id,{outputPath:dest}),/Review incomplete/);
    await blocked('export?id='+id,null,/Review incomplete/);
    await blocked('export',{id,outputPath:dest},/Review incomplete/);
    await blocked('finalize',{id},/Review incomplete/);
    assert.deepEqual(ws.get(id),partial);
    assert.deepEqual(engine.listProposals(),[]);
    assert.deepEqual(engine.store.allNodes(),[]);
  }));
  it('requires a disposition for every generated suggestion and a saved manual comment',()=>fixture(async({ws,engine,id,a,b})=>{
    assert.throws(()=>ws.saveAnnotations(id,[approve(a)]),/Missing AI annotation/);
    assert.throws(()=>ws.saveAnnotations(id,[approve(a),{...b,source:'manual',status:'saved'}]),/Invalid AI decision/);
    assert.throws(()=>ws.saveAnnotations(id,[approve(a),approve({...b,text:'  '})]),/text is required/);
    const manual={id:'note',source:'manual',page:1,x:.2,y:.3,status:'pending',text:'Clarify the protocol.'};
    ws.saveAnnotations(id,[approve(a),reject(b),manual]);
    assert.throws(()=>ws.finalizeReview(id,{engine}),/Review incomplete/);
    await assert.rejects(ws.exportAnnotatedPdf(id),/Review incomplete/);
    assert.deepEqual(engine.listProposals(),[]);
  }));
  it('does not export all-rejected reviews or create proposals on completion',()=>fixture(async({ws,engine,id,a,b,blocked,dest})=>{
    ws.saveAnnotations(id,[reject(a),reject(b)]);
    assert.throws(()=>ws.findPaperForExport(),/No reviewed paper/);
    await blocked('export',{id,outputPath:dest},/No approved comments/);
    assert.equal(ws.finalizeReview(id,{engine}).status,'finalized');
    await assert.rejects(ws.exportAnnotatedPdf(id),/No approved comments/);
    assert.deepEqual(engine.listProposals(),[]);
  }));
  it('rejects stale save, rerun, export and finalize even after all decisions are available',()=>fixture(async({ws,engine,paper,id,a,b,blocked,dest})=>{
    const baseUpdatedAt=paper.updatedAt;
    const ready=ws.saveAnnotations(id,[approve(a),reject(b)],{baseUpdatedAt});
    assert.ok(ready.updatedAt>baseUpdatedAt);
    assert.equal(ws.findPaperForExport().id,id);
    await blocked('annotations',{id,annotations:paper.annotations,baseUpdatedAt},/Paper changed/);
    await blocked('auto-review',{id,force:true,baseUpdatedAt},/Paper changed/);
    await blocked('export?id='+id+'&baseUpdatedAt='+baseUpdatedAt,null,/Paper changed/);
    await blocked('export',{id,outputPath:dest,baseUpdatedAt},/Paper changed/);
    await blocked('finalize',{id,baseUpdatedAt},/Paper changed/);
    assert.deepEqual(ws.get(id),ready);
    assert.deepEqual(engine.listProposals(),[]);
  }));
  it('clears approval on edits and reset and proposes only the explicitly reapproved wording',()=>fixture(async({ws,engine,id,a,b})=>{
    const ready=ws.saveAnnotations(id,[approve(a),reject(b)]);
    const [accepted,rejected]=ready.annotations;
    assert.ok(accepted.reviewedAt&&rejected.reviewedAt);
    const edited={...accepted,text:'State the timing tolerance in ms.'};
    const changed=ws.saveAnnotations(id,[edited,rejected]);
    assert.equal(changed.annotations[0].status,'pending');
    assert.equal(changed.annotations[0].reviewedAt,null);
    await assert.rejects(ws.exportAnnotatedPdf(id),/Review incomplete/);
    const reset=ws.saveAnnotations(id,[{...edited,status:'reset'},rejected]);
    assert.equal(reset.annotations[0].status,'pending');
    assert.equal(reset.annotations[0].text,a.originalAiText);
    assert.equal(reset.annotations[0].reviewedAt,null);
    ws.saveAnnotations(id,[{...edited,status:'pending'},rejected]);
    ws.saveAnnotations(id,[approve(edited),rejected]);
    assert.deepEqual(engine.listProposals(),[]);
    ws.finalizeReview(id,{engine});
    const proposals=engine.listProposals();
    assert.equal(proposals.length,1);
    assert.equal(proposals[0].status,'pending');
    assert.equal(proposals[0].draftCriterion.content,edited.text);
    assert.deepEqual(engine.store.allNodes(),[]);
  }));
  it('preserves approved mentor edits on a forced rerun',()=>fixture(async({ws,engine,id,a,b})=>{
    const edited={...a,text:'Report the timing tolerance in ms.'};
    ws.saveAnnotations(id,[edited,b]);
    const ready=ws.saveAnnotations(id,[approve(edited),b]);
    const result=await ws.runAutoReview(id,{store:engine.store,force:true,baseUpdatedAt:ready.updatedAt,callLlm:async()=>'[]'});
    assert.deepEqual(result.annotations,[ready.annotations[0]]);
    assert.deepEqual(engine.listProposals(),[]);
  }));
  it('discards an in-flight export when an approval is revoked during rendering',()=>fixture(async({ws,id,a,b,dest})=>{
    const ready=ws.saveAnnotations(id,[approve(a),reject(b)]);
    const rendering=ws.exportAnnotatedPdf(id,{outputPath:dest,baseUpdatedAt:ready.updatedAt});
    ws.saveAnnotations(id,[a,reject(b)],{baseUpdatedAt:ready.updatedAt});
    await assert.rejects(rendering,/Paper changed/);
    assert.equal(fs.existsSync(dest),false);
    assert.deepEqual(fs.readdirSync(path.join(ws.dir,'exports')),[]);
  }));
  it('refuses an export destination in the original manuscripts folder',()=>fixture(async({ws,id,a,b})=>{
    ws.saveAnnotations(id,[approve(a),reject(b)]);
    const originals=path.join(ws.dir,'pdfs');
    fs.mkdirSync(originals,{recursive:true});
    const dest=path.join(originals,'original.pdf');
    fs.writeFileSync(dest,'original bytes');
    await assert.rejects(ws.exportAnnotatedPdf(id,{outputPath:dest}),/original manuscripts/);
    const alias=path.join(ws.dir,'alias.pdf');
    fs.linkSync(dest,alias);
    await assert.rejects(ws.exportAnnotatedPdf(id,{outputPath:alias}),/original manuscripts/);
    assert.equal(fs.readFileSync(alias,'utf8'),'original bytes');
    assert.equal(fs.readFileSync(dest,'utf8'),'original bytes');
  }));
});
