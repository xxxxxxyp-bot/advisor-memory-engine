import {viewerRoutes} from './viewer-routes.mjs';
import path from 'node:path';
import { homedir } from 'node:os';
import { existsSync, readdirSync, readFileSync, appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { CONFIG_SPEC, resolveConfig, buildSchema } from './config.mjs';
import core from '../engine/src/engine.js';
import pythonEnv from '../engine/src/python_env.js';
export { createMemoryHub } from '../lib/memory-hub.js';
export const name = 'advisor-memory';
export const inject = ['systemPrompt', 'agents', 'sessions', 'llm'];
function loadSchemastery() {
  const bases = [];

  try { bases.push(import.meta.url); } catch {  }

  try { bases.push(path.join(process.cwd(), 'package.json')); } catch {  }

  try {
    const argv1 = process.argv[1];
    if (typeof argv1 === 'string' && argv1 !== '') {
      let dir = path.dirname(argv1);
      for (let i = 0; i < 8; i++) {
        bases.push(path.join(dir, 'package.json'));
        const next = path.dirname(dir);
        if (next === dir) break;
        dir = next;
      }
    }
  } catch {  }

  try {
    const home = dshHome();
    const profiles = path.join(home, 'profiles');
    if (existsSync(profiles)) {
      for (const name of readdirSync(profiles)) {
        bases.push(path.join(profiles, name, 'package.json'));
      }
    }
    bases.push(path.join(home, 'package.json'));
  } catch {  }

  for (const base of bases) {
    try {
      const require = createRequire(base);
      const mod = require('@deepseek-ai/schemastery');
      const z = mod?.default ?? mod;
      if (z !== undefined && z !== null && typeof z.object === 'function') return z;
    } catch {  }
  }
  return undefined;
}

function buildPlainSchema() {
  const dict = {};
  for (const f of CONFIG_SPEC) {
    dict[f.key] = {
      type: f.type,
      description: typeof f.label === 'string' ? f.label : '',
      default: f.default,
      ...(Number.isFinite(f.min) ? { min: f.min } : {}),
      ...(Number.isFinite(f.max) ? { max: f.max } : {}),
    };
  }

  const schema = function (input) {
    return resolveConfig(input);
  };
  schema.dict = dict;

  schema.validate = (input) => resolveConfig(input);
  schema["~standard"] = {version:1, vendor:"advisor-memory", validate:input => ({value:resolveConfig(input)})};
  schema.meta = { description: '导师记忆 · 配置' };
  schema.toString = () =>
    CONFIG_SPEC.map((f) => `${f.key}: ${f.type} = ${JSON.stringify(f.default)}`).join('\n');
  return schema;
}

export const Config = (() => {
  const z = loadSchemastery();
  if (z !== undefined) return buildSchema(z);

  return buildPlainSchema();
})();

function dshHome() {
  const env = process.env.DSH_HOME;
  if (typeof env === 'string' && path.isAbsolute(env.trim())) return env.trim();
  return path.join(homedir(), '.dsh');
}

export function resolveArchiveDir(config, home = dshHome()) {

  const raw = config?.dataDir;
  const explicit = typeof raw === 'string' && path.isAbsolute(raw.trim()) ? raw.trim() : '';
  return explicit || path.join(path.isAbsolute(home) ? home : dshHome(), 'advisor-memory');
}

import storage from '../engine/src/store.js';
import retrieval from '../engine/src/retrieve.js';
import extraction from '../engine/src/extract.js';
import pdfIngest from '../engine/src/pdf_ingest.js';
import workspace from '../engine/src/review_workspace.js';
import packs from '../engine/src/packs.js';

const tierOutput = 'Tier 1：仅按激活判据和正反实证审稿。满足放行或豁免条件、或没有 MUST_BLOCK 命中时输出 LGTM。SHOULD_RAISE 可提出非阻塞意见。Tier 2：用 <details> 折叠通用审稿雷达。';

async function collectStream(llm, options) {
  let raw = '';
  for await (const chunk of llm.stream(options)) {
    options.signal.throwIfAborted();
    if (chunk.type === 'text-delta') raw += chunk.text;
    if (chunk.type === 'finish' && ['error','aborted','max-tokens'].includes(chunk.kind)) {
      throw Object.assign(new Error(chunk.failure?.message || chunk.kind), {code:chunk.failure?.code});
    }
  }
  return raw;
}

async function extractWithDeadline(llm, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('task_timeout')), timeoutMs);
  const aborted = new Promise((_, reject) => controller.signal.addEventListener('abort',
    () => reject(controller.signal.reason), {once:true}));
  const read = async () => {
    const request = {...options, signal:controller.signal};
    try {
      return await collectStream(llm, request);
    } catch (error) {
      if (controller.signal.aborted || !request.reasoningEffort ||
          !/UNSUPPORTED_REASONING_EFFORT/i.test(String(error?.code) + ' ' + String(error))) throw error;
      delete request.reasoningEffort;
      return collectStream(llm, request);
    }
  };
  try { return await Promise.race([read(), aborted]); }
  finally { clearTimeout(timer); }
}

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig);
  if (!config.enabled) return;
  const store = storage.Store.open(resolveArchiveDir(config));
  const semantic = !config.recallAllActive && Boolean(process.env.MEM_BASE_URL && process.env.MEM_EMBED_MODEL);
  const provider = semantic
    ? core.providers.openai({baseUrl:process.env.MEM_BASE_URL, embedModel:process.env.MEM_EMBED_MODEL,
        apiKey:process.env.MEM_API_KEY}) : core.providers.offline();
  const engine = new core.MemoryEngine({store, provider, retrieval:{recallAllActive:!semantic, reviewTopK:config.reviewTopK}});
  function log(event, fields = {}) {
    if (!config.debugLog) return;
    try {
      appendFileSync(path.join(store.dir, 'debug.jsonl'), JSON.stringify({time:Date.now(),event,...fields}) + '\n', {mode:0o600});
    } catch { ctx.logger?.warn?.('导师记忆调试日志写入失败'); }
  }
  if (!config.recallAllActive && !semantic) log('semantic_provider_unconfigured');
  try {
    const pyDiag = pythonEnv.diagnoseEnvironment();
    if (!pyDiag.pythonReady) {
      log('python_pymupdf_missing', { platform: pyDiag.platform, arch: pyDiag.arch });
      ctx.logger?.warn?.(`advisor-memory: PDF preview/audit requires Python + PyMuPDF (${pyDiag.platform}/${pyDiag.arch}). ${pyDiag.hint}`);
    }
  } catch { /* ignore diagnostic failure */ }
  const renderCache = new Map();
  function format(review) {
    const cards = retrieval.renderCards(review);
    return cards ? tierOutput + '\n' + cards : config.reviewMode ? tierOutput : '';
  }
  function cached(id, render) {
    if (!renderCache.has(id)) renderCache.set(id, render());
    return renderCache.get(id);
  }
  const turns = new Map();
  const prompts = new Map();
  let queue = Promise.resolve();
  function install(agent) {
    if (prompts.has(agent.id)) return;
    prompts.set(agent.id, agent.ctx.inject(['systemPrompt'], scope => {
      scope.systemPrompt.section({name:'advisor:memory', order:100, interpolate:false,
        text:() => !semantic ? cached(agent.id, () => format(retrieval.reviewCards(
          store,
          turns.get(agent.id)?.query || '',
          {recallAllActive:true, reviewTopK:config.reviewTopK}
        ))) : ''});
      if (semantic) scope.on('system-prompt/assemble', async (_assembly, context, next) => {
        const assembly = await next();
        if (context.scope?.id && context.scope.id !== agent.id) return assembly;
        const section = assembly.sections.find(s => s.name === 'advisor:memory');
        if (section) section.text = await cached(agent.id, () => engine.recallReview(turns.get(agent.id)?.query, {reviewTopK:config.reviewTopK})
          .then(format).catch(() => {
            log('semantic_recall_failed');
            return format(retrieval.reviewCards(store));
          }));
        return assembly;
      });
    }));
  }
  for (const agent of ctx.agents.list()) install(agent);
  ctx.on('agent/created', ({agent}) => install(agent));
  ctx.on('agent/disposed', ({agent}) => {
    prompts.get(agent.id)?.dispose?.();
    prompts.delete(agent.id);
    turns.delete(agent.id);
    renderCache.delete(agent.id);
  });
  ctx.on('session/event', (session, event) => {
    if (!session?.id) return;
    const user = event?.type === 'user/message' && event.data?.source?.kind === 'user';
    if (!user && event?.type !== 'assistant/message') return;
    const content = user ? event.data.content : event.data.message?.content;
    const text = content?.filter(b => b.type === 'text').map(b => b.text).join('\n');
    if (!text) return;
    const turn = turns.get(session.id) || {messages:[], query:'', assistantIds:new Set()};
    if (user) {
      turn.query = text;
      renderCache.delete(session.id);
    } else if (event.data.message.id) {
      if (turn.assistantIds.has(event.data.message.id)) return;
      turn.assistantIds.add(event.data.message.id);
    }
    turn.messages.push({role:user ? 'user' : 'assistant', text});
    turns.set(session.id, turn);
  });
  function schedule(id) {
    const turn = turns.get(id);
    if (!turn?.messages.length) return;
    const messages = turn.messages;
    turn.messages = [];
    queue = queue.then(() => new Promise(resolve => setImmediate(resolve))).then(async () => {
      if (!messages.some(m => m.role === 'user')) return;
      const selection = ctx.get('agentDefaultModel')?.currentSelection?.();
      const provider = config.provider || selection?.provider;
      const model = config.model || selection?.model;
      if (!provider || !model) throw Error('无法获取当前模型，未抽取审稿反馈');
      const criteria = retrieval.reviewCards(store).cards.map(({criterion:c}) => ({
        id:c.id, content:c.content, severity:c.severity, triggerCondition:c.triggerCondition, passCondition:c.passCondition
      }));
      const options = {...(selection || {}), provider, model, system:extraction.reviewProposalPrompt,
        messages:[{role:'user',content:[{type:'text',text:JSON.stringify({criteria,messages})}]}]};
      if (config.reasoningEffort) options.reasoningEffort = config.reasoningEffort;
      const raw = await extractWithDeadline(ctx.get('llm'), options, config.taskTimeoutMs);
      const drafts = extraction.parseReviewProposals(raw, messages);
      let saved = 0;
      for (const draft of drafts) {
        try {
          engine.proposeEvolution({...draft, source:id});
          saved++;
        } catch {
          log('proposal_invalid');
        }
      }
      log('extract_done', {proposals:saved, messages:messages.length});
    }).catch(err => {
      const event = err?.message === 'task_timeout' ? 'extract_timeout' : 'extract_failed';
      log(event);
      ctx.logger?.warn?.('advisor-memory: ' + event);
    });
  }
  ctx.on('agent/turn-stopping', ({agent}) => { schedule(agent.id); });
  ctx.effect(() => async () => {
    for (const id of turns.keys()) schedule(id);
    for (const fiber of prompts.values()) fiber?.dispose?.();
    await queue;
    await engine.close();
  });
  const makeIngestLlmCaller = () => async ({ prompt, images = [] }) => {
    const selection = ctx.get('agentDefaultModel')?.currentSelection?.();
    const provider = config.provider || selection?.provider;
    const model = config.model || selection?.model;
    if (!provider || !model) throw Error('无法获取当前模型，未能解析 PDF 批注');
    const buildOptions = (useOpenAiImageUrl) => {
      const content = [{ type: 'text', text: prompt }];
      for (const img of images) {
        content.push(
          useOpenAiImageUrl
            ? { type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data}` } }
            : { type: 'image', data: img.data, mimeType: img.mimeType }
        );
      }
      const opts = { ...(selection || {}), provider, model, messages: [{ role: 'user', content }] };
      if (config.reasoningEffort) opts.reasoningEffort = config.reasoningEffort;
      return opts;
    };
    const ingestTimeoutMs = Math.max(config.taskTimeoutMs || 0, 240000);
    try {
      return await extractWithDeadline(ctx.get('llm'), buildOptions(false), ingestTimeoutMs);
    } catch (err) {
      if (!images.length || /task_timeout/i.test(String(err?.message))) throw err;
      return extractWithDeadline(ctx.get('llm'), buildOptions(true), ingestTimeoutMs);
    }
  };
  const operations = {
    advisor_recall: [{
      query:{type:'string'},
      topK:{type:'number', description:'可选：最多返回前 K 条最相关判据（默认使用 reviewTopK，传 0 返回全部）'}
    }, ['query'], a => engine.recallReview(a.query, a.topK !== undefined ? {reviewTopK:a.topK} : {})],
    advisor_propose: [{action:{type:'string'},targetCriterionId:{type:'string'},draftCriterion:{type:'object',
        properties:{content:{type:'string'},severity:{type:'string',enum:['MUST_BLOCK','SHOULD_RAISE','TIER2_RADAR','IGNORE']},
          triggerCondition:{type:'string'},passCondition:{type:'string'},groundedIn:{type:'array',items:{type:'object'}}},
        required:['content','severity']},
      evidenceEpisode:{oneOf:[{type:'object'},{type:'array',items:{type:'object'}}]}}, ['action','draftCriterion'], a => engine.proposeEvolution(a)],
    advisor_decide_proposal: [{id:{type:'string'}, approve:{type:'boolean'}}, ['id','approve'], a => {
      if (typeof a.approve !== 'boolean') throw Error('approve must be boolean');
      if (!a.approve) return engine.rejectProposal(a.id);
      const approved = engine.approveProposal(a.id);
      renderCache.clear();
      return approved;
    }],
    advisor_list_packs: [{}, [], () => packs.listPacks({ store, dataDir: store.dir })],
    advisor_install_pack: [{
      packId: { type: 'string', description: '可选领域包 ID（如 robotics-embodied-ai）' },
      mode: { type: 'string', enum: ['pack', 'empty'], description: 'pack 挂载领域包或按条件子集引入；empty 重置为空记忆库' },
      includeCriteriaIds: { type: 'array', items: { type: 'string' }, description: '可选：仅引入指定判据 ID 及其关联正反锚点闭环（例如 ["criterion:0","criterion:4"]）' },
      includeKeywords: { type: 'array', items: { type: 'string' }, description: '可选：按关键词筛选引入特定判据及关联正反锚点' },
      noDemo: { type: 'boolean', description: '设为 true 时写入 .no-workspace-seed，不再生成内置示例论文' },
      clearDemoPapers: { type: 'boolean', description: '设为 true 时清理已有工作区里的内置示例论文（保留真实上传 PDF）' },
      setupPython: { type: 'boolean', description: '设为 true 时在本地自动准备 pdf-ingestor Python 环境' },
      force: { type: 'boolean', description: '危险开关：仅在用户明确同意覆盖/清空现有记忆时传 true' }
    }, [], async a => {
      const res = await packs.installPack({ store, ...a });
      renderCache.clear();
      return res;
    }],
    advisor_discover_history: [{
      rootPath: { type: 'string', description: '要自动扫描的历史文件夹路径（如 ~/Desktop/HistoricalReviews）' },
      maxFiles: { type: 'integer', description: '最多扫描文件数（默认 80）' }
    }, ['rootPath'], a => pdfIngest.discoverHistoricalFiles(a.rootPath, { maxFiles: a.maxFiles })],
    advisor_ingest_pdf: [{
      inputPath: { type: 'string', description: '含批注 PDF 文件或目录的绝对路径（或使用 inputPaths）' },
      inputPaths: { type: 'array', items: { type: 'string' }, description: '由 advisor_discover_history 自动筛选出的一组历史批注 PDF 路径列表' },
      cleanPdf: { type: 'string', description: '可选：无批注原版 PDF 路径，用于像素级精确差分提取笔迹/圈画' },
      reviewText: { type: 'string', description: '可选：配套历史纯文本或 Markdown 审稿意见文件路径' },
      detectFlattened: { type: 'boolean', description: '是否检测扁平化手写笔迹（默认 true）' },
      privacyMode: { type: 'string', enum: ['standard', 'redact_excerpts'], description: '隐私脱敏模式（默认 standard）' },
      maxCropsPerDoc: { type: 'integer', description: '每篇 PDF 最多裁切视觉区域数（默认 30，适配长篇博士论文）' },
      dryRun: { type: 'boolean', description: '仅生成草案预览而不写入 proposals 队列' }
    }, [], a => pdfIngest.ingestAnnotatedPdfs({
      inputPath: a.inputPath,
      inputPaths: a.inputPaths,
      store,
      engine,
      callLlm: makeIngestLlmCaller(),
      opts: {
        cleanPdf: a.cleanPdf,
        reviewText: a.reviewText,
        detectFlattened: a.detectFlattened !== false,
        privacyMode: a.privacyMode || 'standard',
        maxCropsPerDoc: a.maxCropsPerDoc,
        dryRun: Boolean(a.dryRun)
      }
    })],
    advisor_audit_pdf: [{
      inputPath: { type: 'string', description: '待审 PDF 文件的绝对路径' },
      minFontPt: { type: 'number', description: '最小矢量字体警戒阈值（pt，默认 7.2）' },
      nearDupHamming: { type: 'integer', description: '跨页近似图 dHash 汉明距离阈值（默认 6）' }
    }, ['inputPath'], a => pdfIngest.auditPdf(a.inputPath, {
      minFontPt: a.minFontPt,
      nearDupHamming: a.nearDupHamming
    })],
    advisor_export_pdf: [{
      paperId: { type: 'string', description: '审阅工作区论文 ID（可选，未传则按标题或最近已确认论文匹配）' },
      title: { type: 'string', description: '论文标题关键词（可选）' },
      outputPath: { type: 'string', description: '导出 PDF 的绝对保存路径（可选，默认保存至 ~/Downloads）' }
    }, [], async a => {
      const ws = workspace.ReviewWorkspace.open(store.dir);
      const paper = ws.findPaperForExport({ paperId: a.paperId, title: a.title });
      return ws.exportAnnotatedPdf(paper.id, { saveToDisk: true, outputPath: a.outputPath });
    }]
  };
  ctx.inject(['tools'], scope => {
    for (const [name,[properties,required,execute]] of Object.entries(operations)) scope.effect(() =>
      scope.tools.register({name, description: {
        advisor_list_packs:'列出所有可选领域包（Packages）、内部判据/正反锚点清单以及当前记忆库与 Python 环境状态',
        advisor_install_pack:'在 DSH 对话中实时加载或部分筛选引入领域包/锚点子集、清空示例论文或初始化空库与 Python 环境',
        advisor_discover_history:'离线递归扫描用户指定历史文件夹，自动识别并筛选含批注 PDF 与历史审稿文本（跳过纯空白论文）',
        advisor_recall:'召回导师判据及正反证据',
        advisor_propose:'提交待审规则修订',
        advisor_decide_proposal:'按导师明确决定审批提案',
        advisor_ingest_pdf:'从 Mac 批注 PDF（单文件、目录或自动筛选列表 inputPaths + 配套文本）导入导师个人审稿偏好提案',
        advisor_audit_pdf:'审稿前对论文 PDF 执行跨页图查重、矢量小字号、多子图密度与章节篇幅自检',
        advisor_export_pdf:'将审阅确认后的论文导出为带原生 PDF 批注（统一导师样式）的 PDF 文件'
      }[name],parameters:{type:'object',properties,required},output:{schema:{type:"object"},render:(_args,value) => [{type:"text",text:name === 'advisor_recall' ? retrieval.renderCards(value) : JSON.stringify(value)}]},execute}));
  });
  ctx.inject(['webServer'], scope => {
    for (const route of viewerRoutes(store,engine,()=>renderCache.clear(),{callLlm:makeIngestLlmCaller()}))
      scope.effect(()=>scope.webServer.register(route));
  });
}
