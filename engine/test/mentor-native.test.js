'use strict';
// npm run test:rust runs each fixture against both projections.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { projectMemory } = require('../src/mentor_projection');

const scope = { mentorId: '导师🏫', projectId: '机械臂' };
const revision = { ...scope, paperId: 'a3', lineageId: 'a', ancestors: ['a1', 'a2'], stage: 'revision' };
const draft = { ...scope, paperId: 'b1', lineageId: 'b', stage: 'draft' };
const correction = (id, attrs) => ({ ...scope, id, type: 'correction', paperId: 'a1',
  lineageId: 'a', issueId: 'issue-' + id, outcome: 'open', ...attrs });
const proposal = (id, attrs) => ({ ...scope, id, type: 'proposal', sourceId: 'c',
  task: 'writing', stage: 'draft', ...attrs });
const decide = (id, targetId, type = 'approve', attrs) => ({ ...scope, id, targetId, type, ...attrs });

function check(events, query, followups = [], preferences = []) {
  for (const rust of ['required', false]) {
    assert.deepEqual(projectMemory(events, query, { rust }), { followups, preferences });
  }
}

test('only open issues of explicit ancestors survive, with branch-specific resolution', () => {
  const events = [
    correction('接口'), correction('引言', { allowModel: true }), correction('依据', { paperId: 'a2' }),
    correction('未处理', { outcome: 'unknown' }), correction('本次不补实验', { outcome: 'dismissed' }),
    correction('已解决', { outcome: 'resolved' }), correction('本稿', { paperId: 'a3' }),
    correction('另一分支', { paperId: 'a2x' }), correction('错谱系', { lineageId: 'b' }),
    decide('r1', '接口', 'resolve', { paperId: 'a2', lineageId: 'a' }),
    decide('r2', '引言', 'resolve', { paperId: 'a2x', lineageId: 'a' }),
    decide('r3', '引言', 'resolve', { paperId: 'a3', lineageId: 'b' })
  ];
  check(events, revision, ['引言', '依据']);
  check(events, { ...revision, forModel: true }, ['引言']);
  check(events, { ...revision, ancestors: [] });
  check(events.concat(decide('r4', '引言', 'resolve', { paperId: 'a3', lineageId: 'a' })),
    revision, ['依据']);
});

test('permission, stage and task are independent of source text consent and approval order', () => {
  const events = [correction('c'), proposal('w'), proposal('s', { task: 'science', stage: '*' }),
    proposal('invalid', { task: 'other' }), proposal('unknown', { sourceId: 'missing' }),
    proposal('pending'), proposal('local'), decide('a1', 's', 'approve', { allowModel: true }),
    decide('a2', 'w', 'approve', { allowModel: true }), decide('a3', 'local'),
    decide('a4', 'invalid'), decide('a5', 'unknown')];
  check(events, draft, [], ['w', 's', 'local']);
  check(events, { ...draft, forModel: true }, [], ['w', 's']);
  check(events, { ...draft, stage: 'revision' }, [], ['s']);
  check(events, { ...draft, stage: '' });
  check(events, revision, ['c']);
});

test('ordered decisions cannot refer forward, override a refusal or re-enable withdrawn consent', () => {
  const events = [proposal('beforeSource'), correction('c'), decide('a0', 'beforeSource'),
    decide('a1', 'late'), proposal('late'), proposal('no'), proposal('yes'), proposal('local'),
    decide('r', 'no', 'reject'), decide('a2', 'no'), decide('a3', 'yes', 'approve', { allowModel: true }),
    decide('r2', 'yes', 'reject'), decide('a4', 'local'), decide('a5', 'local', 'approve', { allowModel: true })];
  check(events, draft, [], ['yes', 'local']);
  check(events, { ...draft, forModel: true }, [], ['yes']);
  events.push(decide('x', 'yes', 'revoke'), decide('a6', 'yes', 'approve', { allowModel: true }));
  check(events, draft, [], ['local']);
  check(events, { ...draft, forModel: true });
});

test('missing identity and foreign events cannot resolve, authorize or revoke in this scope', () => {
  const events = [correction('c'), proposal('ok'), decide('a', 'ok'),
    correction('c', { mentorId: 'someone else', outcome: 'dismissed' }),
    decide('x', 'ok', 'revoke', { projectId: 'wrong' }), proposal('pending'),
    decide('fake', 'pending', 'approve', { mentorId: 'other' }),
    decide('r', 'c', 'resolve', { paperId: 'a3', lineageId: 'a', projectId: 'wrong' })];
  check(events, revision, ['c']);
  check(events, draft, [], ['ok']);
  for (const key of ['mentorId', 'projectId', 'paperId', 'lineageId']) check(events, { ...draft, [key]: '' });
  check(events, { ...draft, projectId: 'wrong' });
  check(events, { ...draft, mentorId: 'other' });
});

test('duplicate imports count once and conflicting event bodies fail closed', () => {
  const events = [correction('c'), proposal('ok'), decide('a', 'ok')];
  check([...events, ...structuredClone(events)], draft, [], ['ok']);
  for (const rust of ['required', false]) {
    assert.throws(() => projectMemory([...events, correction('c', { text: 'changed' })],
      draft, { rust }), /mentor_event_conflict/);
  }
});

test('worker sees only scoped metadata, and JS replays revocations if the worker fails', t => {
  const events = [correction('c', { text: 'SECRET', manuscriptExcerpt: 'SECRET' }),
    correction('FOREIGN', { projectId: 'private' }), proposal('ok', { trigger: 'SECRET' }),
    decide('a', 'ok'), proposal('old'), decide('b', 'old'), decide('r', 'old', 'revoke')];
  const mock = t.mock.method(childProcess, 'spawnSync', () => ({
    status: 0, stdout: '{"v":1,"preferences":["ok","old"],"followups":[]}'
  }));
  const query = { ...draft, title: 'SECRET' };
  assert.deepEqual(projectMemory(events, query, { rust: true }), { followups: [], preferences: ['ok'] });
  assert.throws(() => projectMemory(events, query, { rust: 'required' }), /mentor_projection_unavailable/);
  assert.equal(mock.mock.callCount(), 2);
  for (const call of mock.mock.calls) {
    const [, argv, options] = call.arguments;
    assert.deepEqual(argv, []);
    assert.deepEqual(options.env, {});
    assert.doesNotMatch(options.input, /SECRET|FOREIGN/);
  }
});

const { verifySpans } = require('../src/mentor_spans');

test('one batch of anchored ranges matches JS across Unicode, signs, gaps and ambiguous layout', t => {
  const input = {
    'p1#0': '🔬 actual three-\nfingered mea-', 'p1#1': 'surement was −0.50 N.',
    'p1#3': 'hidden gap', 'p2#0': 'unrelated manuscript page'
  };
  const queries = [
    { anchor: 'p1#1', quote: '0.50 N' }, { anchor: 'p1#0', quote: 'measurement was −0.50 N.' },
    { anchor: 'p1#0', quote: 'three-fingered measurement', private: 'unused journal' },
    { anchor: 'p1#1', quote: '−0.50 N.' }, { anchor: 'p1#0', quote: '−0.50 N.' },
    { anchor: 'p1#0', quote: 'threefingered' }, { anchor: 'p1#3', quote: 'gap' },
    { anchor: 'p1#1', quote: 'N. hidden gap' }, { anchor: 'p1#4', quote: 'gap' }
  ];
  const mock = t.mock.method(childProcess, 'spawnSync');
  const native = verifySpans(input, queries, { rust: 'required' });
  assert.deepEqual(native, verifySpans(input, queries, { rust: false }));
  assert.deepEqual(native.map(Boolean), [false, true, true, true, false, true, true, false, false]);
  assert.equal(mock.mock.callCount(), 1);
  const [, argv, options] = mock.mock.calls[0].arguments;
  assert.deepEqual(argv, []);
  assert.deepEqual(options.env, {});
  assert.doesNotMatch(options.input, /unused journal|unrelated manuscript page/);
  assert.deepEqual(JSON.parse(options.input).runs,
    [[input['p1#0'], input['p1#1']], [input['p1#3']]]);
});

test('invalid worker output cannot invent a source excerpt or skip a missing block', t => {
  const source = { 'p1#0': 'no effect', 'p1#2': 'effect' };
  const rows = [{ anchor: 'p1#0', quote: 'effect' }];
  const mock = t.mock.method(childProcess, 'spawnSync');
  for (const result of [
    { status: 1 }, { status: 0, stdout: '{}' },
    { status: 0, stdout: '{"v":1,"matches":[{"last":2,"start":0,"end":6}]}' },
    { status: 0, stdout: '{"v":1,"matches":[{"last":0,"start":0,"end":2}]}' }
  ]) {
    mock.mock.mockImplementation(() => result);
    assert.deepEqual(verifySpans(source, rows), verifySpans(source, rows, { rust: false }));
    assert.throws(() => verifySpans(source, rows, { rust: 'required' }), /mentor_spans_unavailable/);
  }
});
