'use strict';
const assert = require('node:assert/strict');
const { searchEvidence } = require('../src/mentor_search');

const query = (visible, ...rows) => searchEvidence(visible, rows, { rust: false }).map(r => r.refs);

describe('Edition 14 question-specific manuscript retrieval', () => {
  it('keeps only visible, well-formed anchor and explicit citations, even for an empty query', () => {
    const visible = Object.assign(Object.create({ 'p1#5': 'Private item' }), {
      'p1#0': 'First page.', 'p9#3': 'Last page.', 'p1#1': ' ', 'p0#3': 'Invisible', secret: 'Other text'
    });
    const original = { anchor: 'p9#3', refs: ['p1#0', 'p9#3', 'p1#0', 'p1#5', 'p1#1', 'p0#3', 'secret'] };
    assert.deepEqual(query(visible, original, null, { anchor: 'missing', refs: ['p1#0'] }),
      [['p9#3', 'p1#0'], [], ['p1#0']]);
    assert.deepEqual(query({}, original), [[]]);
    assert.deepEqual(query(visible), []);
  });

  it('distinguishes signed decimal quantities, compound units and variable names', () => {
    const visible = {
      'p1#0': 'Introductory material.', 'p1#1': 'Applied load −0.25 N.', 'p1#2': 'Applied load 0.25 N.',
      'p1#3': 'Applied load −0.25 mN.', 'p1#4': 'The rate was 10 m/s².', 'p1#5': 'The rate was 10 m/s.',
      'p2#0': 'Variable K_p changed.', 'p2#1': 'Variable K_d changed.', 'p2#2': 'Angular rate ω_r.'
    };
    const rows = ['−0.250 newtons', '10 m/s^2', 'K_p', 'ω_r'].map(comment => ({ anchor: 'p1#0', comment }));
    assert.deepEqual(query(visible, ...rows), [
      ['p1#0', 'p1#1'], ['p1#0', 'p1#4'], ['p1#0', 'p2#0'], ['p1#0', 'p2#2']
    ]);
  });

  it('finds bilingual synonyms and phrases assembled only from consecutive same-page blocks', () => {
    const visible = {
      'p1#2': 'ity estimates.', 'p1#1': 'Computed veloc-', 'p1#4': 'Another veloc-', 'p1#6': 'ity reference.',
      'p2#0': 'The physical platform was calibrated.', 'p2#1': 'Measurements from a rotary',
      'p2#2': 'encoder matched the reference.', 'p2#3': 'Separate attribute: rotary.',
      'p2#4': 'Another veloc-', 'p3#0': 'ity values.'
    };
    const [speed, hardware, phrase] = query(visible,
      { comment: '请说明速度' }, { comment: '真机标定' }, { comment: 'rotary encoder' });
    assert.deepEqual(speed.sort(), ['p1#1', 'p1#2']);
    assert.deepEqual(hardware, ['p2#0']);
    assert.deepEqual(phrase.sort(), ['p2#1', 'p2#2']);
  });

  it('avoids expanding generic terms and ranks each question independently', () => {
    const src = Object.fromEntries(Array.from({ length: 180 }, (_, i) =>
      ['p1#' + i, 'The system and the robot perform a routine measurement.']));
    src['p4#2'] = 'The thermal drift was calibrated with a reference probe.';
    src['p6#0'] = 'The holdout objects were selected by a disjoint partition.';
    const base = { anchor: 'p1#7', refs: ['p1#15'], quote: src['p1#7'] };
    const first = { ...base, comment: 'Explain thermal drift.' };
    const second = { ...base, purpose: 'data-split', comment: 'Specify the holdout partition.' };
    const batch = query(src, first, second, { ...base, comment: 'Report results for this experiment.' });
    assert.deepEqual(batch, [['p1#7', 'p1#15', 'p4#2'], ['p1#7', 'p1#15', 'p6#0'], ['p1#7', 'p1#15']]);
    assert.deepEqual(query(src, second, first), [batch[1], batch[0]]);
  });

  it('does not truncate a long question, a late term or ties in a large document', () => {
    const refs = Array.from({ length: 350 }, (_, i) => 'p5#' + i);
    const visible = Object.fromEntries(refs.slice().reverse().map(k => [k, 'Observed τ_m.']));
    const [actual] = query(visible, { comment: 'Please report '.repeat(5000) + 'τ_m' });
    assert.deepEqual(actual, refs);
  });
});
