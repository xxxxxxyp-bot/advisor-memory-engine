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
function answerFixture(prompt) {
  const {requests}=JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
  return JSON.stringify(requests.map(r=>{
    const [ref,quote]=Object.entries(r.passages)[0];
    return {id:r.id,status:'missing',availability:'unknown',answer:'Unreported in manuscript',gap:r.request,impact:'Cannot reproduce the experiment.',ref,quote,residual:r.request};
  }));
}
function auditFixture(prompt) {
  const {drafts}=JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
  return JSON.stringify(drafts.map(d=>({id:d.id,edits:d.sentences.filter(s=>s.role==='action').map(({index,text})=>({index,text,refs:[d.anchor]}))})));
}
function reviewer(pages, targets) {
  return async ({prompt}) => prompt.startsWith('Answer each')?answerFixture(prompt):prompt.startsWith('Edit the supplied') ? auditFixture(prompt) : JSON.stringify(targets.map(([page,index,comment,criterionId],id)=>{
    const ref='p'+page+'#'+index;
    if(prompt.startsWith("Adjudicate")) return {id,status:"keep",reason:"Evidence insufficient",counter:null,anchor:ref,quote:pages[page-1].textBlocks[index].text,refs:[ref],gap:comment,consequence:"The comparison is unclear.",action:"Report the missing measurement."};
    return {anchor:ref,quote:pages[page-1].textBlocks[index].text,comment,refs:[ref],criterionId};
  }));
}
async function fixture(test,seed=false){
  const dir=tmpDir('review-workspace');
  try {await test(dir,ReviewWorkspace.open(dir,{seed}),await MemoryEngine.open({dir}));}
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
  it('starts cleanly with an empty queue by default and seeds only when opted in without marker',()=>{
    const cleanDir=tmpDir('review-default-empty');
    try {
      const wsClean=ReviewWorkspace.open(cleanDir);
      assert.deepEqual(wsClean.ensureSeeded(),[]);
    } finally { fs.rmSync(cleanDir,{recursive:true,force:true}); }
    return fixture((dir)=>{
      const seeded=ReviewWorkspace.open(path.join(dir,'seeded'),{seed:true});
      const all=seeded.ensureSeeded();
      assert.equal(all.filter(p=>p.status==='waiting_for_check').length,4);
      assert.equal(all.filter(p=>p.status==='todo'&&!p.annotations.length).length,6);
      assert.deepEqual(ReviewWorkspace.open(path.join(dir,'empty'),{seed:false}).ensureSeeded(),[]);
    });
  });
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
    const {annotations}=await ws.runAutoReview(id,{store,engine,callLlm:reviewer(ws.get(id).pages,[[1,0,'Explain the synchronization tolerance','a'],[2,0,'Check trials','b']])});assert.equal(annotations.length,2);
    assert.deepEqual(annotations.map(a=>a.page),[1,2]);assert.ok(annotations.every(a=>a.originalAiText===a.text&&a.status==='pending'));
    const [a,b]=annotations;a.text='Edited note';a.status='accepted';b.status='rejected';
    const manual={id:'m',source:'manual',page:1,x:.2,y:.1,excerpt:'Sensor',text:'Include calibration uncertainty.',status:'saved'};
    let p=ws.saveAnnotations(id,[b,a,manual]);assert.equal(p.annotations[0].id,'m');
    assert.equal(ws.get(id).annotations[1].text,'Edited note');
    p=ws.saveAnnotations(id,[{...a,status:'reset',originalAiText:'spoof'},b]);assert.equal(p.annotations.length,2);
    assert.equal(p.annotations[0].text,a.originalAiText);assert.throws(()=>ws.finalizeReview(id,{engine}));
    ws.saveAnnotations(id,[manual,a,b]);ws.finalizeReview(id,{engine});ws.finalizeReview(id,{engine});
    assert.equal(ws.get(id).status,'finalized');assert.throws(()=>ws.saveAnnotations(id,[]));
    assert.deepEqual(engine.listProposals().map(p=>p.status),['pending','pending']);assert.deepEqual(store.allNodes(),before);
  },true));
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
      const failedReview=await call('paper/auto-review',{id:imported.id});
      assert.ok(failedReview.statusCode>=400);
      const annotations=[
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
    ctx.get=name=>name==='agentDefaultModel'?{currentSelection:()=>({provider:'test',model:'test'})}:
      {async *stream(){yield {type:'text-delta',text:'[]'};}};
    const id=binImported.id;
    const p=JSON.parse((await call('paper/auto-review',{id})).data);assert.equal(p.status,'waiting_for_check');
    assert.equal((await call('paper/annotations',{id,annotations:[...p.annotations.map(a=>({...a,status:'accepted'})),{id:'manual-route',source:'manual',page:1,x:.2,y:.3,text:'Check calibration.',status:'saved'}]})).statusCode,200);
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
    const callLlm=reviewer(pages,[[6,0,'Verify calibration','c_hyst'],[9,0,'Clarify ablation','c_ablate']]);
    const reviewed=await ws.runAutoReview('thesis-sim',{store,engine,callLlm});
    assert.ok(reviewed.annotations.length>=2);
    assert.ok(reviewed.annotations.every(a=>a.page>=4 && a.page<=11),'Must skip cover (p1), abstract (p2), TOC (p3), references (p12-13)');
    assert.deepEqual(reviewed.annotations.map(a=>a.page),[6,9]);
    // Preserve manual annotation on force rerun
    ws.saveAnnotations('thesis-sim',[...reviewed.annotations,{id:'man-1',source:'manual',page:7,x:.5,y:.5,excerpt:'contact',text:'Advisor manual note',status:'saved'}]);
    const rerun=await ws.runAutoReview('thesis-sim',{store,engine,callLlm,force:true});
    assert.ok(rerun.annotations.some(a=>a.id==='man-1'&&a.source==='manual'));
    assert.ok(rerun.annotations.filter(a=>a.source==='ai').every(a=>a.page>=4 && a.page<=11));
  }));
  it('supports sourceFile streaming import, self-healing ensureParsed, and newline-free export filenames',()=>fixture(async(dir,ws,engine)=>{
    const stagePdf=path.join(dir,'streamed.pdf');
    fs.writeFileSync(stagePdf,sample());
    const p=await ws.importPdf({sourceFile:stagePdf,filename:'Multiline.pdf',title:'Visual Odometry\nUsing Dual-Band\tImaging'});
    assert.ok(!fs.existsSync(stagePdf),'sourceFile should be moved into workspace');
    assert.equal(p.title,'Visual Odometry Using Dual-Band Imaging');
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
      await assert.rejects(ws.exportAnnotatedPdf(p.id,{saveToDisk:false}),/Review incomplete/);
      await ws.runAutoReview(p.id,{store:engine.store,callLlm:async()=>'[]'});
      ws.saveAnnotations(p.id,[{id:'title-check',source:'manual',status:'saved',page:1,x:.1,y:.2,text:'Verify the title.'}]);
      const exp=await ws.exportAnnotatedPdf(p.id,{saveToDisk:false});
      assert.ok(!/[\r\n]/.test(exp.filename),'Export filename must never contain newlines');
    }
  }));
  it('hardens rotated pages, CropBox origins, password locks, scanned PDFs, A0 posters, hyphenated exports and Chinese bigrams',()=>fixture(async(dir,ws,engine)=>{
    const pyBin=testPythonBin();
    const {store}=engine;

    // 1. Rotated 90 deg + non-zero CropBox origin PDF -> coords must stay inside [0, 1] and save cleanly
    const rotCropPdf=path.join(dir,'rot_crop.pdf');
    execFileSync(pyBin,['-c',`
import sys, pymupdf
doc = pymupdf.open()
p1 = doc.new_page(width=612, height=792)
p1.set_rotation(90)
p1.insert_text((80, 120), "Rotated table baseline calibration and tactile hysteresis evaluation across cycles.")
p2 = doc.new_page(width=700, height=900)
p2.set_cropbox(pymupdf.Rect(40, 50, 640, 830))
p2.insert_text((90, 130), "Cropped origin block with de-hyphenated recal-\\nibration check on real robot.")
doc.save(sys.argv[1])
`,rotCropPdf]);
    const rotPaper=await ws.importPdf({buffer:fs.readFileSync(rotCropPdf),filename:'rot_crop.pdf'});
    assert.equal(rotPaper.pageCount,2);
    assert.ok(rotPaper.pages[0].textBlocks.length>=1,'Rotated page must preserve text blocks');
    assert.ok(rotPaper.pages[1].textBlocks.length>=1,'CropBox page must preserve text blocks');
    for(const pg of rotPaper.pages){
      for(const b of pg.textBlocks){
        assert.ok(b.x>=0&&b.x<=1&&b.y>=0&&b.y<=1,'Coords must be normalized within [0,1]');
      }
    }
    const expSpec={id:'rot-exp',source:'manual',page:2,x:rotPaper.pages[1].textBlocks[0].x,y:rotPaper.pages[1].textBlocks[0].y,excerpt:'recal-\nibration check',text:'Verify hyphenated highlight.',status:'saved'};
    await ws.runAutoReview(rotPaper.id,{store,engine,callLlm:async()=>'[]'});
    ws.saveAnnotations(rotPaper.id,[expSpec]);
    const expRot=await ws.exportAnnotatedPdf(rotPaper.id,{saveToDisk:false});
    assert.ok(expRot.buffer.subarray(0,5).equals(Buffer.from('%PDF-')));

    // 2. Password-protected PDF -> reports actionable password error on importPdf & renderPdfPage
    const lockedPdf=path.join(dir,'locked.pdf');
    execFileSync(pyBin,['-c',`
import sys, pymupdf
doc = pymupdf.open()
doc.new_page().insert_text((72,72), "Secret")
doc.save(sys.argv[1], encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="advisor123", owner_pw="owner123")
`,lockedPdf]);
    const locked=await ws.importPdf({buffer:fs.readFileSync(lockedPdf),filename:'locked.pdf'});
    assert.match(String(locked.parseError||''),/password/i);

    // 3. Scanned image-only PDF -> sets textWarning while PNG preview renders cleanly
    const scanPdf=path.join(dir,'scanned.pdf');
    execFileSync(pyBin,['-c',`
import sys, io, pymupdf
from PIL import Image
im = Image.new("RGB", (300, 400), (240, 240, 240))
buf = io.BytesIO(); im.save(buf, format="PNG")
doc = pymupdf.open()
p = doc.new_page(width=595, height=842)
p.insert_image(pymupdf.Rect(50, 50, 540, 790), stream=buf.getvalue())
doc.save(sys.argv[1])
`,scanPdf]);
    const scanned=await ws.importPdf({buffer:fs.readFileSync(scanPdf),filename:'scanned.pdf'});
    assert.match(String(scanned.textWarning||''),/Scanned/i);
    const scanPng=await ws.renderPdfPage(scanned.id,1);
    assert.equal(scanPng.buffer.toString('ascii',1,4),'PNG');
    await assert.rejects(ws.runAutoReview(scanned.id,{store,engine}),/OCR/);

    // 4. Giant A0 poster -> PNG render clamps longest side <= 2400px (prevents OOM/timeout)
    const posterPdf=path.join(dir,'poster_a0.pdf');
    execFileSync(pyBin,['-c',`
import sys, pymupdf
doc = pymupdf.open()
p = doc.new_page(width=2384, height=3370)
p.insert_text((200, 300), "A0 Poster Title")
doc.save(sys.argv[1])
`,posterPdf]);
    const poster=await ws.importPdf({buffer:fs.readFileSync(posterPdf),filename:'poster_a0.pdf'});
    const posterPng=await ws.renderPdfPage(poster.id,1,144);
    const wh=execFileSync(pyBin,['-c','import sys,io,json; from PIL import Image; im=Image.open(io.BytesIO(sys.stdin.buffer.read())); print(json.dumps(im.size))'],{input:posterPng.buffer,encoding:'utf8'});
    const [pw,ph]=JSON.parse(wh);
    assert.ok(Math.max(pw,ph)<=2400,`Poster PNG should clamp <=2400px, got ${pw}x${ph}`);

    // 5. Chinese bigram matching + Chinese back-matter exclusion
    store.putNode({id:'zh_crit',nodeType:'criterion',status:'active',severity:'SHOULD_RAISE',
      content:'核查触觉传感器标定与重复性滞回误差',triggerCondition:'传感器标定滞回误差'});
    const zhAll=ws.ensureSeeded();
    zhAll.push({id:'zh-thesis',title:'中文触觉论文',firstAuthor:'测试',edition:1,status:'todo',pdfPath:null,pageCount:7,pages:[
      {pageNumber:1,width:595,height:842,title:'',sections:[],textBlocks:[{text:'学位论文封面 传感器标定滞回误差',x:.1,y:.2,w:.8,h:.3}]},
      ...[2,3,4,5].map(n=>({pageNumber:n,width:595,height:842,title:'',sections:[],textBlocks:[{
        text:n===4?'第四章详细分析柔性触觉阵列中的传感器标定过程与剪切滞回误差收敛特性，并补充物理对照实验参数。':'第'+n+'章探讨柔性电子皮肤的力学特性与硬件接入流程，并在标准试验台上对比多组输入信号稳定性与时延表现。',
        x:.1,y:.2,w:.8,h:.3
      }]})),
      {pageNumber:6,width:595,height:842,title:'',sections:[],textBlocks:[{text:'参考文献\n[1] 传感器标定与滞回误差综述',x:.1,y:.2,w:.8,h:.3}]},
      {pageNumber:7,width:595,height:842,title:'',sections:[],textBlocks:[{text:'致 谢\n感谢传感标定与滞回误差实验室的帮助',x:.1,y:.2,w:.8,h:.3}]}
    ],annotations:[],createdAt:Date.now(),updatedAt:Date.now()});
    ws.write(zhAll);
    const zhRev=await ws.runAutoReview('zh-thesis',{store,engine,callLlm:reviewer(ws.get('zh-thesis').pages,[[4,0,'请核实标定误差','zh_crit']])});
    assert.ok(zhRev.annotations.some(a=>a.page===4&&a.criterionId==='zh_crit'));
    assert.ok(zhRev.annotations.every(a=>a.page>=2&&a.page<=5));
  }));
  it('does not replace edits or a later review when an earlier rerun completes',()=>fixture(async(dir,ws,engine)=>{
    const {store}=engine;
    const id=ws.ensureSeeded().find(p=>p.status==='todo').id;
    await ws.runAutoReview(id,{store,callLlm:async()=>'[]'});
    for(const action of ['edit','review']){
      let ready,release;
      const started=new Promise(resolve=>{ready=resolve;});
      const resume=new Promise(resolve=>{release=resolve;});
      const pending=ws.runAutoReview(id,{store,force:true,callLlm:async()=>{
        ready();await resume;return '[]';
      }});
      await started;
      if(action==='edit'){
        ws.saveAnnotations(id,[{id:'concurrent',source:'manual',page:1,x:.1,y:.1,text:'Keep edit',status:'saved'}]);
      }else{
        await ws.runAutoReview(id,{store,force:true,callLlm:async()=>'[]'});
      }
      const latest=ws.get(id);
      release();
      await assert.rejects(pending,/changed during review/);
      assert.deepEqual(ws.get(id),latest);
    }
  },true));
  it('passes chapter flags as leads without posting automatic comments',()=>fixture(async(dir,ws,engine)=>{
    const ingest=require('../src/pdf_ingest');
    const original=ingest.auditPdf;
    const papers=ws.ensureSeeded();
    const paper=papers.find(p=>p.status==='waiting_for_check');
    paper.pdfPath='pdfs/test.pdf';
    ws.write(papers);
    ingest.auditPdf=async()=>({chapter_balance:{median_pages:5,thin_chapters:[
      {title:'References',start_page:2,page_count:1},
      {title:'Experiments',start_page:1,page_count:1}
    ]}});
    try {
      const result=await ws.runAutoReview(paper.id,{store:engine.store,force:true,callLlm:async({prompt})=>{assert.ok(prompt.includes('Experiments')); return '[]';}});
      assert.equal(result.annotations.length,0);
    } finally { ingest.auditPdf=original; }
  },true));
  it('reads distant counterevidence and closes a candidate before writing a finding',async()=>{
    const {reviewManuscript}=require('../src/global_review');
    const block=text=>({text,x:.1,y:.2,w:.7});
    const pages=[{pageNumber:1,textBlocks:[block('A'.repeat(31900))]},
      {pageNumber:2,textBlocks:[block('B'.repeat(35000)+' Appendix: controlled ablation addresses this.')]},
      {pageNumber:3,textBlocks:[]}];
    const maps=[],checks=[];
    const result=await reviewManuscript(pages,[],async({prompt})=>{
      if(prompt.startsWith('Adjudicate')) {checks.push(prompt);return JSON.stringify([{id:0,status:'drop',reason:'The appendix answers this.',refs:['p2#0']}]);}
      maps.push(prompt);
      return JSON.stringify([{anchor:'p1#0',comment:'Check ablation',refs:['p1#0'],quote:'AAA'}]);
    });
    assert.ok(maps.some(s=>s.includes('Appendix: controlled ablation')));
    assert.ok(checks.some(s=>s.includes('Appendix: controlled ablation')));
    assert.deepEqual(result.hits,[]);
    assert.equal(result.coverage.decisions[0].status,'drop');
    assert.deepEqual(result.coverage.unreadPages,[3]);
    await assert.rejects(reviewManuscript(pages.slice(0,1),[],async()=>'invalid JSON'));
  });
  it('defers all episode evidence to adjudication for exactly the candidate rules',async()=>{
    const {reviewManuscript}=require('../src/global_review');
    const cards=['one','two','criterion:3'].map(id=>({
      criterion:{id,content:id,severity:'SHOULD_RAISE'},
      evidence:Array.from({length:20},(_,i)=>({relation:['TRIGGERS_BLOCK','SATISFIES_PASS','IGNORED_WHEN'][i%3],
        node:{nodeType:'episode',manuscriptExcerpt:'Historical excerpt '+i,reviewComment:'Review '+i}}))
    }));
    const inputs=[];
    await reviewManuscript([{pageNumber:1,textBlocks:[{text:'Manuscript text.'}]}],cards,async({prompt})=>{
      inputs.push(JSON.parse(prompt.slice(prompt.indexOf('\n{')+1)));
      return inputs.length===1 ? JSON.stringify([{criterionId:3,relatedCriterionIds:['one','3']}]) : JSON.stringify([{id:0,status:'drop',reason:'Answered',refs:['p1#0']}]);
    });
    assert.deepEqual(inputs[0].rules.map(r=>r.id),['one','two','criterion:3']);
    assert.ok(inputs[0].rules.every(r=>!('cases' in r)));
    assert.deepEqual(inputs[1].rules.map(r=>[r.id,r.cases.length]),[['one',20],['criterion:3',20]]);
    assert.deepEqual(inputs[0].manuscript,inputs[1].manuscript);
  });
  it('enforces complete dispositions, merge targets and numerical comparison direction',async()=>{
    const {reviewManuscript}=require('../src/global_review');
    const pages=[{pageNumber:1,textBlocks:[{text:'A 92.5'},{text:'B 83.1'}]}];
    const keep={id:0,status:'keep',reason:'Unresolved',anchor:'p1#0',quote:'92.5',refs:['p1#0'],counter:null,gap:'Baseline unclear.',consequence:'Different estimands.',action:'Specify comparator.'};
    const merge={id:1,status:'merge',targetId:0,reason:'Same revision',refs:['p1#1']};
    const run=decisions=>reviewManuscript(pages,[],async({prompt})=>prompt.startsWith('Answer each')?answerFixture(prompt):prompt.startsWith('Edit the supplied')?auditFixture(prompt):JSON.stringify(prompt.startsWith('Read')?[{},{}]:prompt.startsWith('Repair')?[]:decisions));
    await assert.rejects(run([keep]),/Missing/);
    await assert.rejects(run([keep,keep]),/duplicate/);
    await assert.rejects(run([keep,{...merge,targetId:1}]),/merge target/);
    const dismissed=await run([merge,{...keep,status:'drop'}]);
    assert.deepEqual(dismissed.coverage.decisions.map(d=>d.status),['drop','drop']);
    const result=await run([merge,keep]);
    assert.deepEqual(result.hits[0].refs,['p1#0','p1#1']);
    const comparison={metric:'accuracy',unit:'%',left:{label:'A',ref:'p1#0',value:92.5},right:{label:'B',ref:'p1#1',value:83.1},relation:'<'};
    await assert.rejects(run([{...keep,comparison},merge]),/verifiable/);
  });
  it('retries only ambiguous or missing decisions using their original candidate ids',async()=>{
    const {reviewManuscript}=require('../src/global_review');
    const calls=[];
    const pages=[{pageNumber:1,textBlocks:[{text:'Test manuscript.'}]}];
    const result=await reviewManuscript(pages,[],async({prompt})=>{
      if(prompt.startsWith('Read')) return '[{},{},{}]';
      const {candidates}=JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
      calls.push(candidates.map(c=>c.id));
      const ids=calls.length===1?[2,0,0]:[1,0];
      return JSON.stringify(ids.map(id=>({id,status:'drop',reason:'Addressed in text.',refs:['p1#0']})));
    });
    assert.deepEqual(calls,[[0,1,2],[0,1]]);
    assert.equal(result.coverage.decisions.length,3);
  });
  it('reports a failed citation and preserves independently verified opinions',async()=>{
    const {reviewManuscript}=require('../src/global_review');
    const base={status:'keep',reason:'Evidence insufficient',counter:null,anchor:'p1#0',refs:['p1#0'],gap:'Missing uncertainty.',consequence:'Precision is unclear.',action:'Report the interval.'};
    const result=await reviewManuscript([{pageNumber:1,textBlocks:[{text:'Measured 17.'}]}],[],async({prompt})=>prompt.startsWith('Answer each')?answerFixture(prompt):prompt.startsWith('Edit the supplied')?auditFixture(prompt):
      JSON.stringify(prompt.startsWith('Adjudicate')?[{...base,id:0,quote:'Measured 18.'},{...base,id:1,quote:'Measured 17.'}]:[{},{}]));
    assert.deepEqual(result.coverage.unverifiedCandidates,[0]);
    assert.equal(result.hits.length,1);
  });
  it('retains distinct issues beyond ten and rejects repeated opinions and copied actions',async()=>{
    const {reviewManuscript}=require('../src/global_review');
    const textBlocks=Array.from({length:14},(_,i)=>({text:'Con-\ntrol measure '+i+'.'}));
    const candidates=textBlocks.map((_,i)=>({anchor:'p1#'+i}));
    const decisions=candidates.map((c,id)=>({...c,id,status:'keep',reason:'Evidence insufficient',counter:null,quote:'Control measure '+id+'.',refs:[c.anchor],
      gap:'Missing precision for measure '+id,consequence:'Reliability is unknown.',action:'Report measurement uncertainty.'}));
    decisions[12].gap=decisions[0].gap;
    decisions[13].action='Control measure 13.';
    const result=await reviewManuscript([{pageNumber:1,textBlocks}],[],async({prompt})=>prompt.startsWith('Answer each')?answerFixture(prompt):prompt.startsWith('Edit the supplied')?auditFixture(prompt):
      JSON.stringify(prompt.startsWith('Adjudicate')?decisions:candidates));
    assert.equal(result.hits.length,12);
    assert.equal(result.hits[0].quote,textBlocks[0].text);
  });
  it('publishes only surviving actionable clauses of a mixed draft',async()=>{
    const {reviewManuscript}=require('../src/global_review');
    const pages=[{pageNumber:1,textBlocks:[{text:'Accuracy over five classes.'}]}];
    const run=(edits,override={})=>reviewManuscript(pages,[],async({prompt})=>{
      if(prompt.startsWith('Read')) return '[{}]';
      if(prompt.startsWith('Answer each')) return JSON.stringify(JSON.parse(answerFixture(prompt)).map(a=>({...a,...override})));
      if(prompt.startsWith('Edit the supplied')) return JSON.stringify([{id:0,edits}]);
      return JSON.stringify([{id:0,status:'keep',reason:'Missing counts',anchor:'p1#0',quote:'five classes',refs:['p1#0'],counter:null,gap:'Class count unclear.',consequence:'Rare classes may dominate.',action:'State class count and sample counts per class.'}]);
    });
    const edit={index:2,text:'Report sample counts per class.',refs:['p1#0']};
    assert.equal((await run([edit])).hits[0].comment,edit.text);
    assert.equal((await run([edit],{availability:'known'})).hits.length,0);
    assert.equal((await run([edit],{availability:'external'})).hits.length,0);
    assert.equal((await run([edit],{status:'answered',residual:'Ignored.'})).hits.length,0);
    assert.equal((await run([edit],{status:'partial',residual:'Give class frequencies.'})).hits[0].comment,'Give class frequencies.');
    await assert.rejects(run([edit],{quote:'Fabricated citation'}),/verifiable/);
    assert.equal((await run([])).hits.length,0);
    await assert.rejects(run([{...edit,refs:['p2#0']}]),/Invalid sentence edit/);
  });
  it('relocates only unique quotations and audits a main request together with its qualifier',async()=>{
    const {auditWholeComments}=require('../src/global_review');
    const requests=[{id:21,request:'Report latency. Identify its platform.'}];
    const result={id:21,status:'missing',availability:'unknown',answer:'Only a rate is specified.',gap:'Latency',impact:'Deadline validation',
      ref:'p2#0',quote:'125 ms policy cycle',residual:'Report measured latency and compute platform.'};
    const ask=async(_,data)=>{assert.deepEqual(data.requests,requests);return [result];};
    const manuscript={'p1#0':'Each 125 ms policy cycle starts with a refresh.','p2#0':'Results.'};
    assert.equal((await auditWholeComments(ask,manuscript,requests)).get(21).ref,'p1#0');
    assert.equal((await auditWholeComments(ask,{...manuscript,'p3#0':manuscript['p1#0']},requests)).get(21).verified,false);
  });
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
      assert.equal(packRes.memory.nodesCount,124);
      assert.equal(packRes.memory.criteriaCount,22);
    }finally{fs.rmSync(packDir,{recursive:true,force:true});}
  });
});
