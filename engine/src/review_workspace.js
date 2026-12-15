'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {reviewManuscript} = require('./global_review');
const {writingRule}=require('./writing_memory');
const retrieval = require('./retrieve');
const pdfIngest = require('./pdf_ingest');
const pythonEnv = require('./python_env');
const flow = (a,b) => a.page-b.page || a.y-b.y;
const titles = ['Learning Contact-Rich Manipulation from Touch','Calibrating Soft Tactile Arrays','Vision–Language Policies for Assembly','Tracking Slip in Compliant Grippers','Cross-Modal Alignment for Robot Hands','Estimating Friction from Contact Images','Dexterous Transfer with Sparse Feedback','Grounding Language in Contact Events','Robust Pose Tracking Under Occlusion','Evaluating Generalization in Robotic Insertion'];
const authors = ['Mira Lin','Alex Park','Sam Rivera','Nora Evans','Robin Chen','Sasha Roy','Ari Reed','Jo Ellis','Kai Singh','Lee Moore'];
const experiments = [
  ['a tactile encoder trained on insertion demonstrations','peg clearance','insertion depth'],
  ['a calibration model fitted to controlled indentation sequences','elastomer hardness','force reconstruction error'],
  ['a language-conditioned policy for matching parts to sockets','instruction paraphrase','assembly completion'],
  ['a temporal detector of incipient slip in a compliant grasp','surface coating','slip detection latency'],
  ['a shared representation of touch images and wrist-camera frames','camera viewpoint','cross-modal retrieval accuracy'],
  ['a friction estimator trained on short sliding contacts','normal load','friction estimation error'],
  ['a controller that transfers a grasp between robot hands','object mass','handover success'],
  ['an alignment model for spoken instructions and contact events','speaker identity','event localization error'],
  ['a pose estimator that fuses fingertip readings with visual landmarks','occlusion duration','angular drift'],
  ['an insertion benchmark with held-out fixture geometries','fixture tolerance','completion rate']
];
function annotation(page, block, text) {
  return {id:randomUUID(),source:'ai',page,x:block.x,y:block.y,excerpt:block.text,text,originalAiText:text,status:'pending',createdAt:Date.now(),updatedAt:Date.now()};
}
function demo(title,i) {
  const [method,factor,metric]=experiments[i];
  const pages = [
    ['Abstract','We evaluate '+method+' on a tabletop manipulation rig. The study measures '+metric+' on held-out objects while varying '+factor+'.','Experimental setup','A synchronized tactile array and wrist camera record each grasp. A baseline policy receives the same visual observations without contact feedback.'],
    ['Evaluation','Trials are grouped by object and '+factor+'. We record '+metric+' for each run and compare the full model against a vision-only baseline under matched conditions.','Limitations','Performance declines on compliant surfaces where deformation changes the contact patch. Further testing should separate sensor drift from model error.']
  ].map(([title,a,heading,b],j)=>({pageNumber:j+1,width:612,height:792,title,sections:[{heading:title,text:a},{heading,text:b}],textBlocks:[{text:a,x:.09,y:.28,w:.82,h:.12},{text:b,x:.09,y:.53,w:.82,h:.14}]}));
  return {id:randomUUID(),title,firstAuthor:authors[i],edition:1+i%3,status:i<4?'waiting_for_check':'todo',pdfPath:null,pageCount:2,pages,annotations:i<4?[annotation(1,pages[0].textBlocks[1],'Specify the synchronization tolerance for the two sensor streams.'),annotation(2,pages[1].textBlocks[0],'Report trial counts and uncertainty for each level of '+factor+'.')]:[],createdAt:Date.now(),updatedAt:Date.now()};
}
async function python(args) {
  const found = pythonEnv.findWorkingPython();
  if (!found) {
    throw Error(`Python/PyMuPDF unavailable: ${pythonEnv.buildInstallHint()}`);
  }
  return exec(found.executable, [path.join(__dirname, 'workspace_pdf.py'), ...args], {
    env: pythonEnv.extendedEnv(),
    windowsHide: true,
    timeout: 180000,
    maxBuffer: 128 * 1024 * 1024
  });
}
function pinX(block) {
  const right = (Number(block?.x) || 0.09) + (Number(block?.w) || 0.82);
  return Math.min(0.95, Math.max(0.12, Number(right.toFixed(3))));
}

function cleanOneLine(s) {
  return String(s || '').replace(/[\r\n\t\s]+/g, ' ').trim();
}
function inferMetadataFields(pages, metadata, filename, explicitTitle, explicitAuthor) {
  const blocks = (pages?.[0]?.textBlocks || []).map(b => cleanOneLine(b.text)).filter(Boolean);
  let title = cleanOneLine(explicitTitle || metadata?.title);
  let consumed = 0;
  if (!title && blocks.length) {
    title = blocks[0];
    consumed = 1;
    if (blocks[1] && blocks[1].length <= 28 && !/[,;@]|^\s*abstract\b/i.test(blocks[1]) && !/\d{2,}/.test(blocks[1])) {
      title = `${title} ${blocks[1]}`.trim();
      consumed = 2;
    }
  }
  if (!title) title = cleanOneLine(path.basename(filename || 'Manuscript.pdf', '.pdf')) || 'Manuscript';

  let author = cleanOneLine(explicitAuthor || metadata?.author);
  if (!author) {
    for (let i = consumed; i < Math.min(blocks.length, consumed + 4); i++) {
      const cand = blocks[i];
      if (!cand || /^abstract\b/i.test(cand) || cand.length > 160) continue;
      if (cand.includes(',') || cand.includes(';') || /\band\b/i.test(cand) || /\d/.test(cand) || cand.split(/\s+/).length >= 2) {
        author = cand;
        break;
      }
    }
  }
  author = (author || 'Unknown author').split(/;|\n| and /)[0].replace(/\d+$/g, '').trim() || 'Unknown author';
  return { title, firstAuthor: author };
}
function hasPdfHeaderFile(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(1024);
    const n = fs.readSync(fd, head, 0, 1024, 0);
    return head.subarray(0, n).includes('%PDF-');
  } finally {
    fs.closeSync(fd);
  }
}
function textQualityWarning(metadata) {
  const q = metadata?.textQuality;
  if (q === 'scanned_no_text') {
    return 'Scanned / image-only PDF (no selectable text layer detected). Page preview works normally, but text-based auto-review will be limited unless OCR is applied.';
  }
  if (q === 'garbled_cmap') {
    return 'Garbled font encoding (missing ToUnicode CMap). Visual preview is accurate, while extracted text may be incomplete for automated review.';
  }
  if (q === 'portfolio_or_xfa') {
    return 'PDF Portfolio or XFA dynamic form container detected. Export as a standard static PDF before reviewing.';
  }
  return null;
}
function assertRevision(p,baseUpdatedAt){
  if(baseUpdatedAt!==undefined&&p.updatedAt!==baseUpdatedAt)
    throw Error('Paper changed. Reload to review the latest decisions.');
}
function approved(a){
  return (a?.source==='ai'&&a.status==='accepted'||a?.source==='manual'&&a.status==='saved')&&
    typeof a.text==='string'&&!!a.text.trim();
}
function complete(p){
  return ['waiting_for_check','finalized'].includes(p.status)&&Array.isArray(p.annotations)&&
    p.annotations.every(a=>approved(a)||a?.source==='ai'&&a.status==='rejected');
}
function requireReviewed(p){
  if(!complete(p))throw Error('Review incomplete. Review each suggestion before exporting or finalizing.');
}
function protectSource(dir,dest){
  const originals=path.resolve(dir,'pdfs');
  if(!fs.existsSync(originals))return;
  const parent=fs.realpathSync(path.dirname(dest)),root=fs.realpathSync(originals);
  const target=fs.existsSync(dest)?fs.statSync(dest):null;
  const linked=target?.nlink>1&&fs.readdirSync(root,{withFileTypes:true}).some(entry=>{
    if(!entry.isFile())return false;
    const original=fs.statSync(path.join(root,entry.name));
    return original.dev===target.dev&&original.ino===target.ino;
  });
  if(linked||parent===root||parent.startsWith(root+path.sep)||target&&fs.realpathSync(dest).startsWith(root+path.sep))
    throw Error('Choose an export destination outside the original manuscripts folder.');
}

class ReviewWorkspace {
  static open(dir, options) { return new ReviewWorkspace(dir,options); }
  constructor(dir,{seed=false}={}) { this.dir=path.join(dir,'workspace'); this.file=path.join(this.dir,'papers.json'); this.seed=seed && !fs.existsSync(path.join(dir,'.no-workspace-seed')); }
  write(all) {
    const tmp=this.file+'.'+randomUUID();
    fs.writeFileSync(tmp,JSON.stringify(all),{mode:0o600}); fs.renameSync(tmp,this.file);
  }
  ensureSeeded() {
    if (!fs.existsSync(this.file)) {
      fs.mkdirSync(this.dir,{recursive:true,mode:0o700}); this.write(this.seed?titles.map(demo):[]);
    }
    return JSON.parse(fs.readFileSync(this.file,'utf8'));
  }
  listSummaries() {
    return this.ensureSeeded().map(({pages,...rest})=>({...rest,annotationsCount:Array.isArray(rest.annotations)?rest.annotations.length:0}));
  }
  get(id) {const p=this.ensureSeeded().find(p=>p.id===id); if(!p) throw Error('Paper not found'); return p;}
  update(id,fn) {
    const all=this.ensureSeeded(), p=all.find(p=>p.id===id);
    if(!p || p.status==='finalized') throw Error('Paper missing or finalized');
    fn(p); p.updatedAt=Math.max(Date.now(), (p.updatedAt || 0) + 1); this.write(all); return p;
  }
  async ensureParsed(id) {
    const cur=this.get(id);
    const broken=!cur.pages?.length || (cur.pages.length===1 && cur.pages[0]?.title==='PDF preview unavailable');
    if(!cur.pdfPath || !broken) return cur;
    const file=path.join(this.dir,cur.pdfPath);
    if(!fs.existsSync(file)) return cur;
    let pages=null, metadata={}, parseError=null;
    try { ({pages,metadata}=JSON.parse((await python([file])).stdout)); }
    catch(err) { parseError=String(err?.stderr||err?.message||'Failed to parse PDF').trim(); }
    const all=this.ensureSeeded();
    const p=all.find(v=>v.id===id);
    if(!p) return cur;
    if(Array.isArray(pages) && pages.length) {
      p.pages=pages; p.pageCount=pages.length; delete p.parseError;
      const warn=textQualityWarning(metadata);
      if(warn) p.textWarning=warn; else delete p.textWarning;
      const inferred=inferMetadataFields(pages,metadata,p.title,'','');
      if(p.firstAuthor==='Unknown author' && inferred.firstAuthor!=='Unknown author') p.firstAuthor=inferred.firstAuthor;
      p.updatedAt=Math.max(Date.now(), (p.updatedAt || 0) + 1); this.write(all);
    } else if(parseError) {
      p.parseError=parseError; p.updatedAt=Math.max(Date.now(), (p.updatedAt || 0) + 1); this.write(all);
    }
    return p;
  }
  async importPdf({filename='Manuscript.pdf',base64,buffer,sourceFile,title,firstAuthor}) {
    const id=randomUUID(), pdfPath='pdfs/'+id+'.pdf', file=path.join(this.dir,pdfPath);
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    if (sourceFile) {
      if (!hasPdfHeaderFile(sourceFile)) throw Error('Expected a PDF document');
      try { fs.renameSync(sourceFile, file); fs.chmodSync(file, 0o600); }
      catch { fs.copyFileSync(sourceFile, file); fs.chmodSync(file, 0o600); try { fs.unlinkSync(sourceFile); } catch {} }
    } else {
      const data=buffer || Buffer.from(base64 || '','base64');
      if (!data.subarray(0,1024).includes('%PDF-')) throw Error('Expected a PDF document');
      fs.writeFileSync(file,data,{mode:0o600});
    }
    let pages=[{pageNumber:1,width:612,height:792,title:'PDF preview unavailable',sections:[],textBlocks:[]}], metadata={}, parseError=null;
    try { ({pages,metadata}=JSON.parse((await python([file])).stdout)); }
    catch(err) { parseError=String(err?.stderr||err?.message||'Failed to parse PDF').trim(); }
    const inferred=inferMetadataFields(pages,metadata,filename,title,firstAuthor);
    title=inferred.title;
    firstAuthor=inferred.firstAuthor;
    const all=this.ensureSeeded(), norm=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
    const edition=1+Math.max(0,...all.filter(p=>norm(p.title)===norm(title)).map(p=>p.edition));
    const paper={id,title,firstAuthor,edition,status:'todo',pdfPath,pageCount:pages.length,pages,annotations:[],createdAt:Date.now(),updatedAt:Date.now()};
    if(parseError) paper.parseError=parseError;
    const warn=textQualityWarning(metadata);
    if(warn) paper.textWarning=warn;
    all.push(paper); this.write(all); return paper;
  }
  async renderPdfPage(id,num,dpi=144) {
    const p=await this.ensureParsed(id);
    if (!p.pdfPath || !Number.isInteger(num) || num<1 || num>p.pageCount || !Number.isInteger(dpi) || dpi<36 || dpi>300) {
      if (p.parseError) throw Error(p.parseError);
      throw Error('Invalid PDF page');
    }
    const dir=path.join(this.dir,'pages',p.id), file=path.join(dir,'p'+num+(dpi===144?'':'-'+dpi)+'.png');
    if(!fs.existsSync(file)) {
      fs.mkdirSync(dir,{recursive:true}); const tmp=file+randomUUID()+'.png';
      try {
        await python([path.join(this.dir,p.pdfPath),String(num),String(dpi),tmp]); fs.renameSync(tmp,file);
      } catch (err) {
        if (fs.existsSync(tmp)) try { fs.unlinkSync(tmp); } catch {}
        throw Error(p.parseError || String(err?.stderr||err?.message||'Failed to render PDF page').trim());
      }
    }
    return {buffer:fs.readFileSync(file),contentType:'image/png'};
  }

  async runAutoReview(id,{store,callLlm,force=false,baseUpdatedAt,visualReview=callLlm?.visualReview!==false}={}) {
    callLlm=callLlm?.forReview?.() ?? callLlm;
    const paper=await this.ensureParsed(id);
    assertRevision(paper,baseUpdatedAt);
    if(paper.status==='finalized')throw Error('Paper already finalized');
    if(paper.parseError && paper.pages.length===1 && paper.pages[0]?.title==='PDF preview unavailable') {
      throw Error(paper.parseError);
    }
    if(paper.status!=='todo' && !force) throw Error('Already reviewed');
    let audit=null;
    if(paper.pdfPath) try { audit = await pdfIngest.auditPdf(path.join(this.dir,paper.pdfPath)); } catch {}
    const {cards,stances}=retrieval.reviewCards(store);
    const generated=[];
    const layout=audit ? {duplicateFigures:audit.duplicate_figures,tinyText:audit.tiny_font_pages,denseFigures:audit.dense_figure_candidates,chapterBalance:audit.chapter_balance} : {};
    if (paper.pdfPath && fs.existsSync(path.join(this.dir,paper.pdfPath))) {
      const result=await python(['--page-layout',path.join(this.dir,paper.pdfPath)]);
      layout.pageText=JSON.parse(result.stdout);
    }
    const getImage=visualReview && layout.pageText ? async page=>{
      const {buffer,contentType}=await this.renderPdfPage(id,page,180);
      return {page,mimeType:contentType,data:buffer.toString('base64')};
    } : undefined;
    if(getImage) getImage.regions=async()=>{
      const dir=path.join(this.dir,'pages',paper.id);
      const {stdout}=await python(['--plot-regions',path.join(this.dir,paper.pdfPath),dir]);
      return JSON.parse(stdout).map(({file,...region})=>({...region,image:()=>({
        page:region.page,mimeType:'image/png',data:fs.readFileSync(path.join(dir,file)).toString('base64')
      })}));
    };
    const {hits,coverage}=await reviewManuscript(paper.pages,cards,callLlm,layout,stances,getImage);
    for(const {page,block,quote,comment,refs,rule,writingRuleId,severity,category,purpose,reviewTrack,rationale,visualEvidence,visualConflict,peerWarning} of hits) {
      generated.push({...annotation(page,{...block,x:pinX(block)},comment), excerpt:quote,
        evidenceRefs:refs, criterionId:rule?.id, writingRuleId, severity,category,purpose,reviewTrack,rationale,visualEvidence,visualConflict,peerWarning});
    }

    return this.update(id,p=>{
      if(p.updatedAt!==paper.updatedAt) throw Error('Paper changed during review. Reload and retry.');
      if(p.status!=='todo' && !force) throw Error('Already reviewed');
      if(force && !generated.some(a=>!a.writingRuleId) && (coverage.incompleteRequests || coverage.scienceWarning) &&
          p.annotations.some(a=>a.source==='ai' && !a.writingRuleId))
        throw Error('The reviewer returned incomplete replies after retry. No new comments were verified. Previous annotations were preserved. Please re-run Auto Review.');
      if(force && ['partial','failed','skipped'].includes(coverage.writingReview?.status) &&
          p.annotations.some(a=>a.source==='ai' && a.writingRuleId) && !generated.some(a=>a.writingRuleId))
        throw Error('Writing review incomplete. Previous annotations were preserved. Please re-run Auto Review.');
      // A rerun must not erase the mentor's edits or transfer their
      // approval to a changed suggestion, even at the same source location.
      const retained=force?p.annotations.filter(a=>a.source==='manual'||approved(a)):[];
      const same=(a,b)=>a.source==='ai'&&a.page===b.page&&a.x===b.x&&a.y===b.y&&
        a.excerpt===b.excerpt&&a.originalAiText===b.originalAiText;
      p.annotations=[...retained,...generated.filter(a=>!retained.some(b=>same(b,a)))];
      p.reviewCoverage=coverage;
      p.annotations.sort(flow); p.status='waiting_for_check';
    });
  }
  saveAnnotations(id,items,{baseUpdatedAt}={}) {
    return this.update(id,p=>{
      assertRevision(p,baseUpdatedAt);
      if(p.status!=='waiting_for_check' || !Array.isArray(items)) throw Error('Invalid review');
      const ids=new Set();
      const next=items.map(a=>{
        const old=p.annotations.find(v=>v.id===a.id);
        if(typeof a.id!=='string'||ids.has(a.id)||typeof a.text!=='string'||!Number.isInteger(a.page)||a.page<1||a.page>p.pageCount||![a.x,a.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1)) throw Error('Invalid annotation');
        ids.add(a.id);
        if(['saved','accepted'].includes(a.status) && !a.text.trim()) throw Error('Annotation text is required');
        if(old?.source==='ai') {
          if(a.source!=='ai'||!['pending','accepted','rejected','reset'].includes(a.status)) throw Error('Invalid AI decision');
          const reset=a.status==='reset';
          const changed=a.text!==old.text;
          const status=reset||changed&&old.status==='accepted'&&a.status==='accepted'?'pending':a.status;
          const reviewedAt=['accepted','rejected'].includes(status)?
            (old.status===status&&!changed&&old.reviewedAt||Date.now()):null;
          return {...old,text:reset?old.originalAiText:a.text,status,reviewedAt,updatedAt:Date.now()};
        }
        if(a.source!=='manual'||!['pending','saved'].includes(a.status)) throw Error('Invalid manual note');
        if(a.writingRuleId && (!writingRule(a.writingRuleId)||typeof a.excerpt!=='string'||!a.excerpt.trim()||a.criterionId))
          throw Error('Choose a valid writing criterion and select its source passage.');
        return {...a,originalAiText:null,createdAt:old?.createdAt||Date.now(),updatedAt:Date.now()};
      });
      if(p.annotations.some(a=>a.source==='ai'&&!ids.has(a.id))) throw Error('Missing AI annotation');
      p.annotations=next.sort(flow);
    });
  }
  finalizeReview(id,{engine,baseUpdatedAt}) {
    const paper=this.get(id);
    assertRevision(paper,baseUpdatedAt);
    if(paper.status==='finalized') return paper;
    return this.update(id,p=>{
      requireReviewed(p);
      for(const a of p.annotations.filter(approved)) {
        const source='workspace/'+id+'/'+a.id;
        if(engine.listProposals().some(v=>v.source===source)) continue;
        const rule=writingRule(a.writingRuleId);
        // Approval adds a private example. The shared teaching rule is
        // read-only and the paper-specific comment stays in the episode.
        const draftCriterion=rule ? {writingRuleId:rule.id,content:rule.content,triggerCondition:rule.trigger,
          passCondition:rule.pass,severity:a.source==='manual'?'SHOULD_RAISE':a.severity} : {content:a.text,severity:a.severity||'SHOULD_RAISE'};
        engine.proposeEvolution({source,action:a.criterionId?'revise':'adopt',targetCriterionId:a.criterionId,
          draftCriterion,evidenceEpisode:a.excerpt?[{manuscriptExcerpt:a.excerpt,reviewComment:a.text,verdict:'BLOCK',
            excerptVerified:!!rule && !!p.pages.find(page=>page.pageNumber===a.page)?.textBlocks?.some(b=>b.text?.includes(a.excerpt)),
            paperMeta:{title:p.title,page:a.page,...(rule?{writingRuleId:rule.id,edition:p.edition}:{})}}]:[]});
      }
      p.status='finalized';
    });
  }
  findPaperForExport({paperId,title}={}) {
    if(paperId) return this.get(paperId);
    const all=this.ensureSeeded();
    const q=String(title||'').normalize('NFKC').toLowerCase().trim();
    const candidates=(q?all.filter(p=>p.title.normalize('NFKC').toLowerCase().includes(q)):all)
      .filter(p=>complete(p)&&p.annotations.some(approved))
      .sort((a,b)=>(b.pdfPath?1:0)-(a.pdfPath?1:0)||(a.status==='finalized'?0:1)-(b.status==='finalized'?0:1)||(b.updatedAt||0)-(a.updatedAt||0));
    if(!candidates.length) throw Error('No reviewed paper found to export');
    return candidates[0];
  }
  async exportAnnotatedPdf(id,{outputPath,saveToDisk=false,baseUpdatedAt}={}) {
    const p=this.get(id);
    assertRevision(p,baseUpdatedAt);
    requireReviewed(p);
    const kept=p.annotations.filter(approved).sort(flow)
      .map(a=>({source:a.source,status:a.status,page:a.page,x:a.x,y:a.y,excerpt:a.excerpt||'',text:a.text}));
    if(!kept.length)throw Error('No approved comments to export.');
    const expDir=path.join(this.dir,'exports');
    fs.mkdirSync(expDir,{recursive:true,mode:0o700});
    const token=randomUUID();
    const specFile=path.join(expDir,token+'.json');
    const outFile=path.join(expDir,token+'.pdf');
    const spec={author:'Advisor',annotations:kept};
    if(!p.pdfPath){spec.title=p.title;spec.firstAuthor=p.firstAuthor;spec.pages=p.pages;}
    fs.writeFileSync(specFile,JSON.stringify(spec),{mode:0o600});
    const srcArg=p.pdfPath?path.join(this.dir,p.pdfPath):'--blank';
    try {
      await python(['--export',srcArg,specFile,outFile]);
      // Discard the temporary file if someone reset a decision during rendering.
      assertRevision(this.get(id),p.updatedAt);
      const base=cleanOneLine(p.title||'Manuscript').replace(/[\\/:*?"<>|]+/g,' ').replace(/\s+/g,' ').trim().slice(0,80)||'Manuscript';
      const filename=`${base}_Edition${p.edition}_Reviewed.pdf`;
      if(saveToDisk || outputPath) {
        const downloadsDir=path.join(os.homedir(),'Downloads');
        const targetDir=fs.existsSync(downloadsDir)?downloadsDir:expDir;
        const dest=outputPath?path.resolve(outputPath):path.join(targetDir,filename);
        fs.mkdirSync(path.dirname(dest),{recursive:true});
        protectSource(this.dir,dest);
        try { fs.renameSync(outFile,dest); } catch(err) {
          if(err.code!=='EXDEV')throw err;
          // Cross-device copies must not follow links or truncate an existing manuscript.
          fs.copyFileSync(outFile,dest,fs.constants.COPYFILE_EXCL);
        }
        return {ok:true,paperId:p.id,title:p.title,edition:p.edition,annotationCount:kept.length,filename,savedPath:dest};
      }
      return {buffer:fs.readFileSync(outFile),filename,contentType:'application/pdf',annotationCount:kept.length};
    } finally {
      for(const f of [specFile,outFile]) try{if(fs.existsSync(f))fs.unlinkSync(f);}catch{}
    }
  }
}
ReviewWorkspace.DEMO_TITLES=titles;
ReviewWorkspace.isDemoPaper=(p)=>Boolean(p && !p.pdfPath && titles.includes(p.title));
module.exports={ReviewWorkspace,DEMO_TITLES:titles};
