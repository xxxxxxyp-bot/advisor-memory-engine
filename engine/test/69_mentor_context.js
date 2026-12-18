'use strict';
const assert = require('node:assert/strict');
const { verifySpans } = require('../src/mentor_spans');
const { expandContexts } = require('../src/mentor_context');

function expand(visible, ...rows) {
  const spans = verifySpans(visible, rows.map(([anchor, quote]) => ({ anchor, quote })), { rust: false });
  assert.ok(spans.every(Boolean));
  const saved = structuredClone(spans);
  const result = expandContexts(visible, spans, { rust: false });
  assert.deepEqual(spans, saved);
  return result;
}

describe('Edition 14 contiguous reading context', () => {
  it('fills both sentence edges without changing source spelling, spacing or adjacent claims', () => {
    const src = { 'p4#10': 'rate at 2.5 mN. Next experiment.', 'p4#8': 'Earlier point. According to Fig. 2.3,',
      'p4#9': 'the mea-\r\nsured\tforce follows the', 'p5#0': 'Separate result.' };
    const [context] = expand(src, ['p4#9', 'measured force follows']);
    assert.deepEqual(context, { refs: ['p4#8', 'p4#9', 'p4#10'],
      quote: 'According to Fig. 2.3,\nthe mea-\r\nsured\tforce follows the\nrate at 2.5 mN.' });
  });

  it('attaches the immediately adjacent explanation and stops before independent findings', () => {
    const src = { 'p2#0': 'Prior discussion. A test used a fixed gain. In this setup, the',
      'p2#1': 'arm remained steady. A new trial employed another actuator.' };
    const context = { refs: ['p2#0', 'p2#1'],
      quote: 'A test used a fixed gain. In this setup, the\narm remained steady.' };
    assert.deepEqual(expand(src, ['p2#0', 'A test used a fixed gain.'],
      ['p2#0', 'In this setup, the arm remained steady.'], ['p2#1', 'A new trial employed another actuator.']),
    [context, context, null]);
  });

  it('preserves abbreviations, decimals at wraps, CJK stops, quoted text and Unicode offsets', () => {
    const src = { 'p3#0': '🦾 Prior. A. Li et al. reported 0.', 'p3#1': '25 ms in Eq. 5. Another result.',
      'p3#2': '前文。作者写道“指标为 0.9。”其中方差很小。其他工作。' };
    assert.deepEqual(expand(src, ['p3#2', '指标为'], ['p3#1', '25 ms']), [
      { refs: ['p3#2'], quote: '作者写道“指标为 0.9。”其中方差很小。' },
      { refs: ['p3#0', 'p3#1'], quote: 'A. Li et al. reported 0.\n25 ms in Eq. 5.' }
    ]);
  });

  it('does not cross a hidden block, title, paragraph break or page, or return a partial sentence', () => {
    for (const middle of [undefined, null, '  ', 'Experimental setup', '2.1 Materials', '第六章 讨论',
      'Robot Mechanics', '引言', 'end\n\nNew section']) {
      const src = { 'p1#0': 'The sensor records', 'p1#2': 'its ambient temperature.', 'p2#0': 'New run.' };
      if (middle !== undefined) src['p1#1'] = middle;
      assert.deepEqual(expand(src, ['p1#0', 'sensor'], ['p1#2', 'ambient']), [null, null]);
    }
    assert.deepEqual(expand({ 'p1#0': 'The value is', 'p2#0': 'measured in N.' },
      ['p1#0', 'value'], ['p2#0', 'measured']), [null, null]);
  });

  it('rejects ambiguous, invented or reordered bindings without changing batch positions', () => {
    const src = { 'p2#0': 'One repeated claim. Another repeated claim.', 'p2#1': 'Monitors were',
      'p2#2': 'operational.', 'p3#0': 'operational.' };
    const valid = { anchor: 'p2#1', refs: ['p2#1'], quote: 'Monitors' };
    const rows = [null, { anchor: 'p2#0', refs: ['p2#0'], quote: 'repeated claim' },
      { ...valid, quote: 'Monitorz' }, { ...valid, refs: ['p2#2', 'p2#1'] }, valid,
      { ...valid, refs: ['p2#1', 'p3#0'], quote: 'were\noperational.' }, { ...valid, refs: ['p2#1', 'p2#2'] }];
    assert.deepEqual(expandContexts(src, rows, { rust: false }), [
      null, null, null, null, { refs: ['p2#1', 'p2#2'], quote: 'Monitors were\noperational.' }, null, null
    ]);
  });

  it('keeps the complete long sentence regardless of text or block count', () => {
    const src = Object.fromEntries(Array.from({ length: 160 }, (_, i) =>
      ['p7#' + i, '连续原文'.repeat(100) + i + (i === 159 ? '。' : '，')]));
    assert.deepEqual(expand(src, ['p7#71', '原文71']), [
      { refs: Object.keys(src), quote: Object.values(src).join('\n') }
    ]);
  });
});
