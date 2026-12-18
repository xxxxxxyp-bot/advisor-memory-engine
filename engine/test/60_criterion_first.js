'use strict';

const fs = require('node:fs');
const check = require('node:assert/strict');
const { Store } = require('../src/store');
const { MemoryEngine } = require('../src/engine');
const { reviewCards, renderCards } = require('../src/retrieve');

const fields = { criterionFirst: true, reviewTopK: 2 };
const ids = result => result.cards.map(c => c.criterion.id);

async function fixture(fn, options = {}) {
  const dir = tmpDir('criterion-first');
  const engine = await MemoryEngine.open({ dir, ...options, retrieval: { ...fields, rustRank: false, ...options.retrieval } });
  const store = engine.store;
  try {
    for (const [id, content, severity = 'SHOULD_RAISE'] of [
      ['required', '需报告安全边界', 'MUST_BLOCK'], ['noise', '位置误差'], ['rule', '扭矩校准'], ['other', '方差']
    ]) store.putNode({ id, nodeType: 'criterion', severity, content });
    store.updateNode('rule', { triggerCondition: 'torque', passCondition: 'calibration' });
    store.putNode({ id: 'stance', nodeType: 'stance', content: '优先实测' });
    store.putNode({ id: 'concept', nodeType: 'concept', content: '传感器' });
    for (const [id, verdict, manuscriptExcerpt] of [
      ['noise-case', 'BLOCK', 'DO NOT RETRIEVE ' + 'torque calibration '.repeat(200)],
      ['block', 'BLOCK', '无标定记录'.repeat(3000)], ['pass', 'PASS', '标定完成']
    ]) store.putNode({ id, nodeType: 'episode', verdict, manuscriptExcerpt, reviewComment: id + '-comment' });
    for (const [sourceId, targetId, relation] of [
      ['noise-case', 'noise', 'TRIGGERS_BLOCK'], ['block', 'rule', 'TRIGGERS_BLOCK'],
      ['pass', 'rule', 'SATISFIES_PASS'], ['concept', 'rule', 'IGNORED_WHEN'], ['rule', 'stance', 'GROUNDED_IN']
    ]) store.putEdge({ id: sourceId, sourceId, targetId, relation });
    await fn(engine);
  } finally {
    await engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('Criterion-first review retrieval', () => {
  it('ranks trigger and pass conditions, opens only selected evidence, keeps stances and mandatory rules', () =>
    fixture(async engine => {
      const { store } = engine;
      check.deepEqual(ids(reviewCards(store, 'torque calibration', { reviewTopK: 2 })), ['required', 'noise']);
      const seen = [];
      const edges = store.edgesOf.bind(store);
      store.edgesOf = id => { seen.push(id); return edges(id); };
      store.allNodes = () => { throw Error('must not scan episodes'); };
      const result = await engine.recallReview('torque calibration');
      check.deepEqual(ids(result), ['required', 'rule']);
      check.deepEqual(seen, ['required', 'rule']);
      check.equal(result.stances[0].id, 'stance');
      check.deepEqual(result.cards[1].missingVerdicts, []);
      check.deepEqual(result.cards[1].evidence.map(e => e.relation),
        ['TRIGGERS_BLOCK', 'SATISFIES_PASS', 'IGNORED_WHEN', 'GROUNDED_IN']);
      const prompt = renderCards(result);
      check.ok(prompt.includes('无标定记录'.repeat(3000)) && prompt.includes('pass-comment'));
      check.doesNotMatch(prompt, /DO NOT RETRIEVE|noise-case/);
      check.deepEqual(ids(await engine.recallReview('torque')), ['required', 'rule']);
      check.deepEqual(ids(await engine.recallReview('calibration')), ['required', 'rule']);
    }));

  it('uses only eligible criterion vectors and preserves required rules when similarity is low', () => {
    const inputs = [];
    const provider = { name: 'fake', async embed(batch) {
      inputs.push(...batch);
      return batch.map(t => t.includes('torque') || t.includes('noise-case') ? [1, 0] : [0, 1]);
    } };
    return fixture(async engine => {
      const { store } = engine;
      store.updateNode('noise-case', { reviewVector: [1, 0] });
      store.updateNode('noise', { reviewComment: 'torque' });
      store.updateNode('other', { status: 'superseded' });
      store.saveProposal({ id: 'p', status: 'applying' });
      store.putNode({ id: 'p:criterion', nodeType: 'criterion', content: 'torque forbidden', severity: 'MUST_BLOCK' });
      const result = await engine.recallReview('torque');
      check.deepEqual(ids(result), ['required', 'rule']);
      check.deepEqual(inputs, ['需报告安全边界', '位置误差', '扭矩校准\ntorque\ncalibration', 'torque']);
      check.deepEqual(ids(await engine.recallReview('  ')), ['required', 'noise', 'rule']);
      check.deepEqual(ids(await engine.recallReview('torque', { keepMustBlock: false })), ['rule']);
      provider.embed = async () => { throw Error('offline'); };
      check.deepEqual(ids(await engine.recallReview('torque')), ['required', 'rule']);
      check.deepEqual(ids((await engine.recall('torque')).review), ['required', 'rule']);
    }, { provider, retrieval: { recallAllActive: false } });
  });

  it('preserves full recall without a query or limit and maintains headers through archive changes', () =>
    fixture(async engine => {
      const { store } = engine;
      check.equal((await engine.recallReview('')).cards.length, 4);
      check.equal((await engine.recallReview('torque', { reviewTopK: 0 })).cards.length, 4);
      store.updateNode('noise', { status: 'archived' });
      store.deleteNode('other');
      check.deepEqual(ids(reviewCards(store, '', fields)), ['required', 'rule']);
      const restored = Store.open(store.dir);
      check.deepEqual(reviewCards(restored, 'torque', fields), reviewCards(store, 'torque', fields));
      restored.reset();
      check.deepEqual(restored.reviewHeaders(), []);
    }));

  it('exposes both opt-in Cordis fields disabled by default', async () => {
    const { resolveConfig } = await import('../../dsh/config.mjs');
    for (const field of ['criterionFirst', 'rustRank']) {
      check.equal(resolveConfig({})[field], false);
      check.equal(resolveConfig({ [field]: 'true' })[field], true);
    }
  });
});
