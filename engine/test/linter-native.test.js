'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const child = require('node:child_process');
const { fixture, suite } = require('./76_paper_linter');
const { lintPaper } = require('../src/paper_linter');

suite('required', test);
suite(false, test);

test('native input contains only measurements, equality codes and flags', t => {
  const mock = t.mock.method(child, 'spawnSync');
  const pages = fixture();
  const native = lintPaper(pages, { minCaptionRatio: 0.72 }, { rust: 'required' });
  const js = lintPaper(pages, { minCaptionRatio: 0.72 }, { rust: false });
  assert.deepEqual({ ...native, backend: 'js' }, js);
  assert.equal(mock.mock.callCount(), 1);
  const [,args,options] = mock.mock.calls[0].arguments;
  assert.deepEqual(args, []);
  assert.deepEqual(options.env, {});
  assert.doesNotMatch(options.input, /Private passage|text1|img1|abababab|raster|vector|caption_box/);
  function verify(value) {
    if (value && typeof value === 'object') Object.values(value).forEach(verify);
    else assert.ok(Number.isSafeInteger(value) || typeof value === 'boolean');
  }
  verify(JSON.parse(options.input));
});

test('missing, corrupt or incomplete results fall back or fail explicitly', t => {
  const pages = fixture();
  const expected = lintPaper(pages, {}, { rust: false });
  const mock = t.mock.method(child, 'spawnSync');
  lintPaper(pages, {}, { rust: 'required' });
  const valid = JSON.parse(mock.mock.calls[0].result.stdout);
  const fake = JSON.parse(JSON.stringify(valid));
  fake.findings[1].observed = 1000;
  for (const broken of [{ status: 1 }, { status: 0, stdout: '{' },
    { status: 0, stdout: JSON.stringify({ ...valid, v: 0 }) },
    { status: 0, stdout: JSON.stringify({ v: 1, findings: valid.findings.slice(1) }) },
    { status: 0, stdout: JSON.stringify(fake) }]) {
    mock.mock.mockImplementation(() => broken);
    assert.throws(() => lintPaper(pages, {}, { rust: 'required' }), /unavailable/);
    assert.deepEqual(lintPaper(pages), expected);
  }
});

test('native protocol rejects unknown fields, invalid geometry and out-of-range values', t => {
  const mock = t.mock.method(child, 'spawnSync');
  lintPaper(fixture(), {}, { rust: 'required' });
  const [program,, options] = mock.mock.calls[0].arguments;
  const req = JSON.parse(options.input);
  const row = req.rows[0];
  for (const patch of [{ v: 2 }, { text: 'private' }, { rows: [{ ...row, kind: 9 }] },
    { rows: [{ ...row, width: -1 }] }, { rows: [{ ...row, rect: [2,1,0,2] }] },
    { policy: { ...req.policy, minFigureFontPt: -1 } }]) {
    const res = child.spawnSync(program, [], { ...options, input: JSON.stringify({ ...req, ...patch }) });
    assert.notEqual(res.status, 0);
    assert.equal(res.stdout, '');
  }
});
