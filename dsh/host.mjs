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
import {currentReview} from './review-jobs.mjs';
import workspace from '../engine/src/review_workspace.js';
import packs from '../engine/src/packs.js';

const tierOutput = 'Tier 1：仅按激活判据和正反实证审稿。满足放行或豁免条件、或没有 MUST_BLOCK 命中时输出 LGTM。SHOULD_RAISE 可提出非阻塞意见。Tier 2：用 <details> 折叠通用审稿雷达。';

async function collectStream(llm, options, {incompleteCode}={}) {
  const scope=currentReview();
  const attempt=scope?.job.attempt(scope.stage);
  const interrupted=()=>attempt?.finish(false);
  options.signal.addEventListener('abort',interrupted,{once:true});
  let ok=false;
  try {
    const result=await readStream(llm,options,incompleteCode,attempt);
    ok=true;
    return result;
  } finally {
    options.signal.removeEventListener('abort',interrupted);
    attempt?.finish(ok);
  }
}

async function readStream(llm,options,incompleteCode,attempt) {
  let raw = '';
  let stopped = false;
  for await (const chunk of llm.stream(options)) {
    options.signal.throwIfAborted();
    if(chunk.type==='usage'||chunk.type==='finish')
      attempt?.report(chunk.usage??chunk.data??chunk.reason?.usage??chunk);
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') raw += chunk.text;
    if (chunk.type !== 'finish') continue;
    const reason = chunk.reason ?? chunk;
    stopped = reason.kind === 'stop';
    if (['error','aborted','max-tokens'].includes(reason.kind)) {
      const code = reason.failure?.code || reason.kind;
      throw Object.assign(new Error(code + ': ' + (reason.failure?.message || reason.kind)), {code});
    }
  }
  if (incompleteCode && !stopped)
    throw Object.assign(Error('模型没有正常完成响应'), {code:incompleteCode});
  if (!raw.trim()) throw Object.assign(new Error('Model returned no answer text'), {code:'EMPTY_RESPONSE'});
  return raw;
}

async function extractWithDeadline(llm, options, timeoutMs, dispatch = collectStream) {
  const controller = new AbortController();
  const job=currentReview()?.job;
  job?.signal.throwIfAborted();
  const cancel=()=>controller.abort(job.signal.reason);
  job?.signal.addEventListener('abort',cancel,{once:true});
  const timer = timeoutMs ? setTimeout(() => controller.abort(new Error('task_timeout')), timeoutMs) : undefined;
  const aborted = new Promise((_, reject) => controller.signal.addEventListener('abort',
    () => reject(controller.signal.reason), {once:true}));
  const read = async () => {
    const request = {...options, signal:controller.signal};
    let retriedEmpty = false;
    for (;;) {
      try {
        return await dispatch(llm, request);
      } catch (error) {
        if (controller.signal.aborted) throw error;
        if (request.reasoningEffort && /UNSUPPORTED_REASONING_EFFORT/i.test(String(error?.code) + ' ' + String(error))) {
          job?.retry('reasoning');
          delete request.reasoningEffort;
          continue;
        }
        if (error?.code !== 'EMPTY_RESPONSE') throw error;
        if (retriedEmpty) throw Error(request.provider + '/' + request.model + ' 连续两次未返回回答正文（EMPTY_RESPONSE）');
        job?.retry('empty');
        retriedEmpty = true;
      }
    }
  };
  try { return await Promise.race([read(), aborted]); }
  finally { clearTimeout(timer);job?.signal.removeEventListener('abort',cancel); }
}

const peerPairs = new Map([
  ['deepseek-v4.1-flash-1017', 'qwen3.8-flash'],
  ['qwen3.8-flash', 'deepseek-v4.1-flash-1017']
]);

function peerFor(primary, setting) {
  if (!primary) return '';
  const peer = setting.trim() === 'auto' ? peerPairs.get(primary) : setting.trim();
  return peer && peer !== primary ? peer : '';
}

function peerError(code) {
  // Adapter exceptions can contain credentials, images or unpublished text.
  return Object.assign(Error('独立模型复核未完成 (' + code + ')'), {code});
}

// DSH 0.2.1 projects images to text placeholders on text-only routes. Bind both
// capability and peer identity checks to the actual one-shot adapter generation.
async function reviewPrepared(ctx, options, images, timeoutMs, peer, check) {
  const pages = images.map(image => image.page).join(', ');
  let content = images.length ? undefined : options.messages[0].content;
  async function dispatch(llm, {messages, signal, ...selection}) {
    if (typeof llm?.prepareCall !== 'function') {
      if (peer) throw peerError('PEER_MODEL_UNAVAILABLE');
      throw Object.assign(Error('DSH 未提供视觉模型能力检查'), {code:'VISUAL_CAPABILITY_UNKNOWN'});
    }
    const prepared = await llm.prepareCall(selection, signal);
    signal.throwIfAborted();
    if (peer && (prepared?.config?.provider !== options.provider || prepared.config.model !== options.model ||
                 typeof prepared.stream !== 'function')) throw peerError('PEER_MODEL_UNAVAILABLE');
    if (images.length && !prepared.inputModalities?.includes('image'))
      throw Object.assign(Error('请选用声明支持图片输入的视觉模型'), {code:'UNSUPPORTED_CONTENT'});
    if (!content) {
      const attachments = ctx.get('attachments');
      if (typeof attachments?.admitPromptContent !== 'function')
        throw Object.assign(Error('DSH 图片附件服务不可用'), {code:'VISUAL_ATTACHMENTS_UNAVAILABLE'});
      const parts = [...messages[0].content];
      for (const image of images) {
        const data = typeof image.data === 'string' ? image.data : Buffer.from(image.data).toString('base64');
        parts.push({type:'text', text:'PDF page ' + image.page},
          {type:'image', mediaType:image.mimeType, data, name:'page-' + image.page});
      }
      content = await attachments.admitPromptContent(parts);
      signal.throwIfAborted();
      const retained = content.filter(part => part.type === 'image' && part.attachment?.attachmentId && !part.offloaded);
      if (retained.length !== images.length)
        throw Object.assign(Error('DSH 未保留全部页面图片'), {code:'VISUAL_ATTACHMENTS_INCOMPLETE'});
    }
    const incompleteCode = peer ? 'PEER_STREAM_INCOMPLETE' : 'VISUAL_STREAM_INCOMPLETE';
    check?.();
    return collectStream(prepared, {...prepared.config, signal, messages:[{role:'user',content}]}, {incompleteCode});
  }
  try {
    return await extractWithDeadline(ctx.get('llm'), options, timeoutMs, dispatch);
  } catch (cause) {
    if (peer) {
      if (cause?.message === 'task_timeout') throw peerError('PEER_REVIEW_TIMEOUT');
      if (['NO_ADAPTER','UNKNOWN_MODEL','MODEL_NOT_FOUND','PEER_MODEL_UNAVAILABLE'].includes(cause?.code))
        throw peerError('PEER_MODEL_UNAVAILABLE');
      if (['PEER_STREAM_INCOMPLETE','max-tokens','aborted'].includes(cause?.code)) throw peerError('PEER_STREAM_INCOMPLETE');
      if (cause?.code === 'UNSUPPORTED_CONTENT') throw peerError('UNSUPPORTED_CONTENT');
      throw peerError('PEER_REVIEW_FAILED');
    }
    const code = cause.message === 'task_timeout' ? 'VISUAL_REVIEW_TIMEOUT' : cause.code || 'VISUAL_REVIEW_FAILED';
    const detail = {
      VISUAL_REVIEW_TIMEOUT:'图片审阅超时',
      UNSUPPORTED_CONTENT:'当前模型不支持图片输入或未声明视觉能力',
      IMAGE_OFFLOAD_REQUIRED:'页面图片超出模型可接收的图片预算'
    }[code] || cause.message;
    throw Object.assign(Error('PDF 第 ' + pages + ' 页视觉审阅失败 (' + code + ')，' + detail, {cause}), {code});
  }
}

export function makeIngestLlmCaller(ctx, config, {manuscriptReview=false, selectionSnapshot}={}) {
  const current = () => selectionSnapshot ?? ctx.get?.('agentDefaultModel')?.currentSelection?.();
  const peerForReview = primary => manuscriptReview ? peerFor(primary, config.peerModel) : '';
  const call = async ({prompt, images = [], peer=false, stage, check}) => {
    const selection = current();
    const primary = config.model || selection?.model;
    const model = peer ? peerForReview(primary) : primary;
    if (peer && !model) throw peerError('PEER_MODEL_DISABLED');
    const provider = (peer && config.peerProvider.trim()) || config.provider || selection?.provider;
    if (peer && !provider) throw peerError('PEER_MODEL_UNAVAILABLE');
    if (!provider || !model) throw Error('无法获取当前模型，未能解析 PDF 批注');
    const text = {type:'text', text:prompt};
    const options = {provider, model, messages:[{role:'user', content:[text]}]};
    if (config.reasoningEffort) options.reasoningEffort = config.reasoningEffort;
    if (peer || (manuscriptReview && images.length)) {
      if (images.length && !config.visualReview) throw Error('视觉审阅已关闭，请使用纯文字审稿路径');
      return reviewPrepared(ctx, options, images, config.taskTimeoutMs, peer, stage?.startsWith('mentor-') ? check : undefined);
    }

    // Historical annotation ingestion also serves older inline-image adapters.
    const llm = ctx.get('llm');
    const writing = manuscriptReview && (stage?.startsWith('writing-') || stage?.startsWith('mentor-'));
    const timeout = writing ? config.taskTimeoutMs : manuscriptReview ? undefined : Math.max(config.taskTimeoutMs, 240000);
    const request = {...selection, ...options};
    if (writing) return extractWithDeadline(llm, options, timeout, (llm, request) => {
      if (stage.startsWith('mentor-')) check();
      return collectStream(llm, request, {incompleteCode:'WRITING_STREAM_INCOMPLETE'});
    });
    if (!images.length) return extractWithDeadline(llm, request, timeout);
    const inline = images.map(({data, mimeType}) => ({type:'image', data, mimeType}));
    try {
      return await extractWithDeadline(llm, {...request, messages:[{role:'user',content:[text,...inline]}]}, timeout);
    } catch (err) {
      if (/task_timeout/i.test(String(err?.message))) throw err;
      const urls = images.map(({data, mimeType}) => ({type:'image_url', image_url:{url:'data:' + mimeType + ';base64,' + data}}));
      return extractWithDeadline(llm, {...request, messages:[{role:'user',content:[text,...urls]}]}, timeout);
    }
  };
  Object.defineProperties(call, {
    model:{get:() => config.model || current()?.model || ''},
    modelKey:{get:() => {
      const provider=config.provider || current()?.provider;
      return provider && call.model ? provider+'/'+call.model : '';
    }},
    peerModel:{get:() => peerForReview(call.model)}
  });
  // Capture one selection for the whole review, including all peer checks.
  if (manuscriptReview && !selectionSnapshot) call.forReview = () =>
    makeIngestLlmCaller(ctx, config, {manuscriptReview, selectionSnapshot:{...current()}});
  // Resolve the exact secondary route before spending tokens on discovery.
  // prepareCall reads the adapter's catalogue but does not submit a prompt.
  if(manuscriptReview)call.checkPeer=async (signal,images)=>{
    const model=call.peerModel;
    if(!model)return;
    const provider=config.peerProvider?.trim()||config.provider||current()?.provider;
    const llm=ctx.get('llm');
    if(!provider||!llm?.prepareCall)throw peerError('PEER_MODEL_UNAVAILABLE');
    signal.throwIfAborted();
    const controller=new AbortController();
    const stop=()=>controller.abort(signal.reason);
    signal.addEventListener('abort',stop,{once:true});
    const timer=setTimeout(()=>controller.abort(peerError('PEER_REVIEW_TIMEOUT')),config.taskTimeoutMs||120000);
    try{
      const prepared=await Promise.race([
        llm.prepareCall({model,provider},controller.signal),
        new Promise((_,reject)=>controller.signal.addEventListener('abort',()=>reject(controller.signal.reason),{once:true}))
      ]);
      if(prepared?.config?.model!==model||prepared.config.provider!==provider||typeof prepared.stream!=='function')
        throw peerError('PEER_MODEL_UNAVAILABLE');
      // When Qwen is primary, DeepSeek is the text-only second reader.
      if(images&&call.model==='deepseek-v4.1-flash-1017'&&!prepared.inputModalities?.includes('image'))throw peerError('PEER_IMAGE_UNAVAILABLE');
    }catch(e){
      if(controller.signal.aborted)throw controller.signal.reason;
      throw peerError(e?.code==='PEER_IMAGE_UNAVAILABLE'?'PEER_IMAGE_UNAVAILABLE':'PEER_MODEL_UNAVAILABLE');
    }finally{clearTimeout(timer);signal.removeEventListener('abort',stop);}
  };
  call.recoverSparseDecisions = manuscriptReview;
  call.visualReview = config.visualReview;
  call.writingReview = config.writingReview;
  call.writingLayers = config.writingLayers;
  call.writingSeparation = config.writingSeparation;
  call.writingGuard = config.writingGuard;
  call.purposeReview = config.purposeReview;
  return call;
}

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig);
  if (!config.enabled) return;
  const scoped=config.mentorId || config.projectId || config.publicPack;
  const ws=workspace.ReviewWorkspace.open(resolveArchiveDir(config),scoped ?
    {mentorId:config.mentorId,projectId:config.projectId,publicPack:config.publicPack} : {});
  const store = storage.Store.open(ws.root);
  const semantic = !config.recallAllActive && Boolean(process.env.MEM_BASE_URL && process.env.MEM_EMBED_MODEL);
  const provider = semantic
    ? core.providers.openai({baseUrl:process.env.MEM_BASE_URL, embedModel:process.env.MEM_EMBED_MODEL,
        apiKey:process.env.MEM_API_KEY}) : core.providers.offline();
  const lexicalOptions = {recallAllActive:true, reviewTopK:config.reviewTopK, criterionFirst:config.criterionFirst};
  const engine = new core.MemoryEngine({store, provider, retrieval:{
    ...lexicalOptions, recallAllActive:!semantic, rustRank:config.rustRank || undefined
  }});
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
      const asyncRecall = semantic || (engine.nativeRanker && typeof scope.on === 'function');
      // Keep the synchronous hook for older hosts and turns needing no scoring.
      const useAssembly = () => semantic || (asyncRecall && config.reviewTopK > 0 &&
        store.nodes.size > config.reviewTopK && turns.get(agent.id)?.query);
      scope.systemPrompt.section({name:'advisor:memory', order:100, interpolate:false,
        text:() => !useAssembly() ? cached(agent.id, () => format(retrieval.reviewCards(
          store,
          turns.get(agent.id)?.query || '',
          lexicalOptions
        ))) : ''});
      if (asyncRecall) scope.on('system-prompt/assemble', async (_assembly, context, next) => {
        const assembly = await next();
        if (!useAssembly() || (context?.scope?.id && context.scope.id !== agent.id)) return assembly;
        const section = assembly.sections.find(s => s.name === 'advisor:memory');
        const query = turns.get(agent.id)?.query || '';
        if (section) section.text = await cached(agent.id, () => engine.recallReview(query)
          .then(format).catch(() => {
            log(semantic ? 'semantic_recall_failed' : 'native_recall_failed');
            const review = config.criterionFirst && config.reviewTopK > 0
              ? retrieval.reviewCards(store, query, lexicalOptions) : retrieval.reviewCards(store);
            return format(review);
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
      const targets = retrieval.activeReviewCriteria(store);
      const criteria = targets.map(c => ({
        id:c.id, content:c.content, severity:c.severity, triggerCondition:c.triggerCondition, passCondition:c.passCondition
      }));
      const options = {...(selection || {}), provider, model, system:extraction.reviewProposalPrompt,
        messages:[{role:'user',content:[{type:'text',text:JSON.stringify({criteria,messages})}]}]};
      if (config.reasoningEffort) options.reasoningEffort = config.reasoningEffort;
      const raw = await extractWithDeadline(ctx.get('llm'), options, config.taskTimeoutMs);
      const drafts = extraction.parseReviewProposals(raw, messages, targets);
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
  const operations = {
    advisor_recall: [{
      query:{type:'string'},
      topK:{type:'number', description:'可选：最多返回前 K 条最相关判据（默认使用 reviewTopK，传 0 返回全部）'}
    }, ['query'], a => engine.recallReview(a.query, a.topK !== undefined ? {reviewTopK:a.topK} : {})],
    advisor_propose: [{action:{type:'string',description:'已有判据补案例用 append，须提供 targetCriterionId 和 evidenceEpisode。明确改版用 revise，新标准用 adopt，均需 draftCriterion。'},
      targetCriterionId:{type:'string'},draftCriterion:{type:'object',
        properties:{content:{type:'string'},severity:{type:'string',enum:['MUST_BLOCK','SHOULD_RAISE','TIER2_RADAR','IGNORE']},
          triggerCondition:{type:'string'},passCondition:{type:'string'},groundedIn:{type:'array',items:{type:'object'}}},
        required:['content','severity']},
      evidenceEpisode:{oneOf:[{type:'object'},{type:'array',items:{type:'object'}}]}}, ['action'], a => {
      if (a.targetCriterionId && String(a.action).trim().toLowerCase() === 'adopt')
        throw Error('已有标准补例请使用 append，明确改版请使用 revise。');
      return engine.proposeEvolution(a);
    }],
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
    }, ['rootPath'], a => pdfIngest.discoverHistoricalFiles(ws.externalInput(a.rootPath), { maxFiles: a.maxFiles })],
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
      inputPath: ws.externalInput(a.inputPath),
      inputPaths: a.inputPaths?.map(file=>ws.externalInput(file)),
      store,
      engine,
      callLlm: makeIngestLlmCaller(ctx, config),
      opts: {
        cleanPdf: ws.externalInput(a.cleanPdf),
        reviewText: ws.externalInput(a.reviewText),
        detectFlattened: a.detectFlattened !== false,
        privacyMode: a.privacyMode || 'standard',
        maxCropsPerDoc: a.maxCropsPerDoc,
        dryRun: Boolean(a.dryRun)
      }
    })],
    advisor_audit_pdf: [{
      inputPath: { type: 'string', description: '待审 PDF 文件的绝对路径' },
      nearDupHamming: { type: 'integer', description: '跨页近似图 dHash 汉明距离阈值（默认 6）' }
    }, ['inputPath'], a => pdfIngest.auditPdf(ws.externalInput(a.inputPath), {
      semanticOnly: true,
      nearDupHamming: a.nearDupHamming
    })],
    advisor_export_pdf: [{
      paperId: { type: 'string', description: '审阅工作区论文 ID（可选，未传则按标题或最近已确认论文匹配）' },
      title: { type: 'string', description: '论文标题关键词（可选）' },
      outputPath: { type: 'string', description: '导出 PDF 的绝对保存路径（可选，项目模式默认保存到本项目 exports，旧档案默认到 ~/Downloads）' }
    }, [], async a => {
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
        advisor_propose:'提交待审案例、判据新增或修订提案',
        advisor_decide_proposal:'按导师明确决定审批提案',
        advisor_ingest_pdf:'从 Mac 批注 PDF（单文件、目录或自动筛选列表 inputPaths + 配套文本）导入导师个人审稿偏好提案',
        advisor_audit_pdf:'提供 PDF 跨页复用插图与章节结构线索。结合正文核查图表含义和复用理由。',
        advisor_export_pdf:'导师逐条审核完成后，仅将批准的建议和已保存的手工意见导出为 PDF。不得替导师批准或绕过待审队列。'
      }[name],parameters:{type:'object',properties,required},output:{schema:{type:"object"},render:(_args,value) => [{type:"text",text:name === 'advisor_recall' ? retrieval.renderCards(value) : JSON.stringify(value)}]},execute}));
  });
  ctx.inject(['webServer'], scope => {
    const routes=viewerRoutes(store,engine,()=>renderCache.clear(),{ws,callLlm:makeIngestLlmCaller(ctx, config, {manuscriptReview:true})});
    scope.effect(()=>routes.dispose);
    for (const route of routes)
      scope.effect(()=>scope.webServer.register(route));
  });
}
