'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const child = require('node:child_process');
const { searchEvidence } = require('../src/mentor_search');

test('Rust and JS return the same stable retrieval batch using only opaque term IDs', t => {
  const visible = Object.fromEntries(Array.from({ length: 125 }, (_, i) =>
    ['p1#' + i, 'PRIVATE MANUSCRIPT study of stiffness and vibration.']));
  Object.assign(visible, { 'p5#0': 'Measured −0.625', 'p5#1': 'mN at an increased rate.',
    'p6#0': 'Certain dynamic fric-', 'p6#1': 'tion sources.', 'p8#0': 'Real-world evaluation.' });
  const rows = ['−0.625 mN', '摩擦', '真机', 'stiffness', 'Report study results.'].map(comment =>
    ({ anchor: 'p1#0', refs: ['p1#2'], comment, purpose: 'PRIVATE PURPOSE', reason: 'PRIVATE REMARK' }));
  const mock = t.mock.method(child, 'spawnSync');
  const rust = searchEvidence(visible, rows, { rust: 'required' });
  assert.deepEqual(rust, searchEvidence(visible, rows, { rust: false }));
  assert.deepEqual(rust.map(h => h.refs.length), [4, 4, 3, 2, 2]);
  assert.equal(mock.mock.callCount(), 1);
  const [, argv, options] = mock.mock.calls[0].arguments;
  assert.deepEqual(argv, []);
  assert.deepEqual(options.env, {});
  assert.doesNotMatch(options.input, /PRIVATE|MANUSCRIPT|mN|摩擦|p1#|stiffness/);
  assert.equal(JSON.parse(options.input).rows.length, rows.length);
});

test('worker failure and stale or nonmatching addresses trigger fallback or the required error', t => {
  const visible = { 'p2#0': 'Prior setup.', 'p2#1': 'Estimated torque.', 'p2#2': 'Unrelated.' };
  const rows = [{ anchor: 'p2#0', comment: 'torque' }];
  const mock = t.mock.method(child, 'spawnSync');
  for (const result of [
    { status: 1 }, { status: 0, stdout: '{}' },
    { status: 0, stdout: '{"v":1,"hits":[[9]]}' },
    { status: 0, stdout: '{"v":1,"hits":[[2]]}' },
    { status: 0, stdout: '{"v":1,"hits":[[1,1]]}' }
  ]) {
    mock.mock.mockImplementation(() => result);
    assert.deepEqual(searchEvidence(visible, rows), [{ refs: ['p2#0', 'p2#1'] }]);
    assert.throws(() => searchEvidence(visible, rows, { rust: 'required' }), /mentor_search_unavailable/);
  }
});
