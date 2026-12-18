'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { auditTableClaims } = require('../src/mentor_table');
const { suite, fixture } = require('./66_mentor_table');

suite('required', test);
test('worker receives only geometry, measures and decimals and JS recovers from worker failure', t => {
  const mock = t.mock.method(childProcess, 'spawnSync', () => ({ status: 1 }));
  const f = fixture();
  f.comments[0] += ' PRIVATE full manuscript commentary.';
  assert.deepEqual(auditTableClaims({ ...f, rust: true }), auditTableClaims(f));
  assert.throws(() => auditTableClaims({ ...f, rust: 'required' }), /mentor_table_unavailable/);
  assert.equal(mock.mock.callCount(), 2);
  for (const { arguments: [, args, opts] } of mock.mock.calls) {
    assert.deepEqual(args, []);
    assert.deepEqual(opts.env, {});
    assert.doesNotMatch(opts.input, /Optical probe|PRIVATE|sensor|Table 4/);
  }
});
test('stale worker cannot turn a matching cell into a disputed one', t => {
  const f = fixture();
  f.comments = [f.comments[0]];
  const hits = [[{ row: 0, observation: 0, matches: false }, { row: 1, observation: 1, matches: true }]];
  t.mock.method(childProcess, 'spawnSync', () => ({ status: 0, stdout: JSON.stringify({ v: 1, hits }) }));
  assert.equal(auditTableClaims({ ...f, rust: true })[0].status, 'consistent');
  assert.throws(() => auditTableClaims({ ...f, rust: 'required' }), /mentor_table_unavailable/);
});
