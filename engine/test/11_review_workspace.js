'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {ReviewWorkspace}=require('../src/review_workspace');
const {MemoryEngine}=require('../src/engine');

const {execFileSync}=require('node:child_process');
function testPythonBin(){
  const cands=[
    process.env.ADVISOR_PDF_INGEST_PYTHON,
    path.resolve(__dirname,'../../pdf-ingestor/.venv/bin/python'),
    path.resolve(__dirname,'../../../pdf-ingestor/.venv/bin/python')
  ].filter(Boolean);
  return cands.find(p=>fs.existsSync(p))||'python3';
}
async function fixture(test){
  const dir=tmpDir('review-workspace');
  try {await test(dir,ReviewWorkspace.open(dir),await MemoryEngine.open({dir}));}
  finally {fs.rmSync(dir,{recursive:true,force:true});}
}
// A complete single-page PDF with a metadata dictionary and one selectable line.
function sample(){
  const stream='BT /F1 16 Tf 40 720 Td (Tactile calibration) Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream',
    '<< /Title (Tactile calibration) /Author (Mira Lin) >>'];
  let pdf='%PDF-1.4\n';const offsets=[];
  objects.forEach((o,i)=>{offsets.push(pdf.length);pdf+=(i+1)+' 0 obj\n'+o+'\nendobj\n';});
  const start=pdf.length;
  pdf+='xref\n0 7\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');
  return Buffer.from(pdf+'trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n'+start+'\n%%EOF');
}
describe('Paper review workspace',()=>{
  it('lazily seeds isolated paper queues and respects disabled seeding',()=>fixture((dir,ws)=>{
    const nodes=path.join(dir,'nodes.jsonl');
    const original=fs.existsSync(nodes)?fs.readFileSync(nodes):null;
    assert.ok(!fs.existsSync(ws.dir));const all=ws.ensureSeeded();
    assert.equal(all.filter(p=>p.status==='waiting_for_check').length,4);
    assert.equal(all.filter(p=>p.status==='todo'&&!p.annotations.length).length,6);
    assert.deepEqual(JSON.parse(fs.readFileSync(ws.file)),all);
    assert.deepEqual(fs.existsSync(nodes)?fs.readFileSync(nodes):null,original);
    assert.deepEqual(ReviewWorkspace.open(path.join(dir,'empty'),{seed:false}).ensureSeeded(),[]);
  }));
  it('imports PDF bytes, normalizes editions and renders extracted pages when available',()=>fixture(async(dir,ws)=>{
    const buffer=sample(),p=await ws.importPdf({buffer,filename:'Tactile calibration.pdf'});
    assert.equal(p.title,'Tactile calibration');assert.equal(p.pageCount,1);assert.deepEqual(fs.readFileSync(path.join(ws.dir,p.pdfPath)),buffer);
    if(p.pages[0].textBlocks.length){
      assert.equal(p.firstAuthor,'Mira Lin');assert.match(p.pages[0].textBlocks[0].text,/Tactile/);
      const png=await ws.renderPdfPage(p.id,1);assert.equal(png.buffer.toString('ascii',1,4),'PNG');
      assert.deepEqual(await ws.renderPdfPage(p.id,1),png);
    }
    const fallback=await ws.importPdf({buffer:Buffer.from('%PDF-1.4\n'),filename:'Fallback.pdf'});
    assert.equal(fallback.title,'Fallback');assert.equal(fallback.pages[0].title,'PDF preview unavailable');
    const next=await ws.importPdf({base64:buffer.toString('base64'),title:'  TACTILE  calibration '});
    assert.equal(next.edition,2);assert.equal(next.status,'todo');assert.deepEqual(next.annotations,[]);
  }));
  it('matches active criteria and persists ordered decisions, reset, manual removal and pending proposals',()=>fixture(async(dir,ws,engine)=>{
    const {store}=engine;
    for(const [id,trigger] of [['b','Trials'],['a','synchronized']])store.putNode({id,nodeType:'criterion',status:'active',content:'Check '+trigger,severity:'SHOULD_RAISE',triggerCondition:trigger});
    const before=store.allNodes(),id=ws.ensureSeeded().find(p=>p.status==='todo').id;
    const {annotations}=await ws.runAutoReview(id,{store,engine});assert.equal(annotations.length,2);
    assert.deepEqual(annotations.map(a=>a.page),[1,2]);assert.ok(annotations.every(a=>a.originalAiText===a.text&&a.status==='pending'));
    const [a,b]=annotations;a.text='Edited note';a.status='accepted';b.status='rejected';
    const manual={id:'m',source:'manual',page:1,x:.2,y:.1,excerpt:'Sensor',text:'Include calibration uncertainty.',status:'saved'};
    let p=ws.saveAnnotations(id,[b,a,manual]);assert.equal(p.annotations[0].id,'m');
    assert.equal(ws.get(id).annotations[1].text,'Edited note');
    p=ws.saveAnnotations(id,[{...a,status:'reset',originalAiText:'spoof'},b]);assert.equal(p.annotations.length,2);
    assert.equal(p.annotations[0].text,'Check synchronized');assert.throws(()=>ws.finalizeReview(id,{engine}));
    ws.saveAnnotations(id,[manual,a,b]);ws.finalizeReview(id,{engine});ws.finalizeReview(id,{engine});
    assert.equal(ws.get(id).status,'finalized');assert.throws(()=>ws.saveAnnotations(id,[]));
    assert.deepEqual(engine.listProposals().map(p=>p.status),['pending','pending']);assert.deepEqual(store.allNodes(),before);
  }));
  it('registers exact same-origin routes and completes a review through HTTP handlers',()=>fixture(async(dir)=>{
    const {apply}=await import('../../dsh/host.mjs'),routes=new Map(),tools=new Map();
    const ctx={agents:{list:()=>[]},on(){},inject:(_,f)=>f(ctx),effect:f=>f(),tools:{register:t=>tools.set(t.name,t)},webServer:{register:r=>routes.set(r.path,r)}};
    apply(ctx,{dataDir:dir});
    async function call(endpoint,body,site='same-origin'){
      const url='/advisor-memory/'+endpoint,req=Readable.from(body?[JSON.stringify(body)]:[]);Object.assign(req,{url,method:body?'POST':'GET',headers:{'sec-fetch-site':site,'content-type':'application/json'}});
      const res={statusCode:200,setHeader(k,v){this[k]=v;},end(data){this.data=data;}};
      await routes.get(url.split('?')[0]).handler(req,res);assert.equal(res['Cache-Control'],'no-store');assert.equal(res['X-Content-Type-Options'],'nosniff');return res;
    }
    for(const route of routes.values()){assert.equal(route.kind,'exact');assert.equal((await call(route.path.slice(16),null,'cross-site')).statusCode,403);}
    for(const name of ['viewer','styles.css','assets/app.js'])assert.equal((await call(name)).statusCode,200);
    // Raw binary PDF upload (avoids Base64 33% bloat & supports large theses)
    const rawReq=Readable.from([sample()]);
    Object.assign(rawReq,{url:'/advisor-memory/papers?filename=Binary%20Test.pdf',method:'POST',headers:{'sec-fetch-site':'same-origin','content-type':'application/pdf'}});
    const rawRes={statusCode:200,setHeader(k,v){this[k]=v;},end(data){this.data=data;}};
    await routes.get('/advisor-memory/papers').handler(rawReq,rawRes);
    assert.equal(rawRes.statusCode,200);
    const binImported=JSON.parse(rawRes.data);
    assert.equal(binImported.title,'Tactile calibration');
    assert.deepEqual((await call('paper/pdf?id='+binImported.id)).data,sample());
    // Non-PDF raw binary upload returns clean 400 error JSON (no artificial file size cap)
    const badPdfReq=Readable.from([Buffer.from('NOT_A_PDF_HEADER')]);
    Object.assign(badPdfReq,{url:'/advisor-memory/papers?filename=Bad.pdf',method:'POST',headers:{'sec-fetch-site':'same-origin','content-type':'application/pdf'}});
    const badPdfRes={statusCode:200,setHeader(k,v){this[k]=v;},end(data){this.data=data;}};
    await routes.get('/advisor-memory/papers').handler(badPdfReq,badPdfRes);
    assert.equal(badPdfRes.statusCode,400);
    assert.match(JSON.parse(badPdfRes.data).error,/Expected a PDF document/);
    // List endpoint omits heavy pages payload while ?id= returns full pages
    const summaryList=JSON.parse((await call('papers')).data);
    assert.ok(summaryList.every(item=>!('pages' in item)));
    const imported=JSON.parse((await call('papers',{filename:'Test.pdf',base64:sample().toString('base64')})).data);
    assert.deepEqual((await call('paper/pdf?id='+imported.id)).data,sample());
    if(imported.pages[0].textBlocks.length){
      const page=await call('paper/page?id='+imported.id+'&page=1');
      assert.equal(page['Content-Type'],'image/png');assert.equal(page.data.toString('ascii',1,4),'PNG');
      // Add AI accepted, AI rejected, and Manual saved annotations -> export uniform native PDF
      const reviewed=JSON.parse((await call('paper/auto-review',{id:imported.id})).data);
      const annotations=[
        ...reviewed.annotations.map(a=>({...a,status:'accepted'})),
        {id:'ai-rej',source:'ai',page:1,x:.3,y:.5,excerpt:'',text:'Rejected AI note',originalAiText:'Rejected AI note',status:'rejected'},
        {id:'man-exp',source:'manual',page:1,x:.4,y:.6,excerpt:'Tactile calibration',text:'Advisor manual comment',status:'saved'}
      ];
      // Persist directly via seeded AI + manual; replace reviewed list cleanly with one accepted AI + manual
      const acceptedAi={id:'ai-exp',source:'ai',page:1,x:.2,y:.2,excerpt:'Tactile',text:'Accepted AI comment',originalAiText:'Accepted AI comment',status:'accepted'};
      const wsLocal=ReviewWorkspace.open(dir);
      const list=wsLocal.ensureSeeded();
      const target=list.find(v=>v.id===imported.id);
      target.status='waiting_for_check';
      target.annotations=[acceptedAi,annotations[annotations.length-2],annotations[annotations.length-1]];
      wsLocal.write(list);
      const expRes=await call('paper/export?id='+imported.id);
      assert.equal(expRes.statusCode,200);
      assert.equal(expRes['Content-Type'],'application/pdf');
      assert.match(expRes['Content-Disposition'],/attachment;.*_Edition2_Reviewed\.pdf/);
      assert.ok(expRes.data.subarray(0,5).equals(Buffer.from('%PDF-')));
      const outTmp=path.join(dir,'exported-check.pdf');
      fs.writeFileSync(outTmp,expRes.data);
      const pyBin=testPythonBin();
      const inspect=JSON.parse(execFileSync(pyBin,['-c','import json,sys,pymupdf; d=pymupdf.open(sys.argv[1]); print(json.dumps([{"type":a.type[1],"title":a.info.get("title"),"subject":a.info.get("subject"),"content":a.info.get("content")} for p in d for a in (p.annots() or [])]))',outTmp],{encoding:'utf8'}));
      assert.ok(inspect.length>=2);
      assert.ok(inspect.every(a=>a.title==='Advisor'&&a.subject==='Review Comment'));
      assert.ok(inspect.some(a=>a.content==='Accepted AI comment'));
      assert.ok(inspect.some(a=>a.content==='Advisor manual comment'));
      assert.ok(!inspect.some(a=>a.content==='Rejected AI note'));
      // POST /paper/export saves directly to disk (works inside DSH iframe without blob download)
      const diskOut=path.join(dir,'disk-export-check.pdf');
      const postExp=JSON.parse((await call('paper/export',{id:imported.id,outputPath:diskOut})).data);
      assert.equal(postExp.ok,true);
      assert.equal(postExp.savedPath,diskOut);
      assert.equal(postExp.annotationCount,2);
      assert.ok(fs.readFileSync(diskOut).subarray(0,5).equals(Buffer.from('%PDF-')));
      // POST /paper/reveal rejects paths outside Downloads & workspace exports
      const badReveal=await call('paper/reveal',{savedPath:diskOut,action:'reveal'});
      assert.equal(badReveal.statusCode,400);
      // DSH advisor_export_pdf tool resolves paper and exports uniform native PDF
      assert.ok(tools.has('advisor_export_pdf'));
      const toolOut=path.join(dir,'tool-export-check.pdf');
      const toolRes=await tools.get('advisor_export_pdf').execute({paperId:imported.id,outputPath:toolOut});
      assert.equal(toolRes.ok,true);
      assert.equal(toolRes.annotationCount,2);
      assert.ok(fs.readFileSync(toolOut).subarray(0,5).equals(Buffer.from('%PDF-')));
    }
    const id=JSON.parse((await call('papers')).data).find(p=>p.status==='todo').id;
    const p=JSON.parse((await call('paper/auto-review',{id})).data);assert.equal(p.status,'waiting_for_check');
    assert.equal((await call('paper/annotations',{id,annotations:p.annotations.map(a=>({...a,status:'accepted'}))})).statusCode,200);
    assert.equal(JSON.parse((await call('paper/finalize',{id})).data).status,'finalized');
    assert.equal(JSON.parse((await call('papers?id='+id)).data).id,id);
    if(imported.pages[0].textBlocks.length){
      const pyBin=testPythonBin();
      const demoOut=path.join(dir,'demo-export-check.pdf');
      const demoExp=JSON.parse((await call('paper/export',{id,outputPath:demoOut})).data);
      assert.equal(demoExp.ok,true);
      assert.ok(fs.readFileSync(demoOut).subarray(0,5).equals(Buffer.from('%PDF-')));
      const demoAnnots=JSON.parse(execFileSync(pyBin,['-c','import json,sys,pymupdf; d=pymupdf.open(sys.argv[1]); print(json.dumps([a.info.get("title") for p in d for a in (p.annots() or [])]))',demoOut],{encoding:'utf8'}));
      assert.ok(demoAnnots.length>=1&&demoAnnots.every(t=>t==='Advisor'));
    }
  }));
  it('excludes front-matter, cover and TOC pages on multi-page theses and supports forced rerun preserving manual notes',()=>fixture(async(dir,ws,engine)=>{
    const {store}=engine;
    store.putNode({id:'c_hyst',nodeType:'criterion',status:'active',severity:'SHOULD_RAISE',
      content:'Require baseline recalibration parity across hysteresis loops',
      triggerCondition:'baseline runs without tactile recalibration under shear hysteresis cycles'});
    store.putNode({id:'c_ablate',nodeType:'criterion',status:'active',severity:'SHOULD_RAISE',
      content:'Isolate individual loss weights with leave-one-out ablation',
      triggerCondition:'aggregate loss combines regularization terms without ablation separation'});
    const pages=[
      {pageNumber:1,width:612,height:792,title:'',sections:[],textBlocks:[{text:'DOCTORAL THESIS\nMethod Model Data Learning Results Table Figure Tactile Manipulation Baseline Thesis Chapter',x:.1,y:.3,w:.8,h:.3}]},
      {pageNumber:2,width:612,height:792,title:'',sections:[],textBlocks:[{text:'Abstract\nThis thesis studies baseline hysteresis recalibration and ablation terms in tactile robot learning models.',x:.1,y:.2,w:.8,h:.3}]},
      {pageNumber:3,width:612,height:792,title:'',sections:[],textBlocks:[{text:'Table of Contents\n1 Introduction .... 4\n2 Tactile Recalibration .... 6\n3 Loss Ablation .... 9\nReferences .... 12',x:.1,y:.2,w:.8,h:.5}]},
      ...[4,5,6,7,8,9,10,11].map(num=>({pageNumber:num,width:612,height:792,title:'',sections:[],textBlocks:[{
        text:num===6
          ?'In Chapter 2, Figure 4 evaluates repeated shear hysteresis cycles where the baseline runs without tactile recalibration compared to our online drift compensation policy across 400 grasps.'
          :num===9
          ?'Section 4.3 defines an aggregate loss combining multiple regularization terms without ablation separation across individual training weights.'
          :`Section ${num} examines compliant contact mechanics and proprioceptive state filtering on standard fixtures without triggering specific failure modes.`,
        x:.09,y:.28,w:.82,h:.22
      }]})),
      {pageNumber:12,width:612,height:792,title:'',sections:[],textBlocks:[{text:'References\n[1] Calibration of tactile hysteresis cycles without ablation.',x:.1,y:.2,w:.8,h:.4}]},
      {pageNumber:13,width:612,height:792,title:'',sections:[],textBlocks:[{text:'[2] Smith, J. (2022). Calibration of tactile hysteresis cycles.\n[3] Lee, K. (2023). Baseline runs without tactile recalibration.\n[4] Park, M. (2024). Aggregate loss ablation separation.',x:.1,y:.2,w:.8,h:.6}]}
    ];
    const all=ws.ensureSeeded();
    const thesis={id:'thesis-sim',title:'Simulated\nThesis',firstAuthor:'Alex',edition:1,status:'todo',pdfPath:null,pageCount:13,pages,annotations:[],createdAt:Date.now(),updatedAt:Date.now()};
    all.push(thesis);ws.write(all);
    const reviewed=await ws.runAutoReview('thesis-sim',{store,engine});
    assert.ok(reviewed.annotations.length>=2);
    assert.ok(reviewed.annotations.every(a=>a.page>=4 && a.page<=11),'Must skip cover (p1), abstract (p2), TOC (p3), references (p12-13)');
    assert.deepEqual(reviewed.annotations.map(a=>a.page),[6,9]);
    // Preserve manual annotation on force rerun
    ws.saveAnnotations('thesis-sim',[...reviewed.annotations,{id:'man-1',source:'manual',page:7,x:.5,y:.5,excerpt:'contact',text:'Advisor manual note',status:'saved'}]);
    const rerun=await ws.runAutoReview('thesis-sim',{store,engine,force:true});
    assert.ok(rerun.annotations.some(a=>a.id==='man-1'&&a.source==='manual'));
    assert.ok(rerun.annotations.filter(a=>a.source==='ai').every(a=>a.page>=4 && a.page<=11));
  }));
  it('supports sourceFile streaming import, self-healing ensureParsed, and newline-free export filenames',()=>fixture(async(dir,ws)=>{
    const stagePdf=path.join(dir,'streamed.pdf');
    fs.writeFileSync(stagePdf,sample());
    const p=await ws.importPdf({sourceFile:stagePdf,filename:'Multiline.pdf',title:'Contact Force Control\nUsing Three-Finger\tGripper'});
    assert.ok(!fs.existsSync(stagePdf),'sourceFile should be moved into workspace');
    assert.equal(p.title,'Contact Force Control Using Three-Finger Gripper');
    // Simulate a previously failed parse entry and ensure ensureParsed heals it cleanly
    const list=ws.ensureSeeded();
    const broken=list.find(v=>v.id===p.id);
    broken.pages=[{pageNumber:1,width:612,height:792,title:'PDF preview unavailable',sections:[],textBlocks:[]}];
    broken.pageCount=1;
    broken.parseError='Python/PyMuPDF unavailable';
    ws.write(list);
    const healed=await ws.ensureParsed(p.id);
    if(healed.pages[0]?.textBlocks?.length){
      assert.equal(healed.parseError,undefined);
      const exp=await ws.exportAnnotatedPdf(p.id,{saveToDisk:false});
      assert.ok(!/[\r\n]/.test(exp.filename),'Export filename must never contain newlines');
    }
  }));
  it('setup-advisor CLI supports clean empty init, --no-demo, --list-packs and optional domain packs',()=>{
    const setupBin=path.resolve(__dirname,'../../bin/setup-advisor.mjs');
    const registry=JSON.parse(execFileSync(process.execPath,[setupBin,'--list-packs'],{encoding:'utf8'}));
    assert.ok(Array.isArray(registry.packs)&&registry.packs.some(p=>p.id==='robotics-embodied-ai'));
    const emptyDir=tmpDir('setup-empty');
    try{
      const emptyRes=JSON.parse(execFileSync(process.execPath,[setupBin,'--empty','--no-demo','--memory-dir',emptyDir],{encoding:'utf8'}));
      assert.equal(emptyRes.memory.mode,'empty');
      assert.equal(emptyRes.memory.nodesCount,0);
      assert.ok(fs.existsSync(path.join(emptyDir,'.no-workspace-seed')));
      assert.deepEqual(ReviewWorkspace.open(emptyDir).ensureSeeded(),[]);
    }finally{fs.rmSync(emptyDir,{recursive:true,force:true});}
    const packDir=tmpDir('setup-pack');
    try{
      const packRes=JSON.parse(execFileSync(process.execPath,[setupBin,'--pack','robotics-embodied-ai','--no-demo','--memory-dir',packDir],{encoding:'utf8'}));
      assert.equal(packRes.memory.mode,'pack');
      assert.equal(packRes.memory.nodesCount,128);
      assert.equal(packRes.memory.criteriaCount,26);
    }finally{fs.rmSync(packDir,{recursive:true,force:true});}
  });
});
