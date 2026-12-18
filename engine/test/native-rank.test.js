'use strict';
// npm run test:rust. Kept outside the numbered suites so normal installs need no Cargo.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MemoryEngine } = require('../src/engine');
const { reviewCards } = require('../src/retrieve');
const { NativeRanker, createNativeRanker } = require('../src/native_rank');

async function fixture(t, { rustRank = true, logger } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'advisor-rank-'));
  const engine = await MemoryEngine.open({ dir, logger, retrieval: { rustRank, reviewTopK: 2 } });
  t.after(async () => {
    await engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { store } = engine;
  for (const [id, content, severity = 'SHOULD_RAISE'] of [
    ['m', '必须保留', 'MUST_BLOCK'], ['a', '反证 123'], ['b', 'sim to real 控制器'],
    ['c', 'Calibration 123'], ['d', '动力学'], ['e', '鱼 🧪'],
  ]) store.putNode({ id, nodeType: 'criterion', severity, content });
  for (const verdict of ['BLOCK', 'PASS']) {
    store.putNode({ id: verdict, nodeType: 'episode', verdict,
      manuscriptExcerpt: '正文'.repeat(15000) + '\nKinematic comparison', reviewComment: '跨域标定' });
    store.putEdge({ id: verdict, sourceId: verdict, targetId: 'd',
      relation: verdict === 'PASS' ? 'SATISFIES_PASS' : 'TRIGGERS_BLOCK' });
  }
  if (rustRank) {
    store.saveProposal({ id: 'pending', status: 'applying' });
    store.putNode({ id: 'pending:criterion', nodeType: 'criterion', severity: 'MUST_BLOCK', content: '机密' });
  } else {
    store.putNode({ id: 'old', nodeType: 'criterion', severity: 'MUST_BLOCK', content: '机密', status: 'superseded' });
  }
  return engine;
}

test('worker reuses one process and matches complete JS cards, long bilingual evidence and mixed ranks', async t => {
  const engine = await fixture(t);
  const worker = engine.nativeRanker;
  assert.ok(worker);
  const queries = ['KINEMATIC\nThe kinematic 标定', '鱼', '123', 'calibration', 'abc 反证',
    '控制器', 'sim real', '动力学', '不相关', 'abc '.repeat(100000) + 'calibration'];
  const expected = q => reviewCards(engine.store, q, engine.retrieval);
  const got = await Promise.all(queries.map(q => engine.recallReview(q)));
  assert.ok(worker.child?.pid);
  assert.deepEqual(got, queries.map(expected));
  assert.equal(got[0].cards[1].evidence.length, 2);
  assert.ok(got.every(r => r.cards[0].criterion.id === 'm'));
  const pid = worker.child.pid;
  engine.store.updateNode('a', { reviewVector: [1, 0] });
  const opts = { ...engine.retrieval, queryVector: [1, 0], keepMustBlock: false };
  assert.deepEqual(await engine.recallReview('kinematic', opts), reviewCards(engine.store, 'kinematic', opts));
  const seen = worker.sequence;
  assert.equal((await engine.recallReview('control', { reviewTopK: 0 })).cards.length, 6);
  assert.equal(worker.sequence, seen);
  assert.equal(worker.child.pid, pid);
  assert.equal((await engine.recall('kinematic')).review.cards[1].criterion.id, 'd');
  assert.equal(worker.sequence, seen + 1);
});

test('criterion-first indexing omits all cases, hydrates selected rules and survives worker failure', async t => {
  const engine = await fixture(t);
  const { store, nativeRanker } = engine;
  const opts = { criterionFirst: true, reviewTopK: 2 };
  store.updateNode('b', { triggerCondition: 'kinematic' });
  store.updateNode('d', { passCondition: 'release' });
  const seen = [];
  const edges = store.edgesOf.bind(store);
  store.edgesOf = id => { seen.push(id); return edges(id); };
  store.allNodes = () => { throw Error('unexpected scan of evidence'); };
  const result = await engine.recallReview('kinematic', opts);
  assert.deepEqual(result.cards.map(c => c.criterion.id), ['m', 'b']);
  assert.deepEqual(seen, ['m', 'b']);
  assert.ok(nativeRanker.child?.pid);
  assert.ok(!nativeRanker.indexed.some(text => text.includes('正文') || text.includes('comparison')));
  const matched = await engine.recallReview('release', opts);
  assert.deepEqual(matched.cards[1].evidence.map(e => e.node.id), ['BLOCK', 'PASS']);
  nativeRanker.close();
  assert.deepEqual(await engine.recallReview('kinematic', opts), result);
});

test('changed and superseded nodes invalidate in-flight scores and old indexes', async t => {
  const engine = await fixture(t);
  assert.equal((await engine.recallReview('calibration')).cards[1].criterion.id, 'c');
  const pending = engine.recallReview('calibration');
  engine.store.updateNode('c', { status: 'superseded' });
  engine.store.updateNode('b', { content: 'calibration' });
  assert.equal((await pending).cards[1].criterion.id, 'b');
  assert.equal((await engine.recallReview('calibration')).cards[1].criterion.id, 'b');
  assert.ok(!engine.nativeRanker.indexed.includes('Calibration 123'));
  engine.store.updateNode('a', { content: 'calibration calibration' });
  assert.equal((await engine.recallReview('calibration')).cards[1].criterion.id, 'a');
});

test('unavailable binary, malformed input and worker cooldown preserve JS results without logging text', async t => {
  const events = [];
  const engine = await fixture(t, { logger: (...args) => events.push(args) });
  assert.equal(createNativeRanker(false), null);
  const query = '秘密 calibration';
  const expected = reviewCards(engine.store, query, engine.retrieval);
  engine.nativeRanker = new NativeRanker({ program: path.join(engine.store.dir, 'missing') });
  assert.deepEqual(await engine.recallReview(query), expected);
  assert.deepEqual(await engine.recallReview(query), expected);
  assert.equal(engine.nativeRanker.sequence, 1);
  engine.nativeRanker = new NativeRanker();
  assert.deepEqual(await engine.recallReview(query + '\uD800'), expected);
  assert.deepEqual(events, Array(3).fill(['native_rank_fallback', {}]));
});

test('a hung worker times out once and unblocks queued callers with JS results', async t => {
  const engine = await fixture(t);
  let kills = 0;
  class HungRanker extends NativeRanker {
    _start() {
      this.child = { stdin: { write() {}, destroy() {} }, stdout: { destroy() {} }, kill() { kills++; } };
    }
  }
  engine.nativeRanker = new HungRanker({ timeoutMs: 20 });
  const queries = ['calibration', '控制器', '鱼'];
  const results = await Promise.all(queries.map(q => engine.recallReview(q)));
  assert.equal(kills, 1);
  assert.equal(engine.nativeRanker.sequence, 1);
  assert.deepEqual(results, queries.map(q => reviewCards(engine.store, q, engine.retrieval)));
});

test('idle shutdown releases child and index, restart requires a fresh index', async t => {
  const ranker = new NativeRanker({ idleMs: 25 });
  t.after(() => ranker.close());
  const request = () => ranker.score(['tactile', 'servo'], 'TACTILE', []);
  const result = await request();
  assert.ok(result[0] > 0 && result[1] === 0);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(ranker.child, null);
  assert.equal(ranker.indexed, null);
  assert.deepEqual(await request(), result);
  ranker.close();
  await assert.rejects(request(), /unavailable/);
});

test('Cordis async assembly caches a turn and invalidates it on the next user message', async t => {
  const { apply } = await import('../../dsh/host.mjs');
  const engine = await fixture(t, { rustRank: false });
  const events = {}, tools = {};
  let section, dispose;
  const agent = { id: 'local', ctx: { inject: (_, cb) => cb({
    on: (k,f) => { events[k] = f; }, systemPrompt: { section: s => { section = s; } }
  }) } };
  const ctx = {
    agents: { list: () => [agent] },
    on: (k, f) => { events[k] = f; }, inject: (_, cb) => cb(ctx),
    effect: f => { const d = f(); if (typeof d === 'function') dispose = d; },
    tools: { register: tool => { tools[tool.name] = tool; } },
    webServer: { register() {} }, get: () => null,
  };
  engine.store.updateNode('b', { triggerCondition: 'kinematic' });
  apply(ctx, { dataDir: engine.store.dir, reviewTopK: 2, rustRank: true, criterionFirst: true });
  const send = text => events['session/event'](agent, {
    type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] }
  });
  const assemble = async () => {
    const assembly = { sections: [{ name: section.name, text: section.text() }] };
    await events['system-prompt/assemble']({}, { scope: agent }, async () => assembly);
    return assembly.sections[0].text;
  };
  const orig = NativeRanker.prototype.score;
  let scored = 0;
  NativeRanker.prototype.score = function(...args) { scored++; return orig.apply(this, args); };
  try {
    send('kinematic');
    const [first, second] = await Promise.all([assemble(), assemble()]);
    assert.match(first, /sim to real/);
    assert.doesNotMatch(first, /Kinematic comparison/);
    assert.doesNotMatch(first, /机密/);
    assert.equal(first, second);
    assert.equal(scored, 1);
    send('calibration');
    assert.match(await assemble(), /Calibration 123/);
    assert.equal(scored, 2);
    assert.equal((await tools.advisor_recall.execute({ query: '鱼' })).cards[1].criterion.id, 'e');
    assert.equal(scored, 3);
    NativeRanker.prototype.score = () => Promise.reject(Error('worker stopped'));
    send('kinematic');
    assert.equal(await assemble(), first);
  } finally {
    NativeRanker.prototype.score = orig;
    await dispose();
  }
});
