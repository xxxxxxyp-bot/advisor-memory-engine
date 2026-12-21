'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {reviewManuscript} = require('./global_review');
const {session,reviewPlan} = require('./mentor_session');
const {applyBudget,validateLimit,defaultLimit}=require('./candidate_budget');
const {pendingHits} = require('./mentor_review');
const {MentorMemory,identity,decision,replace} = require('./mentor_memory');
const {Store}=require('./store');
const {targetKey}=require('./review');
const {isFormattingOnly}=require('./review_scope');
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
  constructor(dir,options={}) {
    const principal=identity(dir,options);
    this.archive=path.resolve(dir);
    if (!principal && fs.existsSync(path.join(dir,'workspace','mentor-events.jsonl')))
      throw Error('Use the parent archive with the bound mentor and project');
    this.root=principal?.root??dir;
    this.dir=path.join(this.root,'workspace');
    this.file=path.join(this.dir,'papers.json');
    this.seed=options.seed && !fs.existsSync(path.join(this.root,'.no-workspace-seed'));
    if (principal) {
      this.memory=new MentorMemory(this.dir,principal.scope,options.rustMemory??true);
      if (options.publicPack) {
        const pack=require('../../packs/registry.json').packs.find(p=>p.id===options.publicPack);
        if (!pack) throw Error('Unknown public pack');
        this.publicStore=Store.open(path.join(__dirname,'../..',pack.path));
      }
    }
  }
  locked(fn) {return this.memory?this.memory.exclusive(fn):fn();}
  externalInput(file) {
    if(!file || !this.memory)return file;
    const archive=fs.realpathSync(this.archive);
    const input=fs.realpathSync(file);
    if(input===archive || input.startsWith(archive+path.sep) || archive.startsWith(input+path.sep) || input===path.parse(input).root)
      throw Error('Choose an input outside the managed archive');
    return file;
  }
  write(all) {
    if (this.memory) return replace(this.file,JSON.stringify(all));
    const tmp=this.file+'.'+randomUUID();
    fs.writeFileSync(tmp,JSON.stringify(all),{mode:0o600}); fs.renameSync(tmp,this.file);
  }
  ensureSeeded() {
    if(this.memory && !this.memory.locked) return this.locked(()=>this.ensureSeeded());
    if (!fs.existsSync(this.file)) {
      fs.mkdirSync(this.dir,{recursive:true,mode:0o700});
      const papers=this.seed?titles.map(demo):[];
      if(this.memory) for(const p of papers) Object.assign(p,{lineageId:p.id,stage:'draft'});
      this.write(papers);
    }
    const all=JSON.parse(fs.readFileSync(this.file,'utf8'));
    if(this.memory) this.flush(all);
    return all;
  }
  // The paper and its pending events share one atomic snapshot. Reopening
  // retries a failed log commit with the original event IDs, once only.
  flush(all) {
    const pending=all.flatMap(p=>p.pendingEvents||[]);
    if(!pending.length)return;
    this.memory.commit(pending);
    for(const p of all)delete p.pendingEvents;
    this.write(all);
  }
  history(id) {
    if(!this.memory)throw Error('A mentor and project are required');
    return this.locked(()=>{
      this.ensureSeeded();
      return this.memory.events().filter(e=>!id || e.paperId===id);
    });
  }
  ancestors(paper) {
    const all=new Map(this.ensureSeeded().map(p=>[p.id,p]));
    const parents=[],seen=new Set([paper.id]);
    for(let id=paper.previousPaperId;id;) {
      const p=all.get(id);
      if(!p || seen.has(id) || p.lineageId!==paper.lineageId || p.status!=='finalized') throw Error('Invalid revision lineage');
      parents.push(p); seen.add(id); id=p.previousPaperId;
    }
    return parents;
  }
  withPaper(id,fn) {
    if(!this.memory)throw Error('A mentor and project are required');
    return this.locked(()=>fn(this.get(id)));
  }
  recordCorrection(id,input) {
    return this.withPaper(id,p=>{
      assertRevision(p,input.baseUpdatedAt);
      return this.memory.record(p,input);
    });
  }
  // Local, independent of model grants. Updating the index never replaces a
  // previous review, resets a decision or changes the original annotations.
  indexIssues(id,{baseUpdatedAt}={}) {
    if(!this.memory)throw Error('A mentor and project are required');
    const p=this.get(id);
    assertRevision(p,baseUpdatedAt);
    if(p.status!=='waiting_for_check')throw Error('Expected a review awaiting mentor decisions');
    const rust=this.memory.rust;
    const prepared=require('./mentor_issues').buildIssueIndex(p.pages,pendingHits(p,{rust}),{rust,previous:p.issueIndex});
    return this.locked(()=>{
      const current=this.get(id);
      assertRevision(current,p.updatedAt);
      if(JSON.stringify(current.issueIndex)!==JSON.stringify(prepared.index))
        this.update(id,row=>{row.issueIndex=prepared.index;});
      return prepared;
    });
  }
  proposeIssue(id,input) {
    return this.withPaper(id,p=>{
      assertRevision(p,input.baseUpdatedAt);
      return require('./mentor_issue_memory').propose(this,p,input);
    });
  }
  decideIssue(id,targetId,action) {
    return this.withPaper(id,p=>require('./mentor_issue_memory').decide(this,p,targetId,action));
  }
  listCases() {
    if(!this.memory)throw Error('A mentor and project are required');
    return this.locked(()=>{
      this.ensureSeeded();
      return this.memory.cases(this.publicStore);
    });
  }
  decideCase(targetId,relation) {
    return this.memory.decideCase(targetId,relation,this.publicStore);
  }
  proposeRelease(id,correctionId,relation) {
    return this.withPaper(id,p=>this.memory.proposeRelease(p,correctionId,relation,this.publicStore));
  }
  proposePreference(id,sourceId,input) {
    return this.withPaper(id,p=>this.memory.propose(p,sourceId,input));
  }
  approvePreference(id,input) {return this.memory.decide(id,'approve',input);}
  rejectPreference(id,input) {return this.memory.decide(id,'reject',input);}
  revokePreference(id,input) {return this.memory.decide(id,'revoke',input);}
  reviewMemory(id,options) {
    if(!this.memory)return options?.forModel?[]:{followups:[],preferences:[]};
    return this.withPaper(id,p=>this.memory.select(p,this.ancestors(p),options));
  }
  resolveFollowup(id,targetId,input) {
    return this.withPaper(id,p=>this.memory.resolve(p,this.ancestors(p),targetId,input));
  }
  listSummaries() {
    return this.ensureSeeded().map(({pages,issueIndex,candidateReserve,...rest})=>({...rest,annotationsCount:Array.isArray(rest.annotations)?rest.annotations.length:0}));
  }
  get(id) {const p=this.ensureSeeded().find(p=>p.id===id); if(!p) throw Error('Paper not found'); return p;}
  update(id,fn) {
    if(this.memory && !this.memory.locked)return this.locked(()=>this.update(id,fn));
    const all=this.ensureSeeded(), p=all.find(p=>p.id===id);
    if(!p || p.status==='finalized') throw Error('Paper missing or finalized');
    fn(p); p.updatedAt=Math.max(Date.now(), (p.updatedAt || 0) + 1); this.write(all);
    if(this.memory)this.flush(all);
    return p;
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
    return this.locked(()=>{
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
    });
  }
  async importPdf({filename='Manuscript.pdf',base64,buffer,sourceFile,title,firstAuthor,previousPaperId,stage}) {
    const parent=this.checkParent(previousPaperId,stage);
    const id=randomUUID(), pdfPath='pdfs/'+id+'.pdf', file=path.join(this.dir,pdfPath);
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    if (sourceFile) {
      this.externalInput(sourceFile);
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
    return this.addPaper({id,title,firstAuthor,pdfPath,pages,metadata,parseError},parent,stage);
  }
  checkParent(previousPaperId,stage) {
    if(stage!==undefined && (typeof stage!=='string' || !stage.trim() || stage==='*')) throw Error('Invalid manuscript stage');
    if(previousPaperId===undefined)return;
    if(!this.memory)throw Error('A mentor and project are required for revisions');
    const parent=this.get(previousPaperId);
    if(parent.status!=='finalized')throw Error('Finalize the previous review first');
    return parent;
  }
  importText({title,firstAuthor='Unknown author',pages,previousPaperId,stage}) {
    if(!this.memory || typeof title!=='string' || !title.trim() || !Array.isArray(pages) || !pages.length)
      throw Error('Expected scoped manuscript text');
    const parent=this.checkParent(previousPaperId,stage);
    const formatted=pages.map((paragraphs,i)=>{
      if(!Array.isArray(paragraphs) || !paragraphs.every(t=>typeof t==='string'))throw Error('Expected paragraphs by page');
      return {pageNumber:i+1,width:612,height:792,sections:[],title,textBlocks:paragraphs.map((text,j)=>
        ({text,x:.09,y:(j+1)/(paragraphs.length+1),w:.82,h:.8/(paragraphs.length+1)}))};
    });
    return this.addPaper({id:randomUUID(),title,firstAuthor,pdfPath:null,pages:formatted},parent,stage);
  }
  addPaper({id,title,firstAuthor,pdfPath,pages,metadata,parseError},parent,stage) {
    return this.locked(()=>{
      const all=this.ensureSeeded(), norm=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
      const edition=this.memory?(parent?.edition??0)+1:1+Math.max(0,...all.filter(p=>norm(p.title)===norm(title)).map(p=>p.edition));
      const paper={id,title,firstAuthor,edition,status:'todo',pdfPath,pageCount:pages.length,pages,annotations:[],createdAt:Date.now(),updatedAt:Date.now()};
      if(this.memory)Object.assign(paper,{lineageId:parent?.lineageId??id,previousPaperId:parent?.id,stage:stage??(parent?'revision':'draft')});
      if(parseError) paper.parseError=parseError;
      const warn=textQualityWarning(metadata);
      if(warn) paper.textWarning=warn;
      all.push(paper); this.write(all); return paper;
    });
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

  reviewPlan(id) {
    return this.withPaper(id,p=>reviewPlan(this,p));
  }

  // Compute one non-binding first-read queue. Build missing issue entries
  // in memory without changing the paper, history or export preconditions.
  focusPlan(id,{route='A',baseUpdatedAt}={}) {
    return this.withPaper(id,p=>{
      assertRevision(p,baseUpdatedAt);
      const rust=this.memory.rust;
      const hits=pendingHits(p,{rust});
      const paper=route==='A'?p:{...p,issueIndex:require('./mentor_issues')
        .buildIssueIndex(p.pages,hits,{rust,previous:p.issueIndex}).index};
      return require('./mentor_focus').focusCandidates(paper,reviewPlan(this,paper,hits),{rust,route});
    });
  }

  // Recheck without invalidating any prior decisions or rerunning discovery.
  async recheckReview(id,{callLlm,baseUpdatedAt,tables,sourceIndex,issueIndex=false,visualReview=callLlm?.visualReview!==false}={}) {
    if(!this.memory)throw Error('A mentor and project are required');
    const paper=this.get(id);
    assertRevision(paper,baseUpdatedAt);
    if(paper.status!=='waiting_for_check')throw Error('Expected a review awaiting mentor decisions');
    callLlm=callLlm?.forReview?.()??callLlm;
    const hits=pendingHits(paper,{rust:this.memory.rust});
    let prepared;
    if(issueIndex){
      const {buildIssueIndex,localSource}=require('./mentor_issues');
      prepared=buildIssueIndex(paper.pages,hits,{rust:this.memory.rust,previous:paper.issueIndex});
      sourceIndex??=localSource(prepared.index);
    }
    const getImage=paper.pdfPath&&visualReview&&callLlm?async page=>{
      const {buffer,contentType}=await this.renderPdfPage(id,page,180);
      return {page,mimeType:contentType,data:buffer.toString('base64')};
    }:undefined;
    const commit=await session(this,paper,callLlm)(hits,{tables,getImage,sourceIndex});
    return this.update(id,p=>{
      if(p.updatedAt!==paper.updatedAt)throw Error('Paper changed during review. Reload and retry.');
      if(prepared)p.issueIndex=prepared.index;
      commit(p,p.reviewCoverage??={},hits.map(h=>h.annotationId),'recheck');
    });
  }

  formatPolicy(id) {return require('./format_policy').policyFor(this,id);}
  proposeFormatPolicy(id,{layer,overrides}) {
    return require('./format_policy').policyFor(this,id,{type:'proposal',layer,overrides});
  }
  decideFormatPolicy(id,targetId,action) {
    if(!['approve','reject','revoke'].includes(action))throw Error('Invalid format decision');
    return require('./format_policy').policyFor(this,id,{type:action,targetId});
  }
  async lintPaper(id,options) {
    return require('./paper_audit').auditPaper(this,this.get(id),options);
  }

  // A reserve entry can be brought back only as a fresh pending decision.
  restoreCandidate(id,annotationId,{baseUpdatedAt}={}) {
    return this.update(id,p=>{
      assertRevision(p,baseUpdatedAt);
      const reserve=p.candidateReserve;
      const entry=reserve?.find(a=>a.id===annotationId);
      const budget=p.reviewCoverage?.candidateBudget;
      if(p.status!=='waiting_for_check'||!budget||entry?.source!=='ai'||entry.status!=='deferred'||
         p.annotations.some(a=>a.id===annotationId))throw Error('Unknown deferred candidate');
      p.candidateReserve=reserve.filter(a=>a.id!==annotationId);
      p.annotations.push({...entry,status:'pending'});
      p.annotations.sort(flow);
      budget.restored.push(annotationId);
    });
  }

  async runAutoReview(id,{store,callLlm,force=false,baseUpdatedAt,visualReview=callLlm?.visualReview!==false,formatReview=true,candidateLimit=defaultLimit,job,reviewFocus=0}={}) {
    const {validateFocus,withFocus}=require('./review_focus');
    validateFocus(reviewFocus);
    job?.phase("prepare");
    validateLimit(candidateLimit);
    callLlm=callLlm?.forReview?.() ?? callLlm;
    if(job)callLlm=job.track(callLlm);
    callLlm=withFocus(callLlm,reviewFocus);
    const paper=await this.ensureParsed(id);
    job?.phase("layout");
    if(paper.archivedAt)throw Error("Paper archived");
    assertRevision(paper,baseUpdatedAt);
    if(paper.status==='finalized')throw Error('Paper already finalized');
    if(paper.parseError && paper.pages.length===1 && paper.pages[0]?.title==='PDF preview unavailable') {
      throw Error(paper.parseError);
    }
    if(paper.status!=='todo' && !force) throw Error('Already reviewed');
    if(job&&callLlm?.checkPeer){
      await callLlm.checkPeer(job.signal,Boolean(visualReview&&paper.pdfPath));
      job.signal.throwIfAborted();
    }
    const mentor=this.memory?session(this,paper,callLlm):null;
    const localPriorities=p=>this.memory?this.memory.select(p,this.ancestors(p)).preferences.filter(r=>r.prioritize===true):[];
    const priorityIds=new Set(localPriorities(paper).map(r=>r.id));
    // Independent local task. No measurements enter prompts, proposals,
    // annotations or the mentor event journal. Failure is visible, non-fatal.
    const formatTask=formatReview&&paper.pdfPath ?
      this.lintPaper(id).catch(()=>({status:'unavailable',reason:'local-check-failed'})):null;
    let audit=null;
    if(paper.pdfPath) try { audit = await pdfIngest.auditPdf(path.join(this.dir,paper.pdfPath),{semanticOnly:true}); } catch {}
    // Never read a legacy archive or another project's graph as public data.
    const rules=this.memory?this.publicStore:store;
    const {cards,stances}=rules?retrieval.reviewCards(rules):{cards:[],stances:[]};
    const keys=new Map(cards.map(({criterion:c})=>[c.id,targetKey(c)]));
    const generated=[];
    const layout=audit ? {duplicateFigures:audit.duplicate_figures,chapterBalance:audit.chapter_balance} : {};
    if (paper.pdfPath && fs.existsSync(path.join(this.dir,paper.pdfPath))) {
      const result=await python(['--page-layout',path.join(this.dir,paper.pdfPath)]);
      layout.pageText=JSON.parse(result.stdout);
    }
    const getImage=visualReview && layout.pageText ? async page=>{
      job?.signal.throwIfAborted();
      const {buffer,contentType}=await this.renderPdfPage(id,page,180);
      return {page,mimeType:contentType,data:buffer.toString('base64')};
    } : undefined;
    if(getImage) getImage.regions=async()=>{
      job?.signal.throwIfAborted();
      const dir=path.join(this.dir,'pages',paper.id);
      const {stdout}=await python(['--plot-regions',path.join(this.dir,paper.pdfPath),dir]);
      return JSON.parse(stdout).map(({file,...region})=>({...region,image:()=>({
        page:region.page,mimeType:'image/png',data:fs.readFileSync(path.join(dir,file)).toString('base64')
      })}));
    };
    job?.phase("reading");
    const continuity=require('./science_continuity');
    const digest=await continuity.fingerprint(paper,paper.pdfPath&&path.join(this.dir,paper.pdfPath));
    const {hits:baseline,coverage}=await reviewManuscript(paper.pages,cards,callLlm,layout,stances,getImage);
    const hits=continuity.verifyTables(baseline.filter(hit=>!isFormattingOnly(hit)),paper.pages,coverage);
    continuity.review(paper,coverage,hits,digest,force);
    job?.phase("checks");
    const report=await formatTask;
    job?.phase("memory");
    const commit=mentor && await mentor(hits,{keys,getImage});
    for(const {page,block,quote,comment,refs,rule,writingRuleId,severity,category,purpose,reviewTrack,valueReviewId,discoveryTrack,draftRepeat,continuity:trace,rationale,visualEvidence,visualConflict,peerWarning,memoryIds,memoryOnly} of hits) {
      generated.push({...annotation(page,{...block,x:pinX(block)},comment), excerpt:quote,
        evidenceRefs:refs,valueReviewId,discoveryTrack, criterionId:rule?.id, targetKey:keys.get(rule?.id), writingRuleId, severity,category,purpose,reviewTrack,...(draftRepeat?{draftRepeat:true}:{}),...(trace?{continuity:trace}:{}),rationale,visualEvidence,visualConflict,peerWarning,memoryIds,memoryOnly});
    }

    job?.phase("selection");
    return this.update(id,p=>{
      job?.signal.throwIfAborted();
      if(p.updatedAt!==paper.updatedAt) throw Error('Paper changed during review. Reload and retry.');
      if(p.status!=='todo' && !force) throw Error('Already reviewed');
      if(force && !generated.some(a=>!a.writingRuleId&&!a.memoryOnly) && (coverage.incompleteRequests || coverage.scienceWarning) &&
          p.annotations.some(a=>a.source==='ai' && !a.writingRuleId&&!a.memoryOnly))
        throw Error('The reviewer returned incomplete replies after retry. No new comments were verified. Previous annotations were preserved. Please re-run Auto Review.');
      if(force && ['partial','failed','skipped'].includes(coverage.writingReview?.status) &&
          p.annotations.some(a=>a.source==='ai' && a.writingRuleId) && !generated.some(a=>a.writingRuleId))
        throw Error('Writing review incomplete. Previous annotations were preserved. Please re-run Auto Review.');
      // A rerun must not erase the mentor's edits or transfer their
      // approval to a changed suggestion, even at the same source location.
      const retained=force?p.annotations.filter(a=>a.source==='manual'||approved(a)||
        (a.source==='ai'&&a.status==='pending'&&a.originalAiText!==a.text)):[];
      const same=(a,b)=>a.source==='ai'&&a.page===b.page&&a.x===b.x&&a.y===b.y&&
        a.excerpt===b.excerpt&&a.originalAiText===b.originalAiText;
      p.annotations=[...retained,...generated.filter(a=>!retained.some(b=>same(b,a)))];
      commit?.(p,coverage,generated.map(a=>retained.some(b=>same(b,a))?null:a.id),'auto');
      p.reviewCoverage=coverage;
      if(report)p.formatCheck={status:report.status,reason:report.reason,at:report.at,
        backend:report.backend,findings:report.findings?.length};
      else delete p.formatCheck;
      delete p.candidateReserve;
      p.annotations.sort(flow);
      const current=priorityIds.size?localPriorities(p).filter(r=>priorityIds.has(r.id)):[];
      coverage.reviewFocus=reviewFocus;
      applyBudget(p,coverage,candidateLimit,this.memory?.rust??true,current,reviewFocus);
      p.status='waiting_for_check';
    });
  }
  // A purely personal suggestion cannot be used after withdrawal without
  // a fresh, explicit assessment. A supported baseline finding stands alone.
  checkUse(paper) {
    if(!this.memory)return;
    const affected=paper.annotations.filter(a=>a.memoryOnly&&approved(a));
    if(!affected.length)return;
    const {preferences,followups}=this.reviewMemory(paper.id);
    const active=new Set([...preferences,...followups].map(r=>r.id));
    const confirmed=new Set(this.memory.events().filter(e=>e.type==='reconfirm'&&e.paperId===paper.id)
      .map(e=>e.targetId));
    if(affected.some(a=>!a.memoryIds.some(id=>active.has(id))&&!confirmed.has(a.decisionId)))
      throw Error('Withdrawn mentor suggestion. Reject, re-review or independently reconfirm it.');
  }
  reconfirmAnnotation(id,annotationId,{reason,baseUpdatedAt}={}) {
    return this.withPaper(id,p=>{
      assertRevision(p,baseUpdatedAt);
      const a=p.annotations.find(v=>v.id===annotationId);
      if(!a?.memoryOnly || !approved(a) || !reason?.trim())throw Error('Expected a reviewed memory suggestion and reason');
      const {preferences,followups}=this.reviewMemory(id);
      if([...preferences,...followups].some(r=>a.memoryIds.includes(r.id))) throw Error('Suggestion is still active');
      return this.memory.commit([{type:'reconfirm',id:'reconfirm/'+a.decisionId,paperId:id,
        annotationId,targetId:a.decisionId,reason}])[0];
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
          if(this.memory&&p.issueIndex&&(changed||reset||old.status!=='pending'&&status==='pending')){
            // Reverting an edit must not revive approval tied to an old draft.
            (p.issueEpochs??={})[old.id]=randomUUID();
          }
          const reviewedAt=['accepted','rejected'].includes(status)?
            (old.status===status&&!changed&&old.reviewedAt||Date.now()):null;
          return {...old,text:reset?old.originalAiText:a.text,status,reviewedAt,updatedAt:Date.now()};
        }
        if(p.candidateReserve?.some(r=>r.id===a.id))throw Error('Restore the candidate before reviewing it');
        if(a.source!=='manual'||!['pending','saved'].includes(a.status)) throw Error('Invalid manual note');
        if(a.writingRuleId && (!writingRule(a.writingRuleId)||typeof a.excerpt!=='string'||!a.excerpt.trim()||a.criterionId))
          throw Error('Choose a valid writing criterion and select its source passage.');
        const manual={...a,originalAiText:null,createdAt:old?.createdAt||Date.now(),updatedAt:Date.now()};
        for(const key of ['decisionId','memoryOnly','memoryIds','targetKey'])delete manual[key];
        return manual;
      });
      if(p.annotations.some(a=>a.source==='ai'&&!ids.has(a.id))) throw Error('Missing AI annotation');
      if(this.memory) {
        const prior=new Map(p.annotations.map(a=>[a.id,a]));
        const removed=p.annotations.filter(a=>!ids.has(a.id)).map(a=>({...a,status:'removed'}));
        p.pendingEvents=[...next,...removed].map(a=>decision(p,a,prior.get(a.id))).filter(Boolean);
        this.checkUse({...p,annotations:next.filter(a=>a.decisionId!==prior.get(a.id)?.decisionId)});
        if(!p.pendingEvents.length)delete p.pendingEvents;
      }
      p.annotations=next.sort(flow);
    });
  }
  finalizeReview(id,{engine,baseUpdatedAt}={}) {
    const paper=this.get(id);
    assertRevision(paper,baseUpdatedAt);
    if(paper.status==='finalized') return paper;
    return this.update(id,p=>{
      assertRevision(p,baseUpdatedAt);
      requireReviewed(p);
      // Project decisions stay in their journal. Approval to export a
      // comment does not authorize sharing the example via the global graph.
      if(this.memory) {
        this.checkUse(p);
        const cases=this.memory.caseDrafts(p,this.publicStore);
        if(cases.length)p.pendingEvents=cases;
        p.status='finalized';
        return;
      }
      const unclassified=[];
      const academic=p.annotations.filter(a=>approved(a)&&!isFormattingOnly(a)&&
        !(a.criterionId&&isFormattingOnly(engine.store.getNode(a.criterionId))));
      for(const a of academic) {
        if(!a.criterionId || !a.excerpt?.trim())continue;
        if(!a.targetKey && /^criterion:\d+$/.test(a.criterionId)) {
          unclassified.push(a.id);
          continue;
        }
        const target=engine.store.getNode(a.criterionId);
        if(target?.status!=='active' || a.targetKey && targetKey(target)!==a.targetKey)throw Error('stale target');
      }
      if(unclassified.length)p.unclassifiedExamples=unclassified;
      for(const a of academic) {
        if(unclassified.includes(a.id))continue;
        const source='workspace/'+id+'/'+a.id;
        if(engine.listProposals().some(v=>v.source===source)) continue;
        const rule=writingRule(a.writingRuleId);
        // Approval adds a private example. The shared teaching rule is
        // read-only and the paper-specific comment stays in the episode.
        const draftCriterion=rule ? {writingRuleId:rule.id,content:rule.content,triggerCondition:rule.trigger,
          passCondition:rule.pass,severity:a.source==='manual'?'SHOULD_RAISE':a.severity} : {content:a.text,severity:a.severity||'SHOULD_RAISE'};
        if(a.criterionId && !a.excerpt?.trim())continue;
        engine.proposeEvolution({source,action:a.criterionId?'append':'adopt',targetCriterionId:a.criterionId,
          targetKey:a.targetKey,draftCriterion:a.criterionId?undefined:draftCriterion,evidenceEpisode:a.excerpt?[{manuscriptExcerpt:a.excerpt,reviewComment:a.text,verdict:'BLOCK',
            excerptVerified:!!p.pages.find(page=>page.pageNumber===a.page)?.textBlocks?.some(b=>b.text?.includes(a.excerpt)),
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
    this.checkUse(p);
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
      this.checkUse(p);
      const base=cleanOneLine(p.title||'Manuscript').replace(/[\\/:*?"<>|]+/g,' ').replace(/\s+/g,' ').trim().slice(0,80)||'Manuscript';
      const filename=`${base}_Edition${p.edition}_Reviewed.pdf`;
      if(saveToDisk || outputPath) {
        const downloadsDir=path.join(os.homedir(),'Downloads');
        const targetDir=!this.memory && fs.existsSync(downloadsDir)?downloadsDir:expDir;
        const dest=outputPath?path.resolve(outputPath):path.join(targetDir,this.memory?token+'-'+filename:filename);
        fs.mkdirSync(path.dirname(dest),{recursive:true});
        protectSource(this.dir,dest);
        if(this.memory) {
          const parent=fs.realpathSync(path.dirname(dest)),root=fs.realpathSync(this.archive);
          if(path.extname(dest).toLowerCase()!=='.pdf' ||
            (parent===root || parent.startsWith(root+path.sep)) && parent!==fs.realpathSync(expDir))
            throw Error('Choose a PDF destination outside the managed archive');
          fs.copyFileSync(outFile,dest,fs.constants.COPYFILE_EXCL);
        } else try { fs.renameSync(outFile,dest); } catch(err) {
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
