'use strict';
/**
 * Node 桥接模块：调用本地 pdf-ingestor Python 环境提取 Mac PDF 批注与手写裁切，
 * 借助当前 LLM / VLM 对话通道归纳个人偏好草案，并通过 MemoryEngine.proposeEvolution 入队。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const { looseParse } = require('./extract');
const { targetKey } = require('./review');
const { isFormattingOnly } = require('./review_scope');
const retrieval = require('./retrieve');
const pythonEnv = require('./python_env');

const execFileAsync = promisify(execFile);

const ALLOWED_SEVERITIES = new Set(['MUST_BLOCK', 'SHOULD_RAISE', 'TIER2_RADAR', 'IGNORE']);
const ALLOWED_ACTIONS = new Set(['adopt', 'supersede', 'revise', 'append', 'exempt']);
const STRONG_FATAL_RE = /(fatal|must[_\s-]?block|must reject|hard stop|unacceptable|invalidates|硬伤|致命|必须拒|不可接受|红线|一票否决|底线)/i;
const TYPO_ONLY_RE = /(typo|typos|spelling|grammar|punctuation|whitespace|错别字|拼写|标点)/i;
const METHODOLOGY_RE = /(baseline|ablation|hardware|sensor|sim2real|latency|ground truth|statistical|proof|leakage|eval|metric|experiment|基线|消融|真机|硬件|传感|延迟|实验|统计|指标)/i;

function normWs(text) {
  return String(text || '').replace(/\s+/gu, ' ').trim().toLowerCase();
}

function findIngestorPython(explicitPath) {
  const found = pythonEnv.findWorkingPython(explicitPath);
  if (found) return found.executable;
  throw new Error(`未找到可用的 pdf-ingestor Python 环境（需包含 pymupdf 与 pillow）。\n${pythonEnv.buildInstallHint()}`);
}

async function discoverHistoricalFiles(rootPath, opts = {}) {
  if (!rootPath || typeof rootPath !== 'string') {
    throw new Error('缺少扫描目录或文件路径 rootPath');
  }
  const resolvedRoot = path.resolve(rootPath);
  if (!fs.existsSync(resolvedRoot)) {
    throw new Error(`扫描路径不存在：${resolvedRoot}`);
  }
  const pyBin = findIngestorPython(opts.pythonBin);
  const maxFiles = Number.isInteger(opts.maxFiles) && opts.maxFiles > 0 ? opts.maxFiles : 80;
  const script = path.resolve(__dirname, 'workspace_pdf.py');
  const { stdout } = await execFileAsync(pyBin, [script, '--scan-history', resolvedRoot, String(maxFiles)], {
    env: pythonEnv.extendedEnv(),
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    timeout: opts.timeoutMs || 120000
  });
  return JSON.parse(stdout);
}

async function extractAnnotatedPdfs(inputPath, opts = {}) {
  const inputPaths = Array.isArray(opts.inputPaths) && opts.inputPaths.length ? opts.inputPaths : null;
  if ((!inputPath || typeof inputPath !== 'string') && !inputPaths) {
    throw new Error('缺少有效的 PDF 文件或目录路径 inputPath / inputPaths');
  }
  let stagedDir = null;
  let resolvedInput;
  if (inputPaths) {
    stagedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'advisor-pdf-stage-'));
    for (let i = 0; i < inputPaths.length; i++) {
      const src = path.resolve(String(inputPaths[i]));
      if (!fs.existsSync(src)) {
        fs.rmSync(stagedDir, { recursive: true, force: true });
        throw new Error(`输入路径不存在：${src}`);
      }
      const base = path.basename(src);
      const dst = path.join(stagedDir, fs.existsSync(path.join(stagedDir, base)) ? `${i}_${base}` : base);
      try { fs.symlinkSync(src, dst); } catch { fs.copyFileSync(src, dst); }
      const stem = base.slice(0, -path.extname(base).length);
      const srcDir = path.dirname(src);
      for (const suf of ['.review.txt', '.review.md', '_review.txt', '_review.md']) {
        const comp = path.join(srcDir, stem + suf);
        if (fs.existsSync(comp)) {
          const compDst = path.join(stagedDir, `${path.basename(dst, path.extname(dst))}${suf}`);
          try { fs.symlinkSync(comp, compDst); } catch { fs.copyFileSync(comp, compDst); }
        }
      }
    }
    resolvedInput = stagedDir;
  } else {
    resolvedInput = path.resolve(inputPath);
    if (!fs.existsSync(resolvedInput)) {
      throw new Error(`输入路径不存在：${resolvedInput}`);
    }
  }

  const pyBin = findIngestorPython(opts.pythonBin);
  const ownedTmp = !opts.outDir;
  const outDir = opts.outDir
    ? path.resolve(opts.outDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'advisor-pdf-ingest-'));

  const args = ['-m', 'advisor_pdf_ingest.cli', 'extract', resolvedInput, '--out', outDir];
  if (opts.detectFlattened === false) args.push('--no-detect-flattened');
  else args.push('--detect-flattened');
  if (opts.privacyMode === 'redact_excerpts') args.push('--privacy-mode', 'redact_excerpts');
  if (opts.cleanPdf) args.push('--clean-pdf', path.resolve(opts.cleanPdf));
  if (opts.reviewText) args.push('--review-text', path.resolve(opts.reviewText));
  const maxCrops = Number.isInteger(opts.maxCropsPerDoc) && opts.maxCropsPerDoc > 0 ? opts.maxCropsPerDoc : 30;
  args.push('--max-crops-per-doc', String(maxCrops));

  const env = {
    ...pythonEnv.extendedEnv(),
    PYTHONPATH: [
      path.resolve(__dirname, '../../pdf-ingestor'),
      path.resolve(__dirname, '../../../pdf-ingestor'),
      process.env.PYTHONPATH || ''
    ].filter(Boolean).join(path.delimiter)
  };

  try {
    await execFileAsync(pyBin, args, { env, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: opts.extractTimeoutMs || 180000 });
    const bundlePath = path.join(outDir, 'extracted_bundle.json');
    const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    return {
      outDir,
      bundle,
      cleanup() {
        if (ownedTmp) fs.rmSync(outDir, { recursive: true, force: true });
        if (stagedDir) fs.rmSync(stagedDir, { recursive: true, force: true });
      }
    };
  } catch (err) {
    if (ownedTmp) fs.rmSync(outDir, { recursive: true, force: true });
    if (stagedDir) fs.rmSync(stagedDir, { recursive: true, force: true });
    throw err;
  }
}

function buildVlmCropPrompt(crop) {
  return [
    'You are inspecting a cropped region from an academic manuscript PDF annotated by an advisor (macOS Preview / Apple Pencil / GoodNotes).',
    'Determine whether this crop contains genuine human review markup (handwriting, red X, question marks, circles, underlines, margin notes) vs merely normal colored figures.',
    '',
    `Crop metadata: crop_id=${crop.crop_id}, channel=${crop.channel}, color_hints=${JSON.stringify(crop.color_hints || [])}, attached_comments=${JSON.stringify(crop.attached_comments || [])}`,
    '',
    'Nearby manuscript text from the same page region:',
    crop.nearby_text || '',
    '',
    'Return ONLY valid JSON:',
    `{"crop_id":"${crop.crop_id}","is_annotation_not_figure":true,"markup_type":"handwritten_note|cross_mark|question_mark|highlight_circle|underline_arrow|figure_false_positive","transcribed_note":"...","target_manuscript_excerpt":"exact verbatim phrase from nearby text","polarity_hint":"BLOCK|PASS|EXEMPTION|QUESTION","severity_hint":"MUST_BLOCK|SHOULD_RAISE|TIER2_RADAR|NONE","confidence":0.9}`
  ].join('\n');
}

function parseVlmCropResult(rawText, crop, pageText = '') {
  const parsed = typeof rawText === 'string' ? looseParse(rawText) : rawText;
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.is_annotation_not_figure === false) return null;

  const note = String(parsed.transcribed_note || '').trim();
  if (!note) return null;

  const excerpt = String(parsed.target_manuscript_excerpt || '').replace(/\s+/gu, ' ').trim();
  const haystack = normWs(pageText || crop.nearby_text || '');
  const verified = Boolean(excerpt && excerpt.length >= 12 && haystack.includes(normWs(excerpt)));
  const pol = ['BLOCK', 'PASS', 'EXEMPTION', 'QUESTION'].includes(String(parsed.polarity_hint || '').toUpperCase())
    ? String(parsed.polarity_hint).toUpperCase()
    : 'QUESTION';
  const sev = ['MUST_BLOCK', 'SHOULD_RAISE', 'TIER2_RADAR', 'NONE'].includes(String(parsed.severity_hint || '').toUpperCase())
    ? String(parsed.severity_hint).toUpperCase()
    : 'SHOULD_RAISE';

  return {
    crop_id: crop.crop_id,
    doc_id: crop.doc_id,
    doc_label: crop.doc_label || '',
    page: crop.page || 1,
    is_annotation_not_figure: true,
    markup_type: String(parsed.markup_type || 'handwritten_note'),
    transcribed_note: note,
    target_manuscript_excerpt: excerpt,
    excerpt_verified: verified,
    polarity_hint: pol,
    severity_hint: sev
  };
}

function collectSignals(bundle, vlmFindings = []) {
  const signals = [];
  for (const ann of bundle.structured_annotations || []) {
    const comment = String(ann.comment || '').trim() ||
      (ann.annot_type === 'StrikeOut' ? `Marked StrikeOut (${ann.color || 'unknown'})` : '');
    if (!comment) continue;
    const excerpt = String(ann.exact_span || ann.context_window || '').trim();
    signals.push({
      doc_id: ann.doc_id,
      page: ann.page || 1,
      source_id: ann.annot_id,
      channel: ann.channel,
      color: ann.color,
      polarity_hint: ann.polarity_hint || 'QUESTION',
      comment,
      excerpt
    });
  }
  for (const vf of vlmFindings) {
    if (!vf || !vf.transcribed_note) continue;
    signals.push({
      doc_id: vf.doc_id,
      page: vf.page || 1,
      source_id: vf.crop_id,
      channel: 'visual_vlm',
      color: vf.markup_type || 'handwritten_note',
      polarity_hint: vf.polarity_hint || 'QUESTION',
      severity_hint: vf.severity_hint || 'SHOULD_RAISE',
      comment: vf.transcribed_note,
      excerpt: String(vf.target_manuscript_excerpt || '')
    });
  }
  for (const pr of bundle.paired_reviews || []) {
    if (!pr.review_text) continue;
    signals.push({
      doc_id: pr.doc_id,
      page: 1,
      source_id: pr.review_id,
      channel: 'paired_review',
      color: 'text',
      polarity_hint: 'BLOCK',
      comment: String(pr.review_text),
      excerpt: String(pr.lead_excerpt_context || '')
    });
  }
  return signals.filter(s => !isFormattingOnly(s.comment));
}

function buildDeltaPrompt(bundle, vlmFindings, reviewState, concepts = []) {
  const existing = {
    stances: (reviewState.stances || []).filter(s => !isFormattingOnly(s)).map(s => ({ id: s.id, content: s.content })),
    concepts: concepts.filter(c => !isFormattingOnly(c)).map(c => ({ id: c.id, content: c.content })),
    criteria: (reviewState.cards || []).filter(c => !isFormattingOnly(c.criterion)).map(({ criterion: c }) => ({
      id: c.id,
      content: c.content,
      severity: c.severity,
      triggerCondition: c.triggerCondition,
      passCondition: c.passCondition
    }))
  };
  const signals = collectSignals(bundle, vlmFindings);

  return [
    'You are building an academic advisor personal preference delta from annotated historical PDFs and paired reviews.',
    'Compare the signals below against the existing active reviewing criteria and return ONLY a JSON array of evolution proposals.',
    '',
    '<EXISTING_ACTIVE_MEMORY>',
    JSON.stringify(existing, null, 2),
    '</EXISTING_ACTIVE_MEMORY>',
    '',
    '<ADVISOR_HISTORICAL_SIGNALS>',
    JSON.stringify(signals, null, 2),
    '</ADVISOR_HISTORICAL_SIGNALS>',
    '',
    'Rules:',
    '1. Use action="supersede" and exact targetCriterionId only for an explicit change to the standard itself. Preserve the complete trigger and pass conditions.',
    '2. Use action="adopt" (targetCriterionId=null) for distinct new personal criteria.',
    '3. For examples of an existing rule use action="append", exact targetCriterionId and evidenceEpisode only. Use PASS for acceptance, PASS with exception=true for a waiver. Skip examples without a real excerpt and comment.',
    '4. Exclude pure formatting preferences from criteria and examples. For mixed feedback extract only the scientific requirement, including panel roles, legend mappings, units, statistical scope and conflicts between text and figures. Never emit MUST_BLOCK for isolated typos or casual single-paper notes.',
    '5. draftCriterion must be declarative and model-agnostic; evidenceEpisode items must preserve verbatim manuscriptExcerpt.',
    '',
    'Output format: [{"action":"supersede|adopt|append","targetCriterionId":null,"draftCriterion":{"content":"...","severity":"MUST_BLOCK|SHOULD_RAISE|TIER2_RADAR|IGNORE","triggerCondition":"...","passCondition":"...","groundedIn":[]},"evidenceEpisode":[{"manuscriptExcerpt":"...","reviewComment":"...","verdict":"BLOCK|PASS","exception":false,"paperMeta":{"doc_id":"...","page":1,"source_id":"..."}}]}]'
  ].join('\n');
}

function parseDeltaProposals(raw, bundle, reviewState, concepts = []) {
  let parsed = typeof raw === 'string' ? looseParse(raw) : raw;
  if (parsed && !Array.isArray(parsed) && Array.isArray(parsed.proposals)) parsed = parsed.proposals;
  if (!Array.isArray(parsed)) return [];

  const activeCriteria = new Map((reviewState.cards || []).map(({ criterion }) => [criterion.id, criterion]));
  const validStances = new Set((reviewState.stances || []).filter(s => !isFormattingOnly(s)).map(s => s.content));
  const validConcepts = new Set(concepts.filter(c => !isFormattingOnly(c)).map(c => c.content));

  const searchable = [];
  for (const txt of Object.values(bundle.page_texts_index || {})) {
    if (txt) searchable.push(normWs(txt));
  }
  for (const ann of bundle.structured_annotations || []) {
    if (ann.exact_span) searchable.push(normWs(ann.exact_span));
    if (ann.context_window) searchable.push(normWs(ann.context_window));
  }
  for (const crop of bundle.visual_crops || []) {
    if (crop.nearby_text) searchable.push(normWs(crop.nearby_text));
  }
  for (const pr of bundle.paired_reviews || []) {
    if (pr.lead_excerpt_context) searchable.push(normWs(pr.lead_excerpt_context));
  }

  const drafts = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;

    let action = String(item.action || 'adopt').trim().toLowerCase();
    if (!ALLOWED_ACTIONS.has(action)) continue;
    const exempt = action === 'exempt';
    let targetCriterionId = item.targetCriterionId ? String(item.targetCriterionId).trim() : null;
    if (isFormattingOnly(activeCriteria.get(targetCriterionId))) continue;
    if (targetCriterionId && !['supersede','revise'].includes(action)) action = 'append';
    if (action === 'append' && !activeCriteria.has(targetCriterionId)) continue;
    if (targetCriterionId && !activeCriteria.has(targetCriterionId)) {
      targetCriterionId = null;
      action = 'adopt';
    }

    const rawEps = Array.isArray(item.evidenceEpisode)
      ? item.evidenceEpisode
      : item.evidenceEpisode
        ? [item.evidenceEpisode]
        : [];
    const episodes = [];
    const docIds = new Set();
    const comments = [];
    for (const ep of rawEps) {
      if (!ep || typeof ep !== 'object') continue;
      const excerpt = String(ep.manuscriptExcerpt || '').trim();
      const comment = String(ep.reviewComment || '').trim();
      if (!excerpt || !comment || isFormattingOnly(comment)) continue;
      let verdict = String(ep.verdict || (exempt ? 'PASS' : '')).trim().toUpperCase();
      if (verdict === 'LGTM') verdict = 'PASS';
      if (!['BLOCK', 'PASS'].includes(verdict)) continue;
      const exception = verdict === 'PASS' && ep.exception === true;
      const paperMeta = ep.paperMeta && typeof ep.paperMeta === 'object' ? ep.paperMeta : {};
      if (paperMeta.doc_id) docIds.add(String(paperMeta.doc_id));
      comments.push(comment);
      const nx = normWs(excerpt);
      const excerptVerified = Boolean(nx.length >= 12 && searchable.some(t => t.includes(nx)));
      episodes.push({ manuscriptExcerpt: excerpt, reviewComment: comment, verdict, exception, excerptVerified, paperMeta });
    }
    if (!episodes.length) continue;
    if (action === 'append') {
      drafts.push({ action, targetCriterionId, targetKey:targetKey(activeCriteria.get(targetCriterionId)), evidenceEpisode:episodes });
      continue;
    }
    const content = String(item.draftCriterion?.content || '').trim();
    if (!content || isFormattingOnly(item.draftCriterion)) continue;
    let severity = String(item.draftCriterion.severity || 'SHOULD_RAISE').trim().toUpperCase();
    if (!ALLOWED_SEVERITIES.has(severity)) severity = 'SHOULD_RAISE';

    const grounds = [];
    for (const g of item.draftCriterion.groundedIn || []) {
      if (!g || typeof g !== 'object') continue;
      if (g.nodeType === 'stance' && validStances.has(g.content)) grounds.push({ nodeType: 'stance', content: g.content });
      else if (g.nodeType === 'concept' && validConcepts.has(g.content)) grounds.push({ nodeType: 'concept', content: g.content });
    }

    const combined = `${comments.join(' ')} ${content}`;
    const typoOnly = TYPO_ONLY_RE.test(combined) && !METHODOLOGY_RE.test(combined);
    const hasFatal = STRONG_FATAL_RE.test(combined);
    if (typoOnly && ['MUST_BLOCK', 'SHOULD_RAISE'].includes(severity)) {
      severity = 'TIER2_RADAR';
    } else if (severity === 'MUST_BLOCK' && docIds.size < 2 && action === 'adopt' && !hasFatal) {
      severity = 'SHOULD_RAISE';
    }

    drafts.push({
      action,
      targetCriterionId: targetCriterionId || undefined,
      ...(targetCriterionId ? {targetKey:targetKey(activeCriteria.get(targetCriterionId))} : {}),
      draftCriterion: {
        content,
        severity,
        triggerCondition: String(item.draftCriterion.triggerCondition || '').trim() || 'Specified by advisor review history',
        passCondition: String(item.draftCriterion.passCondition || '').trim() || 'Addressed with concrete evidence',
        groundedIn: grounds
      },
      evidenceEpisode: episodes
    });
  }
  return drafts;
}

async function ingestAnnotatedPdfs({ inputPath, inputPaths, store, engine, callLlm, opts = {} }) {
  if (typeof callLlm !== 'function') throw new Error('ingestAnnotatedPdfs 缺少 callLlm');
  const extracted = await extractAnnotatedPdfs(inputPath, { ...opts, inputPaths: inputPaths || opts.inputPaths });
  try {
    const { bundle } = extracted;
    const pageIndex = bundle.page_texts_index || {};
    const validCrops = (bundle.visual_crops || []).filter(c => c.image_path && fs.existsSync(c.image_path));
    const vlmFindings = new Array(validCrops.length).fill(null);
    const concurrency = Math.max(1, Number(opts.vlmConcurrency) || 3);
    let cursor = 0;

    async function vlmWorker() {
      while (cursor < validCrops.length) {
        const i = cursor++;
        const crop = validCrops[i];
        const b64 = fs.readFileSync(crop.image_path).toString('base64');
        const prompt = buildVlmCropPrompt(crop);
        try {
          const raw = await callLlm({ prompt, images: [{ mimeType: 'image/png', data: b64 }] });
          const pageKey = `${crop.doc_id}:p${crop.page}`;
          vlmFindings[i] = parseVlmCropResult(raw, crop, pageIndex[pageKey] || crop.nearby_text || '');
        } catch (_) {
          // 视觉通道单块失败不阻断其余结构化批注与文本意见的抽取
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, validCrops.length) }, () => vlmWorker()));
    const cleanVlmFindings = vlmFindings.filter(Boolean);

    const signals = collectSignals(bundle, cleanVlmFindings);
    if (!signals.length) {
      return { stats: bundle.stats, vlmFindings: cleanVlmFindings, proposals: [], submitted: [], dryRun: Boolean(opts.dryRun) };
    }

    const reviewState = retrieval.reviewCards(store);
    const concepts = store.allNodes().filter(n => n.nodeType === 'concept' && (!n.status || n.status === 'active'));
    const deltaPrompt = buildDeltaPrompt(bundle, cleanVlmFindings, reviewState, concepts);
    const rawDelta = await callLlm({ prompt: deltaPrompt, images: [] });
    const drafts = parseDeltaProposals(rawDelta, bundle, reviewState, concepts);

    const submitted = [];
    if (!opts.dryRun) {
      const tagBase = inputPath ? path.basename(path.resolve(inputPath)) : `batch_${(inputPaths || opts.inputPaths || []).length}_files`;
      const source = opts.source || `pdf_ingest:${tagBase}`;
      for (const draft of drafts) {
        const saved = engine.proposeEvolution({ ...draft, source });
        submitted.push({
          id: saved.id,
          action: saved.action,
          severity: saved.draftCriterion.severity,
          content: saved.draftCriterion.content
        });
      }
    }

    return {
      stats: bundle.stats,
      vlmFindings: cleanVlmFindings,
      proposals: drafts,
      submitted,
      dryRun: Boolean(opts.dryRun)
    };
  } finally {
    extracted.cleanup();
  }
}

async function auditPdf(inputPath, opts = {}) {
  if (!inputPath || typeof inputPath !== 'string') {
    throw new Error('缺少有效的 PDF 文件路径 inputPath');
  }
  const resolvedInput = path.resolve(inputPath);
  if (!fs.existsSync(resolvedInput)) {
    throw new Error(`PDF 文件不存在：${resolvedInput}`);
  }
  const pyBin = findIngestorPython(opts.pythonBin);
  const args = ['-m', 'advisor_pdf_ingest.cli', 'audit', resolvedInput];
  if (opts.semanticOnly) args.push('--semantic-only');
  else if (Number.isFinite(opts.minFontPt) && opts.minFontPt > 0) {
    args.push('--min-font-pt', String(opts.minFontPt));
  }
  if (Number.isInteger(opts.nearDupHamming) && opts.nearDupHamming >= 0) {
    args.push('--near-dup-hamming', String(opts.nearDupHamming));
  }
  const env = {
    ...pythonEnv.extendedEnv(),
    PYTHONPATH: [
      path.resolve(__dirname, '../../pdf-ingestor'),
      path.resolve(__dirname, '../../../pdf-ingestor'),
      process.env.PYTHONPATH || ''
    ].filter(Boolean).join(path.delimiter)
  };
  const { stdout } = await execFileAsync(pyBin, args, { env, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: opts.timeoutMs || 120000 });
  const result=JSON.parse(stdout);
  if(!opts.semanticOnly)return result;
  const {ok,pages,duplicate_figures,chapter_balance}=result;
  return {ok,pages,duplicate_figures,chapter_balance};
}

module.exports = {
  findIngestorPython,
  discoverHistoricalFiles,
  extractAnnotatedPdfs,
  auditPdf,
  buildVlmCropPrompt,
  parseVlmCropResult,
  collectSignals,
  buildDeltaPrompt,
  parseDeltaProposals,
  ingestAnnotatedPdfs
};
