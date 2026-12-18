'use strict';
const assert = require('node:assert/strict');
const { verifySpans } = require('../src/mentor_spans');
const row = (anchor, quote) => ({ anchor, quote });
const verify = (manuscript, rows) => verifySpans(manuscript, rows, { rust: false });

describe('Edition 14 cross-block mentor evidence', () => {
  it('returns only the exact original range with all references in order', () => {
    const manuscript = {
      'p4#10': 'sured\tforce   was',
      'p4#11': '−12.5 mN. Following material',
      'p4#9': '🏫 Prefix: the mea-\r\n'
    };
    const quote = 'the measured force was −12.5 mN.';
    const exact = 'the mea-\r\n\nsured\tforce   was\n−12.5 mN.';
    const hit = { anchor: 'p4#9', quote: exact, refs: ['p4#9', 'p4#10', 'p4#11'] };
    assert.deepEqual(verify(manuscript, [
      row('p4#11', '−12.5 mN'), row('p4#9', quote), row('p4#9', 'missing'), row('p4#9', exact)
    ]), [
      { anchor: 'p4#11', quote: '−12.5 mN', refs: ['p4#11'] }, hit, null, hit
    ]);
  });

  it('allows line-end word joins but preserves internal hyphens and punctuation', () => {
    const source = { 'p2#0': 'closed-\nloop (two-step): 25 %' };
    for (const quote of ['closed-loop', 'closed- loop', 'closedloop']) {
      assert.equal(verify(source, [row('p2#0', quote)])[0].quote, 'closed-\nloop');
    }
    for (const quote of ['twostep', 'two-step: 25 %', 'two-step): 25%', 'Closed-loop', '-loop']) {
      assert.deepEqual(verify(source, [row('p2#0', quote)]), [null]);
    }
  });

  it('rejects a missing, blank, inherited or intervening block, wrong anchor and page change', () => {
    for (const middle of [undefined, null, '', ' \t\n', 'except under load']) {
      const source = Object.create({ 'p1#1': 'concealed' });
      Object.assign(source, { 'p1#0': 'start', 'p1#2': 'end', 'p2#0': 'next' });
      if (middle !== undefined) source['p1#1'] = middle;
      const rows = [row('p1#0', 'start end'), row('p1#0', 'end'), row('p1#2', 'end next'),
        row('p1#0', 'start concealed end'), row('p1#1', 'concealed'), row('p1#3', 'end'),
        row('p1#02', 'end'), row('p1#2', '   '), null, {}, row('p2#0', 123)];
      assert.deepEqual(verify(source, rows), rows.map(() => null));
    }
  });

  it('cannot drop a sign, lose decimals, shorten units or join numbers at a line break', () => {
    const source = { 'p2#0': 'range 5-', 'p2#1': '10 N to −', 'p2#2': '12.50 mN at 0.2 m/s' };
    const rows = [row('p2#0', 'range 510 N'), row('p2#0', 'range 5-10 N'),
      row('p2#2', '12.50 mN'), row('p2#2', '2.50 mN'), row('p2#2', '50 mN'),
      row('p2#1', '− 12.5 mN'), row('p2#1', '− 12.50 m'), row('p2#1', '− 12.50 N'),
      row('p2#2', '0.2 m'), row('p2#2', '0'), row('p2#2', '0.'), row('p2#2', '.2 m/s'), row('p2#2', '2 m/s')];
    assert.deepEqual(verify(source, rows), rows.map(() => null));
    assert.deepEqual(verify(source, [row('p2#2', '12.50 mN')]), [null]);
    assert.equal(verify(source, [row('p2#1', '− 12.50 mN')])[0].quote, '−\n12.50 mN');
  });

  it('keeps long, multi-block evidence without character or block limits', () => {
    const blocks = Array.from({ length: 120 }, (_, i) => ['p6#' + i, '测试🦾'.repeat(50) + i + '.']);
    const source = Object.fromEntries(blocks);
    const quote = Object.values(source).join(' ');
    assert.deepEqual(verify(source, [row('p6#0', quote)]), [{
      anchor: 'p6#0', quote: Object.values(source).join('\n'), refs: Object.keys(source)
    }]);
  });
});
