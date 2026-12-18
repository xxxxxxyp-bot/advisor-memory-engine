'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { verifySpans } = require('../src/mentor_spans');
const { expandContexts } = require('../src/mentor_context');

test('Rust and JS agree on original UTF-16 offsets, incomplete evidence and explanatory neighbors', t => {
  const src = {
    'p3#0': '🦾 Introduction. A. Liu et al. measured 2.5 N in Fig. 3. In this condition, the sen-',
    'p3#1': 'sor saturated. A separate finding.', 'p3#2': 'Missing ending',
    'p3#4': 'OTHER FRAGMENT.', 'p4#0': '💡 前句。输出为 3.4。具体而言，单位为牛。下句。',
    'p5#0': 'OTHER PAGE.'
  };
  const rows = [['p3#0', '2.5 N'], ['p3#0', 'the sensor'], ['p4#0', '输出为'], ['p3#2', 'Missing'],
    ['p3#1', 'A separate finding.']].map(([anchor, quote]) => ({ anchor, quote }));
  const spans = verifySpans(src, rows, { rust: false });
  const mock = t.mock.method(childProcess, 'spawnSync');
  const result = expandContexts(src, spans, { rust: 'required' });
  assert.deepEqual(result, expandContexts(src, spans, { rust: false }));
  assert.deepEqual(result.map(Boolean), [true, true, true, false, false]);
  assert.equal(result[0].quote, 'A. Liu et al. measured 2.5 N in Fig. 3. In this condition, the sen-\nsor saturated.');
  assert.equal(result[2].quote, '输出为 3.4。具体而言，单位为牛。');
  assert.equal(mock.mock.callCount(), 1);
  const [, argv, options] = mock.mock.calls[0].arguments;
  assert.deepEqual(argv, []);
  assert.deepEqual(options.env, {});
  assert.doesNotMatch(options.input, /OTHER PAGE|OTHER FRAGMENT/);
  assert.equal(JSON.parse(options.input).runs.length, 2);
});

test('a stale or failed worker cannot substitute an unrelated passage', t => {
  const src = { 'p1#0': 'Unrelated. The load fell.' };
  const spans = [{ anchor: 'p1#0', refs: ['p1#0'], quote: 'load' }];
  const mock = t.mock.method(childProcess, 'spawnSync');
  for (const response of [
    { status: 1 }, { status: 0, stdout: '{}' },
    { status: 0, stdout: '{"v":1,"ranges":[{"start":0,"end":25}]}' }
  ]) {
    mock.mock.mockImplementation(() => response);
    assert.equal(expandContexts(src, spans)[0].quote, 'The load fell.');
    assert.throws(() => expandContexts(src, spans, { rust: 'required' }), /mentor_context_unavailable/);
  }
});
