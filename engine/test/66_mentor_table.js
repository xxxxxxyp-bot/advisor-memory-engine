'use strict';

const assert = require('node:assert/strict');
const { auditTableClaims, referencedTables } = require('../src/mentor_table');

const first = 'Detected at 15 ms (%, 90% CI) ↑', second = 'Detected at 8 ms (%) ↑';
const correct = 'Table 4.3 shows 78% (68–88) detected at 15 ms for the Optical probe and 41% at 8 ms.';
const swapped = "Table 4.3 lists 'Detected at 15 ms' next to 31% and 'Detected at 8 ms' next to 78% for the Optical probe, but the introduction says 78% at 15 ms.";
function fixture() {
  const b = (text, x, y, w, h = 1) => ({ text, x, y, w, h });
  const pages = [{ pageNumber: 7, textBlocks: [
    b('Table 4.3 Detection success', 0, 1, 30),
    b('Criterion\nOptical\nprobe', 0, 3, 18, 2), b('Capacitive sensor', 20, 3, 8),
    b(first, 0, 6, 8),
    b('31\n(11–51)\nDetected at 8 ms\n(%) ↑', 0, 6, 25, 4),
    b('78\n(68–88)', 10, 6, 7, 2), b('41\n12', 10, 8, 13)
  ] }];
  const tables = [{ page: 7, table_id: 'Table 4.3',
    headers: ['Criterion', 'Capacitive sensor', 'Optical probe'], // transcript order deliberately inverted
    rows: [
      { Criterion: first, 'Optical probe': '78.00\n(68–88)', 'Capacitive sensor': '31 (11–51)' },
      { Criterion: second, 'Optical probe': 41, 'Capacitive sensor': 12 }
    ] }];
  return { pages, tables, comments: [correct, { comment: swapped }], rust: false };
}

function suite(rust, it) {
  const run = f => auditTableClaims({ ...f, rust });
  it('joins the named column by geometry, including side-by-side numbers and split labels', () => {
    const f = fixture();
    const before = structuredClone(f);
    const [match, conflict] = run(f);
    assert.deepEqual(f, before);
    assert.equal(match.status, 'consistent');
    assert.equal(conflict.status, 'contradicted');
    assert.deepEqual(conflict.cells.map(c =>
      [c.row, c.column, c.claim, c.value, c.sourceRef, c.headerRef, c.rowRef]), [
      [first, 'Optical probe', '31%', '78%', 'p7#5', 'p7#1', 'p7#3'],
      [second, 'Optical probe', '78%', '41%', 'p7#6', 'p7#1', 'p7#4']
    ]);
    const { page, ...data } = f.tables[0];
    const text = '\x60\x60\x60json\n' + JSON.stringify(data) + '\n\x60\x60\x60';
    assert.deepEqual(run({ ...f, tables: [{ page, text }] }), [match, conflict]);
  });
  it('supports a different physical column order, decimal forms and mixed premises', () => {
    const f = fixture(), b = f.pages[0].textBlocks;
    b[1].text = 'Criterion\nCapacitive sensor';
    b[2].text = 'Optical probe';
    b[5].x = 20;
    b[6].text = '12\n41';
    f.comments = [correct.replace('15 ms', '15.00 ms'), swapped.replace('31%', '78%'),
      { text: 'Tab. 4.3 reports 12% detected at 8 ms for the Capacitive sensor.' }];
    const [match, mixed, other] = run(f);
    assert.equal(match.status, 'consistent');
    assert.deepEqual(mixed.cells.map(c => c.status), ['consistent', 'contradicted']);
    assert.equal(other.status, 'consistent');
  });
  it('leaves ambiguous, conditional, negative, wrong-unit and denominator questions open', () => {
    const f = fixture();
    f.comments = [null, 'What is the sample count behind the percentages in Table 4.3?',
      correct.replace('Optical probe', 'Optical'), correct.replace('Optical probe', 'Capacitive sensor or Optical probe'),
      correct.replace('15 ms', '15 s'), correct.replace('8 ms', '8 MS'), correct.replace('8 ms', '8.1 ms'),
      correct.replace('shows', 'does not show'), correct.replace('78%', 'less than 78%'),
      correct.replace('8 ms.', '8 ms?'), 'If ' + correct, correct.replace('78%', '-78%'),
      correct.replace('41%', '41'), correct + ' Compare Table 4.4.', correct.replace('8 ms', '15 ms'),
      correct.replace('detected', 'classified'), correct.replace('78%', '18%–78%')];
    for (const result of run(f)) assert.deepEqual(result, { status: 'unknown', cells: [] });
    assert.deepEqual(referencedTables('Tab. 4.3 and Table 4.3, 表 5, Table 50'), ['Table 4.3', 'Table 5', 'Table 50']);
  });
  it('requires independent agreement, unique geometry, matching page and complete evidence', () => {
    for (const change of [
      (t, b) => { b[5].text = '31'; },
      t => { t.rows[0]['Optical probe'] = '31'; },
      t => { t.rows[1]['Optical probe'] = null; },
      t => { t.rows[1]['Optical probe'] = [41]; },
      t => { t.rows.push({ ...t.rows[0] }); },
      t => { t.headers[1] = t.headers[2]; },
      t => { t.page = 6; },
      (t, b) => { b[0].text = 'Table 4.30'; },
      (t, b) => { b[2].text = 'Different sensor'; },
      (t, b) => { b[5].x = 21; },
      (t, b) => { b[5].y = 9; },
      (t, b) => { delete b[5].w; },
      (t, b) => { b.push({ ...b[5] }); },
      (t, b) => { b[6].text = '41'; },
      (t, b) => { b[6].text = '12\n41'; },
      (t, b) => { b[6].text = '41\n19'; },
      (t, b) => { b[6].h = 2; },
      (t, b) => { b[3].text = first.replace('ms', 's'); }
    ]) {
      const f = fixture();
      change(f.tables[0], f.pages[0].textBlocks);
      for (const result of run(f)) assert.equal(result.status, 'unknown', String(change));
    }
    for (const tables of [[], fixture().tables.concat(fixture().tables), [{ text: 'invalid JSON', page: 7 }]]) {
      assert.equal(run({ ...fixture(), tables })[0].status, 'unknown');
    }
  });
}

if (typeof global.describe === 'function') {
  describe('Edition 14 percentage premise audit', () => suite(false, it));
}

module.exports = { suite, fixture };
