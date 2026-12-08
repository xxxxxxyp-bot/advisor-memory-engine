'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const exec = require('node:util').promisify(require('node:child_process').execFile);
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
const STOP_WORDS = new Set([
  'with','that','this','from','have','when','must','check','should','report','paper','their','each','than',
  'method','methods','model','models','data','learning','thesis','study','results','result','system','systems',
  'table','figure','chapter','section','proposed','approach','based','using','used','show','shown','shows',
  'analysis','problem','performance','experiment','experiments','experimental','evaluation','comparison','compare',
  'different','multiple','across','under','within','between','without','given','other','where','which','these',
  'those','about','after','before','while','because','whether','through','during','however','further','also',
  'more','most','some','such','only','into','over','been','were','will','would','could','does','make','many',
  'much','well','high','large','small','time','work','task','tasks','case','cases','part','level','type','form',
  'number','value','values','order','point','points','state','space','field','feature','features','image','images',
  'object','objects','robot','robots','robotic','criteria','criterion','condition','evidence','claim','claims'
]);
const FRONT_BACK_HEADING_RE = /^\s*(?:abstract|declaration|acknowledg(?:e)?ments?|list\s+of\s+(?:figures|tables|abbreviations|algorithms|symbols)|table\s+of\s+contents|contents|dedication|references|bibliography|appendix|摘\s*要|目\s*录|插图清单|附表清单|符号说明|缩略语|致\s*谢|参考文献|声\s*明|独创性声明|攻读学位期间|附\s*录)\b/i;
const TOC_LEADER_RE = /(?:\.{4,}|…{2,})\s*\d+\s*$/m;
const FIG_CAP_RE = /(?:Figure|Fig\.|Table|图|表)\s*\d+/i;
const ZH_STOP_PAIRS = new Set(['我们','论文','方法','模型','实验','结果','分析','研究','通过','采用','提出','验证','对比','提升','表明','基于','针对','进行','可以','具有','问题','设计','系统','结构','内容','章节','所示']);

function tokenizeTrigger(text) {
  const raw = String(text || '').toLowerCase();
  const en = (raw.match(/[a-z]{4,}/g) || []).filter(w => !STOP_WORDS.has(w));
  const zh = [];
  for (const seg of (raw.match(/[\u3400-\u9fff]{2,}/g) || [])) {
    if (seg.length <= 4) {
      if (!ZH_STOP_PAIRS.has(seg)) zh.push(seg);
    }
    for (let i = 0; i <= seg.length - 2; i++) {
      const bi = seg.slice(i, i + 2);
      if (!ZH_STOP_PAIRS.has(bi)) zh.push(bi);
    }
  }
  return [...new Set([...en, ...zh])];
}

function pinX(block) {
  const right = (Number(block?.x) || 0.09) + (Number(block?.w) || 0.82);
  return Math.min(0.95, Math.max(0.12, Number(right.toFixed(3))));
}

function isFrontOrBackPage(page) {
  const text = (page.textBlocks || []).map(b => b.text || '').join('\n');
  const lines = text.split(/\r?\n/);
  const firstLines = lines.slice(0, 6).join('\n');
  if (FRONT_BACK_HEADING_RE.test(firstLines)) return true;
  const leaderLines = lines.filter(l => TOC_LEADER_RE.test(l)).length;
  if (leaderLines >= 2) return true;
  const numberedRefs = lines.filter(l => /^\s*\[\d{1,3}\]\s+\S/.test(l)).length;
  const yearParenHits = (text.match(/\(\d{4}[a-z]?\)/g) || []).length;
  return numberedRefs >= 3 || (numberedRefs >= 2 && yearParenHits >= 3);
}

function selectBodyCandidates(pages, audit) {
  const isLongDoc = pages.length >= 6;
  const mainChaps = audit?.chapter_balance?.main_chapters || [];
  const mainPageSet = new Set();
  for (const ch of mainChaps) {
    for (let p = Number(ch.start_page); p <= Number(ch.end_page); p++) mainPageSet.add(p);
  }

  let eligiblePages = pages.filter(p => {
    if (!isLongDoc) return true;
    if (p.pageNumber === 1) return false;
    if (mainPageSet.size > 0 && !mainPageSet.has(p.pageNumber)) return false;
    return !isFrontOrBackPage(p);
  });
  if (isLongDoc && !eligiblePages.length) {
    eligiblePages = pages.filter(p => p.pageNumber > 1 && !isFrontOrBackPage(p));
  }
  if (!eligiblePages.length) eligiblePages = pages;

  const pageNumSet = new Set(eligiblePages.map(p => p.pageNumber));
  const candidates = [];
  for (const page of eligiblePages) {
    for (let idx = 0; idx < (page.textBlocks || []).length; idx++) {
      const b = page.textBlocks[idx];
      const txt = String(b.text || '').trim();
      if (isLongDoc) {
        if (txt.length < 45 || b.y < 0.05 || b.y > 0.94 || TOC_LEADER_RE.test(txt)) continue;
      } else {
        if (txt.length < 16 || b.y < 0.04 || b.y > 0.95) continue;
      }
      candidates.push({ pageNumber: page.pageNumber, blockIndex: idx, block: b, lower: txt.toLowerCase() });
    }
  }
  if (isLongDoc && !candidates.length) {
    for (const page of eligiblePages) {
      for (let idx = 0; idx < (page.textBlocks || []).length; idx++) {
        const b = page.textBlocks[idx];
        const txt = String(b.text || '').trim();
        if (txt.length >= 30 && b.y >= 0.05 && b.y <= 0.94) {
          candidates.push({ pageNumber: page.pageNumber, blockIndex: idx, block: b, lower: txt.toLowerCase() });
        }
      }
    }
  }
  return { eligiblePages, pageNumSet, candidates };
}

function findAnchorOnPage(pages, pageNum, preferFigure = false) {
  const page = pages.find(p => p.pageNumber === pageNum);
  const blocks = (page?.textBlocks || []).filter(b => b.y >= 0.06 && b.y <= 0.93 && String(b.text || '').trim().length >= 16);
  if (preferFigure) {
    const fig = blocks.find(b => FIG_CAP_RE.test(b.text));
    if (fig) return fig;
  }
  const body = blocks.find(b => String(b.text || '').trim().length >= 50) || blocks[0];
  return body || { text: `Page ${pageNum}`, x: 0.92, y: 0.18, w: 0.02, h: 0.05 };
}

function auditAnnotations(audit, pages, pageNumSet, pageCounts) {
  if (!audit) return [];
  const isLongDoc = pages.length >= 6;
  const inBody = pg => !isLongDoc || pageNumSet.has(pg) || pg > 1;
  const out = [];
  const bump = pg => pageCounts.set(pg, (pageCounts.get(pg) || 0) + 1);
  const canPlace = pg => (pageCounts.get(pg) || 0) < 2;

  for (const dup of (audit.duplicate_figures || []).slice(0, 3)) {
    const pg = dup.page_a;
    if (!inBody(pg) || !canPlace(pg)) continue;
    const b = findAnchorOnPage(pages, pg, true);
    const chA = dup.chapter_a ? ` (${dup.chapter_a})` : '';
    const chB = dup.chapter_b ? ` (${dup.chapter_b})` : '';
    out.push({
      ...annotation(pg, { ...b, x: pinX(b) }, `Visual Figure Audit: Detected ${dup.match_type} figure match between p.${dup.page_a}${chA} and p.${dup.page_b}${chB} (${dup.size}). Verify whether figure reuse is intentional and clearly cross-referenced.`),
      severity: 'SHOULD_RAISE',
    });
    bump(pg);
  }

  const tinySorted = [...(audit.tiny_font_pages || [])]
    .filter(x => x.min_size_pt < 6.8 && inBody(x.page))
    .sort((a, b) => a.min_size_pt - b.min_size_pt || b.tiny_span_count - a.tiny_span_count);
  for (const tf of tinySorted.slice(0, 3)) {
    if (!canPlace(tf.page)) continue;
    const b = findAnchorOnPage(pages, tf.page, true);
    const chap = tf.chapter ? ` in ${tf.chapter}` : '';
    const samples = (tf.sample_labels || []).slice(0, 3).join(', ');
    out.push({
      ...annotation(tf.page, { ...b, x: pinX(b) }, `Figure Legibility Audit: Detected ${tf.tiny_span_count} tiny vector text spans down to ${tf.min_size_pt}pt${chap}${samples ? ` (e.g. "${samples}")` : ''}. Increase label font size for print/screen readability.`),
      severity: 'TIER2_RADAR',
    });
    bump(tf.page);
  }

  for (const df of (audit.dense_figure_candidates || []).filter(x => inBody(x.page)).slice(0, 2)) {
    if (!canPlace(df.page)) continue;
    const b = findAnchorOnPage(pages, df.page, true);
    out.push({
      ...annotation(df.page, { ...b, x: pinX(b) }, `Figure Density Audit: Dense figure layout on p.${df.page} (${(df.reasons || []).join(', ')}). Check whether multi-panel subfigures need clearer spacing or splitting.`),
      severity: 'TIER2_RADAR',
    });
    bump(df.page);
  }

  for (const tc of (audit.chapter_balance?.thin_chapters || []).slice(0, 2)) {
    if (FRONT_BACK_HEADING_RE.test(String(tc.title || '').replace(/^[\d.\s]+/, ''))) continue;
    const pg = tc.start_page;
    if (!canPlace(pg)) continue;
    const b = findAnchorOnPage(pages, pg, false);
    const med = audit.chapter_balance?.median_pages || '?';
    out.push({
      ...annotation(pg, { ...b, x: pinX(b) }, `Structure Balance Audit: Chapter "${tc.title}" spans ${tc.page_count} page(s) vs thesis median ${med} pages. Verify experimental depth and technical substance match other chapters.`),
      severity: 'SHOULD_RAISE',
    });
    bump(pg);
  }
  return out;
}

async function llmAnnotations(paper, candidates, cards, callLlm) {
  if (typeof callLlm !== 'function' || !paper.pdfPath || !candidates.length || !cards.length) return [];
  const step = Math.max(1, Math.floor(candidates.length / 36));
  const sample = [];
  for (let i = 0; i < candidates.length && sample.length < 36; i += step) sample.push(candidates[i]);
  const criteriaSummary = cards.filter(c => c.criterion.severity !== 'IGNORE').map(({ criterion: c }) => ({
    id: c.id, severity: c.severity, content: c.content, triggerCondition: c.triggerCondition || '',
  }));
  const passages = sample.map(c => `[p${c.pageNumber}#${c.blockIndex}] ${c.block.text.slice(0, 360)}`).join('\n\n');
  const prompt = [
    'Review these sampled academic manuscript body passages against the active Advisor Memory criteria.',
    'Return ONLY a JSON array of grounded findings (max 10 items, or [] if none apply).',
    'Schema per item: {"page":number,"blockIndex":number,"criterionId":"...","severity":"MUST_BLOCK|SHOULD_RAISE|TIER2_RADAR","comment":"specific actionable critique anchored to this passage"}',
    '',
    'Criteria:\n' + JSON.stringify(criteriaSummary),
    '',
    'Passages:\n' + passages,
  ].join('\n');
  try {
    const raw = await callLlm({ prompt, images: [] });
    const match = String(raw || '').match(/\[[\s\S]*\]/);
    if (!match) return [];
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed)) return [];
    const out = [];
    for (const item of parsed.slice(0, 10)) {
      const cand = sample.find(c => c.pageNumber === Number(item?.page) && c.blockIndex === Number(item?.blockIndex));
      const comment = String(item?.comment || '').trim();
      if (!cand || !comment) continue;
      out.push({
        ...annotation(cand.pageNumber, { ...cand.block, x: pinX(cand.block) }, comment),
        criterionId: typeof item.criterionId === 'string' ? item.criterionId : undefined,
        severity: ['MUST_BLOCK', 'SHOULD_RAISE', 'TIER2_RADAR'].includes(item.severity) ? item.severity : 'SHOULD_RAISE',
      });
    }
    return out;
  } catch {
    return [];
  }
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
    fn(p); p.updatedAt=Date.now(); this.write(all); return p;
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
      p.updatedAt=Date.now(); this.write(all);
    } else if(parseError) {
      p.parseError=parseError; p.updatedAt=Date.now(); this.write(all);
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

  async runAutoReview(id,{store,callLlm,force=false}={}) {
    const paper=await this.ensureParsed(id);
    if(paper.parseError && paper.pages.length===1 && paper.pages[0]?.title==='PDF preview unavailable') {
      throw Error(paper.parseError);
    }
    if(paper.status!=='todo' && !force) throw Error('Already reviewed');
    let audit=null;
    if(paper.pdfPath) try { audit = await pdfIngest.auditPdf(path.join(this.dir,paper.pdfPath)); } catch {}
    const {cards}=retrieval.reviewCards(store);
    const {pageNumSet,candidates}=selectBodyCandidates(paper.pages,audit);
    const isLongDoc=paper.pages.length>=6;
    const pageCounts=new Map();
    const generated=[...auditAnnotations(audit,paper.pages,pageNumSet,pageCounts)];

    const llmHits=await llmAnnotations(paper,candidates,cards,callLlm);
    if(llmHits.length) {
      for(const hit of llmHits) {
        if((pageCounts.get(hit.page)||0)>=2) continue;
        generated.push(hit);
        pageCounts.set(hit.page,(pageCounts.get(hit.page)||0)+1);
      }
    } else if(candidates.length) {
      const df=new Map();
      for(const c of candidates) {
        const seen=new Set(tokenizeTrigger(c.block.text));
        for(const t of seen) df.set(t,(df.get(t)||0)+1);
      }
      const N=candidates.length;
      const scored=[];
      for(const {criterion:c} of cards) {
        if(c.severity==='IGNORE') continue;
        const trigTokens=tokenizeTrigger([c.triggerCondition,c.content,...(Array.isArray(c.keywords)?c.keywords:[])].join(' '));
        const simpleTrigger=trigTokens.length<=2;
        const maxDfRatio=N<=2?1.0:0.35;
        const specificTokens=simpleTrigger?trigTokens:trigTokens.filter(t=>(df.get(t)||0)/N<=maxDfRatio);
        if(!specificTokens.length) continue;
        let best=null;
        const minScore=N<=5?2.5:5.5;
        for(const cand of candidates) {
          const hits=specificTokens.filter(t=>cand.lower.includes(t));
          if(!hits.length) continue;
          if(isLongDoc && !simpleTrigger && N>=3) {
            const score=hits.reduce((sum,t)=>sum+Math.log((N+1)/((df.get(t)||0)+1)),0);
            if(hits.length<3 && !(hits.length>=2 && score>=minScore)) continue;
            if(!best || score>best.score) best={cand,score,hits};
          } else {
            if(hits.length<2 && !simpleTrigger) continue;
            if(!best || hits.length>best.score) best={cand,score:hits.length,hits};
          }
        }
        if(best) scored.push({c,best});
      }
      scored.sort((a,b)=>b.best.score-a.best.score);
      const critPages=new Set();
      let placed=0;
      const cap=isLongDoc?8:cards.length;
      for(const {c,best} of scored) {
        if(placed>=cap) break;
        const pg=best.cand.pageNumber;
        if(isLongDoc && (critPages.has(pg) || (pageCounts.get(pg)||0)>=2)) continue;
        generated.push({
          ...annotation(pg,{...best.cand.block,x:isLongDoc?pinX(best.cand.block):best.cand.block.x},c.content),
          criterionId:c.id,severity:c.severity
        });
        critPages.add(pg);
        pageCounts.set(pg,(pageCounts.get(pg)||0)+1);
        placed++;
      }
    }

    return this.update(id,p=>{
      if(p.status!=='todo' && !force) throw Error('Already reviewed');
      const keptManual=force?p.annotations.filter(a=>a.source==='manual'):[];
      p.annotations=[...keptManual,...generated];
      if(!p.annotations.length && p.textWarning && p.pages[0]) {
        p.annotations.push({
          ...annotation(1,{x:0.88,y:0.12,text:''},p.textWarning),
          severity:'TIER2_RADAR'
        });
      }
      if(!p.annotations.length && !cards.length && !p.pdfPath && p.pages[1]?.textBlocks?.[0]) {
        p.annotations.push(annotation(2,p.pages[1].textBlocks[0],'Include the number of independent trials for each material comparison.'));
      }
      p.annotations.sort(flow); p.status='waiting_for_check';
    });
  }
  saveAnnotations(id,items) {
    return this.update(id,p=>{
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
          return {...old,text:reset?old.originalAiText:a.text,status:reset?'pending':a.status,updatedAt:Date.now()};
        }
        if(a.source!=='manual'||!['pending','saved'].includes(a.status)) throw Error('Invalid manual note');
        return {...a,originalAiText:null,createdAt:old?.createdAt||Date.now(),updatedAt:Date.now()};
      });
      if(p.annotations.some(a=>a.source==='ai'&&!ids.has(a.id))) throw Error('Missing AI annotation');
      p.annotations=next.sort(flow);
    });
  }
  finalizeReview(id,{engine}) {
    if(this.get(id).status==='finalized') return this.get(id);
    return this.update(id,p=>{
      if(p.status!=='waiting_for_check'||p.annotations.some(a=>a.status==='pending')) throw Error('Review incomplete');
      for(const a of p.annotations.filter(a=>['accepted','saved'].includes(a.status))) {
        const source='workspace/'+id+'/'+a.id;
        if(engine.listProposals().some(v=>v.source===source)) continue;
        engine.proposeEvolution({source,action:a.criterionId?'revise':'adopt',targetCriterionId:a.criterionId,draftCriterion:{content:a.text,severity:a.severity||'SHOULD_RAISE'},evidenceEpisode:a.excerpt?[{manuscriptExcerpt:a.excerpt,reviewComment:a.text,verdict:'BLOCK',paperMeta:{title:p.title,page:a.page}}]:[]});
      }
      p.status='finalized';
    });
  }
  findPaperForExport({paperId,title}={}) {
    if(paperId) return this.get(paperId);
    const all=this.ensureSeeded();
    const q=String(title||'').normalize('NFKC').toLowerCase().trim();
    const candidates=(q?all.filter(p=>p.title.normalize('NFKC').toLowerCase().includes(q)):all)
      .filter(p=>p.status==='finalized'||p.status==='waiting_for_check')
      .sort((a,b)=>(b.pdfPath?1:0)-(a.pdfPath?1:0)||(a.status==='finalized'?0:1)-(b.status==='finalized'?0:1)||(b.updatedAt||0)-(a.updatedAt||0));
    if(!candidates.length) throw Error('No reviewed paper found to export');
    return candidates[0];
  }
  async exportAnnotatedPdf(id,{outputPath,saveToDisk=false}={}) {
    const p=this.get(id);
    const kept=p.annotations
      .filter(a=>a.status==='accepted'||a.status==='saved')
      .sort(flow)
      .map(a=>({page:a.page,x:a.x,y:a.y,excerpt:a.excerpt||'',text:a.text}));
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
      const base=cleanOneLine(p.title||'Manuscript').replace(/[\\/:*?"<>|]+/g,' ').replace(/\s+/g,' ').trim().slice(0,80)||'Manuscript';
      const filename=`${base}_Edition${p.edition}_Reviewed.pdf`;
      if(saveToDisk || outputPath) {
        const downloadsDir=path.join(os.homedir(),'Downloads');
        const targetDir=fs.existsSync(downloadsDir)?downloadsDir:expDir;
        const dest=outputPath?path.resolve(outputPath):path.join(targetDir,filename);
        fs.mkdirSync(path.dirname(dest),{recursive:true});
        try { fs.renameSync(outFile,dest); } catch { fs.copyFileSync(outFile,dest); }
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
