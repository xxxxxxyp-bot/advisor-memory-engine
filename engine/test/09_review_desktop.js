'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const check = require('node:assert/strict');
const {MemoryEngine} = require('../src/engine');
const {parseReviewProposals} = require('../src/extract');
const retrieval = require('../src/retrieve');

const draft = (severity = 'MUST_BLOCK', content = '实验复现') => ({
  action:'revise', draftCriterion:{severity, content, triggerCondition:'原始数据缺失', passCondition:'提供复现脚本'},
  evidenceEpisode:[{verdict:'BLOCK', manuscriptExcerpt:'Appendix A\n实验数据', reviewComment:'缺少脚本'},
    {verdict:'PASS', manuscriptExcerpt:'Repository archived.', reviewComment:'材料齐全'}]
});

async function sandbox(fn) {
  const dir = tmpDir('desktop');
  try { await fn(dir); }
  finally { fs.rmSync(dir,{recursive:true,force:true}); }
}

async function host(dir, config = {}, stream = async function* () { yield {type:'text-delta',text:'[]'}; }) {
  const {apply} = await import('../../dsh/host.mjs');
  const events = {}, routes = {}, tools = {}, cleanups = [], sections = {};
  const agent = {id:'a',ctx:{inject:(_,cb)=>cb({on:(k,f)=>{events[k]=f;},
    systemPrompt:{section:s=>{sections[s.name]=s;}}})}};
  const ctx = {agents:{list:()=>[agent]}, on:(k,f)=>{events[k]=f;}, inject:(_,f)=>f(ctx),
    effect:f=>{const dispose=f(); if (dispose) cleanups.push(dispose);},
    webServer:{register:r=>{routes[r.path]=r;}}, tools:{register:t=>{tools[t.name]=t;}},
    get:k=>k === 'llm' ? {stream} : {currentSelection:()=>({provider:'test',model:'current'})}};
  apply(ctx,{dataDir:dir,...config});
  const message = (text, id) => events['session/event'](agent, id
    ? {type:'assistant/message',data:{message:{id,content:[{type:'text',text}]}}}
    : {type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text}]}} );
  return {message, stop:()=>events['agent/turn-stopping']({agent}), routes, tools, events,
    render:()=>sections['advisor:memory'].text(), dispose:async()=>{for (const f of cleanups) await f();}};
}

describe('Desktop 实战审稿', () => {
  it('英文长论文召回全部活跃中文判据，按阻塞优先排序', () => sandbox(async dir => {
    const engine = await MemoryEngine.open({dir,provider:{embed(){throw Error('默认路径不应依赖 embedding');}}});
    const levels = ['IGNORE','SHOULD_RAISE','TIER2_RADAR','MUST_BLOCK'];
    for (const severity of levels) engine.approveProposal(engine.proposeEvolution(draft(severity)).id);
    engine.store.putNode({id:'old',nodeType:'criterion',severity:'IGNORE',status:'archived',content:'旧规则'});
    const result = await engine.recall('Randomized controlled trial. '.repeat(10000));
    check.deepEqual(result.review.cards.map(c=>c.criterion.severity), ['MUST_BLOCK','SHOULD_RAISE','TIER2_RADAR','IGNORE']);
    check.ok(result.review.cards.every(c=>c.evidence.length === 2));
    check.ok(!result.promptText.includes('旧规则'));
  }));

  it('Markdown 完整呈现判据、正反例及豁免，无内部元数据', () => sandbox(async dir => {
    const engine = await MemoryEngine.open({dir});
    const p = draft();
    p.draftCriterion.groundedIn = [{nodeType:'stance',content:'优先实证'}];
    p.evidenceEpisode.push({verdict:'PASS',exception:true,manuscriptExcerpt:'特殊场景',reviewComment:'豁免理由'});
    const approved = engine.approveProposal(engine.proposeEvolution(p).id);
    const {promptText} = await engine.recall('paper');
    for (const s of ['## 导师核心立场','优先实证','### 实验复现','原始数据缺失','提供复现脚本','[GROUNDED_IN]',
      '[TRIGGERS_BLOCK]','[SATISFIES_PASS]','[IGNORED_WHEN]', ...p.evidenceEpisode.flatMap(e=>[e.manuscriptExcerpt,e.reviewComment])])
      check.ok(promptText.includes(s),s);
    for (const s of ['createdAt','"criterion"',approved.id]) check.ok(!promptText.includes(s));
  }));

  it('语义过滤使用同一个 provider 嵌入英文查询和批准的中文节点', () => sandbox(async dir => {
    const calls = [];
    const provider = {name:'multilingual-test',async embed(texts) {
      calls.push(...texts);
      return texts.map(t => /复现|reproduce/.test(t) ? [0,1] : [1,0]);
    }};
    const engine = await MemoryEngine.open({dir,provider,retrieval:{recallAllActive:false}});
    for (const content of ['实验复现','统计功效']) {
      engine.approveProposal(engine.proposeEvolution({action:'adopt',draftCriterion:{content,severity:'MUST_BLOCK'}}).id);
    }
    await engine.reviewEmbeddings;
    check.ok(engine.store.allNodes().every(n=>n.reviewVector.length === 2));
    const result = await engine.recall('Can we reproduce the results?');
    check.deepEqual(result.review.cards.map(c=>c.criterion.content),['实验复现']);
    check.equal(calls.length,3);
  }));

  it('宽松解析并持久化原文匹配与待核验两种证据', () => sandbox(async dir => {
    const p = draft();
    const raw = '说明\n```json\n[' + JSON.stringify(p) + ',]\n```\n以上';
    const [parsed] = parseReviewProposals(raw,[{text:'Appendix   A\t 实验数据'}]);
    const engine = await MemoryEngine.open({dir});
    const saved = engine.proposeEvolution(parsed);
    check.deepEqual(saved.episodes.map(e=>e.excerptVerified),[true,false]);
    check.deepEqual(saved.episodes.map(e=>e.manuscriptExcerpt),p.evidenceEpisode.map(e=>e.manuscriptExcerpt));
    engine.approveProposal(saved.id);
    const reopened = await MemoryEngine.open({dir});
    check.deepEqual(reopened.store.allNodes().filter(n=>n.nodeType==='episode').map(n=>n.excerptVerified),[true,false]);
  }));

  it('空库普通聊天无注入，按轮缓存并在审批后立即失效', () => sandbox(async dir => {
    const h = await host(dir);
    const original = retrieval.renderCards;
    let renders = 0;
    retrieval.renderCards = r=>{renders++;return original(r);};
    try {
      check.equal(h.render(),''); check.equal(h.render(),''); check.equal(renders,1);
      h.message('普通消息'); check.equal(h.render(),''); check.equal(renders,2);
      const p = h.tools.advisor_propose.execute(draft());
      h.tools.advisor_decide_proposal.execute({id:p.id,approve:true});
      check.match(h.render(),/Tier 1/); check.equal(renders,3);
    } finally {retrieval.renderCards=original;await h.dispose();}
    const explicit = await host(path.join(dir,'explicit'),{reviewMode:true});
    check.match(explicit.render(),/Tier 1/); await explicit.dispose();
    const disabled = await host(path.join(dir,'disabled'),{enabled:false});
    check.equal(Object.keys(disabled.events).length,0); check.ok(!fs.existsSync(path.join(dir,'disabled')));
  }));

  it('不支持 reasoningEffort 时重试一次，沿用指定模型、去重 assistant ID', () => sandbox(async dir => {
    const attempts = [];
    const h = await host(dir,{model:'background'},async function* (options) {
      attempts.push({...options});
      if (attempts.length === 1) throw Object.assign(Error('unsupported option'),{code:'UNSUPPORTED_REASONING_EFFORT'});
      yield {type:'text-delta',text:JSON.stringify([draft()])};
    });
    h.message('审稿反馈'); h.message('评语','reply-1'); h.message('评语','reply-1'); h.stop(); await h.dispose();
    check.equal(attempts.length,2); check.equal(attempts[0].reasoningEffort,'off');
    check.ok(!('reasoningEffort' in attempts[1])); check.equal(attempts[1].model,'background');
    check.equal(JSON.parse(attempts[1].messages[0].content[0].text).messages.length,2);
    check.equal((await MemoryEngine.open({dir})).listProposals().length,1);
  }));

  it('读取 DSH finish.reason，恢复不支持的档位与一次空回答', () => sandbox(async dir => {
    const attempts = [];
    const h = await host(dir,{model:'background'},async function* (options) {
      attempts.push({...options});
      if (attempts.length === 1) {
        yield {type:'finish',reason:{kind:'error',failure:{code:'UNSUPPORTED_REASONING_EFFORT',message:'unsupported'}}};
      } else if (attempts.length === 2) {
        yield {type:'finish',reason:{kind:'stop'}};
      } else {
        yield {type:'text-delta',text:JSON.stringify([draft()])};
        yield {type:'finish',reason:{kind:'stop'}};
      }
    });
    h.message('审稿反馈'); h.stop(); await h.dispose();
    check.deepEqual(attempts.map(a=>a.reasoningEffort),['off',undefined,undefined]);
    check.equal((await MemoryEngine.open({dir})).listProposals().length,1);
  }));

  it('超时不合作的流释放队列，finish 错误的半成品不落盘，日志排除正文', () => sandbox(async dir => {
    const signals = [];
    const h = await host(dir,{taskTimeoutMs:25,debugLog:true},async function* (options) {
      signals.push(options.signal);
      if (signals.length === 1) await new Promise(()=>{});
      yield {type:'text-delta',text:JSON.stringify([draft()])};
      if (signals.length === 2) yield {type:'finish',kind:'error',failure:{message:'secret-body'}};
    });
    for(let i=0;i<3;i++) {h.message('secret-body');h.stop();}
    await h.dispose();
    check.equal(signals.length,3);check.ok(signals[0].aborted);check.equal(new Set(signals).size,3);
    check.equal((await MemoryEngine.open({dir})).listProposals().length,1);
    const log = fs.readFileSync(path.join(dir,'debug.jsonl'),'utf8');
    check.ok(!log.includes('secret-body'));check.ok(!log.includes('实验复现'));
    check.deepEqual(log.trim().split('\n').map(l=>JSON.parse(l).event),['extract_timeout','extract_failed','extract_done']);
  }));

  it('同源 HTTP 返回防缓存头，拒绝跨站读取和审批', () => sandbox(async dir => {
    const h = await host(dir);
    for (const [site,method,code] of [['same-origin','GET',200],['same-site','GET',403],['cross-site','POST',403]]) {
      const res = {statusCode:200,setHeader(k,v){this[k]=v;},end(){}};
      await h.routes['/advisor-memory/proposals'].handler({method,headers:{'sec-fetch-site':site}},res);
      check.equal(res.statusCode,code);check.equal(res['Cache-Control'],'no-store');check.equal(res['X-Content-Type-Options'],'nosniff');
    }
    await h.dispose();
  }));

  it('Viewer 将旧新判据和核验状态渲染为独立字段，在线按钮可提交决定', async () => {
    const html = fs.readFileSync(path.join(__dirname,'../../viewer/index.html'),'utf8');
    function element(tag) {return {tag,children:[],append(child){this.children.push(child);}};}
    const requests = [];
    const card = vm.runInNewContext('(' + html.slice(html.indexOf('function proposalCard('),html.indexOf('function useData(')) + ')',
      {document:{createElement:element},fetch:async (url,opts)=>{requests.push([url,JSON.parse(opts.body)]);return {ok:true};},boot(){}});
    const p = draft(); p.id='p';p.targetCriterionId='old';p.status='pending';
    p.episodes=p.evidenceEpisode.map((e,i)=>({...e,excerptVerified:i===0}));
    const row = card(p,[{id:'old',content:'旧判据',severity:'IGNORE'}],true);
    const flatten = el=>[el,...el.children.flatMap(flatten)];
    const nodes = flatten(row);
    for (const text of ['待核对原文','已匹配会话原文',...p.episodes.map(e=>e.manuscriptExcerpt),'IGNORE · 旧判据'])
      check.ok(nodes.some(n=>n.textContent===text));
    const buttons = nodes.filter(n=>n.tag==='button');
    for(const button of buttons) await button.onclick();
    check.deepEqual(requests.map(r=>r[1].approve),[true,false]);
  });

  it('跨 provider 指定后台廉价模型，单条畸形提案不拖垮同批合法提案', () => sandbox(async dir => {
    const rawWithNullExcerpt = JSON.stringify([
      { action:'adopt', draftCriterion:{content:'无效条目', severity:'MUST_BLOCK'}, evidenceEpisode:[null, {manuscriptExcerpt:null, verdict:'BLOCK', reviewComment:'bad'}] },
      draft('SHOULD_RAISE', '补充消融实验')
    ]);
    const parsed = parseReviewProposals(rawWithNullExcerpt, [{text:'Appendix A'}]);
    check.equal(parsed.length, 2);
    check.equal(parsed[0].evidenceEpisode[0].excerptVerified, false);

    const calls = [];
    const {apply} = await import('../../dsh/host.mjs');
    const events = {}, cleanups = [];
    const agent = {id:'b',ctx:{inject:(_,cb)=>cb({on:()=>{},systemPrompt:{section:()=>{}}})}};
    const ctx = {
      agents:{list:()=>[agent]}, on:(k,f)=>{events[k]=f;}, inject:()=>{},
      effect:f=>{const d=f(); if (d) cleanups.push(d);},
      get:k=>k==='llm'
        ? {async *stream(opts){ calls.push(opts); yield {type:'text-delta',text:rawWithNullExcerpt}; }}
        : {currentSelection:()=>undefined}
    };
    apply(ctx,{dataDir:dir, provider:'aliyun', model:'deepseek-v4.1-flash-1017', debugLog:true});
    events['session/event'](agent,{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'审稿意见'}]}});
    events['agent/turn-stopping']({agent});
    for (const f of cleanups) await f();
    check.equal(calls.length, 1);
    check.equal(calls[0].provider, 'aliyun');
    check.equal(calls[0].model, 'deepseek-v4.1-flash-1017');
    const saved = (await MemoryEngine.open({dir})).listProposals();
    check.equal(saved.length, 1);
    check.equal(saved[0].draftCriterion.content, '补充消融实验');
  }));
});
