'use strict';
const fs = require('node:fs');
const strict = require('node:assert/strict');
const {MemoryEngine} = require('../src/engine');
const excerpt = '论文实证段落。'.repeat(1500);
const rule = {action:'adopt', draftCriterion:{content:'实验复现', severity:'MUST_BLOCK',passCondition:'提供复现实验'},
  evidenceEpisode:['BLOCK','LGTM'].map(verdict => ({manuscriptExcerpt:excerpt+verdict,reviewComment:'评审意见'+verdict,verdict}))};
async function fixture(run) {
  const dir = tmpDir('advisor');
  try { await run(await MemoryEngine.open({dir}),dir); }
  finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
describe('导师审稿记忆', () => {
  it('待审隔离、驳回与持久化替代', () => fixture(async (engine,dir) => {
    const p = engine.proposeEvolution(rule);
    strict.equal(engine.store.nodeCount(),0);
    const old = engine.approveProposal(p.id);
    const correction = {...rule,targetCriterionId:old.criterionId};
    engine.rejectProposal(engine.proposeEvolution(correction).id);
    const next = engine.approveProposal(engine.proposeEvolution(correction).id);
    const reopened = await MemoryEngine.open({dir});
    strict.equal(reopened.listProposals().length,3);
    strict.ok(reopened.store.findEdge(next.criterionId,old.criterionId,'SUPERSEDES'));
    strict.deepEqual((await reopened.recall('实验复现')).review.cards.map(c => c.criterion.id),[next.criterionId]);
  }));
  it('单个判据返回完整双极实证，禁止修改原文', () => fixture(async engine => {
    engine.approveProposal(engine.proposeEvolution(rule).id);
    const r = await engine.recall('实验复现',{rerankTopN:1});
    const evidence = r.review.cards[0].evidence;
    strict.deepEqual(evidence.map(e => e.relation),['TRIGGERS_BLOCK','SATISFIES_PASS']);
    for (const e of evidence) strict.ok(r.promptText.includes(e.node.manuscriptExcerpt));
    strict.throws(() => engine.store.updateNode(evidence[0].node.id,{reviewComment:'替换'}));
  }));
  it('补齐超过 200 个节点的向量，按完整事件集归纳长摘要', () => fixture(async engine => {
    engine.provider = require('../src/providers').mock({replies:[excerpt],dim:8});
    engine.store.putNode({id:'topic',nodeType:'entity',content:'主题'});
    for (let i=0;i<205;i++) {
      engine.store.putNode({id:String(i),nodeType:'event',content:'实证段落'+i});
      engine.store.putEdge({id:'edge'+i,sourceId:'topic',targetId:String(i),relation:'participates_in'});
    }
    strict.equal(await engine._embedMissing(),206);
    const [summary] = await engine.summarize();
    strict.equal(summary.content,excerpt);
    const chat = engine.provider.calls.find(c => c.kind === 'chat');
    strict.ok(chat.messages[0].content.includes('205. 实证段落'));
  }));
  it('批准中断后重开存档，恢复所有极性边且不重复写入', () => fixture(async (engine,dir) => {
    const proposal = engine.proposeEvolution(rule);
    const query = rule.draftCriterion.content;
    const resultIds = async instance => (await instance.recallReview(query)).cards.map(c => c.criterion.id);
    strict.deepEqual(await resultIds(engine), []);
    await fixture(async rejected => {
      const duplicate = rejected.proposeEvolution(rule);
      strict.deepEqual(await resultIds(rejected), []);
      strict.equal(rejected.rejectProposal(duplicate.id).status, 'rejected');
      strict.equal(rejected.store.nodeCount(), 0);
      strict.deepEqual(await resultIds(rejected), []);
    });
    engine.store.putEdge = () => { throw Error('simulated write failure'); };
    strict.throws(() => engine.approveProposal(proposal.id));
    strict.equal(engine.listProposals()[0].status, 'applying');
    strict.ok(engine.store.getNode(proposal.id + ':criterion'));
    strict.deepEqual(await resultIds(engine), []);
    const recovered = await MemoryEngine.open({dir});
    strict.equal(recovered.listProposals()[0].status,'approved');
    const approved = recovered.approveProposal(proposal.id);
    strict.deepEqual(await resultIds(recovered), [approved.criterionId]);
    const [card] = (await recovered.recallReview(query)).cards;
    strict.deepEqual(card.evidence.map(e => [e.relation, e.node.manuscriptExcerpt]), [
      ['TRIGGERS_BLOCK', excerpt + 'BLOCK'], ['SATISFIES_PASS', excerpt + 'LGTM']
    ]);
    strict.equal(recovered.store.edgeCount(),2);
    strict.equal(recovered.store.nodeCount(),3);
  }));
  it('立场永驻，豁免证据随判据返回', () => fixture(async engine => {
    const p = engine.proposeEvolution({...rule,
      draftCriterion:{...rule.draftCriterion,groundedIn:[{nodeType:'stance',content:'充分实证优先'}]},
      evidenceEpisode:{...rule.evidenceEpisode[1],exception:true}});
    engine.approveProposal(p.id);
    const {review} = await engine.recall('实验复现');
    strict.equal(review.stances[0].custom,true);
    strict.deepEqual(review.cards[0].missingVerdicts,['BLOCK']);
    strict.deepEqual(review.cards[0].evidence.map(e => e.relation),['GROUNDED_IN','IGNORED_WHEN']);
    engine.maintain({nowMs:Date.now()+86400000*365});
    strict.ok(engine.store.getNode(review.stances[0].id));
  }));
  it('Cordis 配置、同步回调、带外抽取、审批、提示注入与卸载', () => fixture(async (_,dir) => {
    const {apply,resolveArchiveDir} = await import('../../dsh/host.mjs');
    const events = {}, tools = {}, routes = {}, cleanups = [];
    let section, calls = 0;
    const agent = {id:'a',ctx:{inject:(_,cb) => cb({systemPrompt:{section:v => {section=v;}}})}};
    const ctx = {agents:{list:()=>[agent]}, on:(k,f)=>events[k]=f,
      effect:f=>cleanups.push(f()), inject:(_,f)=>f(ctx),
      tools:{register:t=>{tools[t.name]=t;}},webServer:{register:r=>{routes[r.path]=r;}},
      get:k => k === 'agentDefaultModel' ? {currentSelection:()=>({model:'mock',provider:'mock'})} :
        {async *stream(options) { calls++; strict.equal(options.maxTokens,undefined);
          yield {type:'text-delta',text:JSON.stringify([rule])}; }}};
    strict.equal(resolveArchiveDir({dataDir:'[object Object]'},dir),dir+'/advisor-memory');
    apply(ctx,{dataDir:{[Symbol.for('cosmokit.volatile.write')]:true,get:()=>dir}});
    const send = kind => events['session/event'](agent,{type:'user/message',data:{source:{kind},content:[{type:'text',text:'实验复现'}]}});
    send('system');
    send('user');
    events['session/event'](agent,{type:'assistant/message',data:{message:{content:[{type:'text',
      text:rule.evidenceEpisode.map(e => e.manuscriptExcerpt).join('\n')}]}}});
    strict.equal(events['agent/turn-stopping']({agent}),undefined);
    strict.equal(calls,0);
    await new Promise(resolve => setImmediate(() => setImmediate(resolve)));
    strict.equal(calls,1);
    const [p] = (await MemoryEngine.open({dir})).listProposals();
    strict.equal(p.status,'pending');
    tools.advisor_decide_proposal.execute({id:p.id,approve:true});
    strict.ok(section.text().includes(excerpt+'LGTM'));
    strict.ok(routes['/advisor-memory/proposals']);
    await cleanups.find(f=>typeof f === 'function')();
  }));
});
