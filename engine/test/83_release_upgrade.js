'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const {DEMO_TITLES} = require('../src/review_workspace');
const {reviewManuscript} = require('../src/global_review');

function setup(home, ...args) {
  return spawnSync(process.execPath, [path.resolve(__dirname, '../../bin/setup-advisor.mjs'), ...args], {
    encoding: 'utf8',
    env: {...process.env, DSH_HOME:home, CI:'false', ADVISOR_SKIP_POSTINSTALL:'0'}
  });
}
describe('Edition 14 release upgrade', () => {
  it('does not filter an existing annotated workspace on postinstall', () => {
    const home = tmpDir('upgrade');
    const file = path.join(home, 'advisor-memory/workspace/papers.json');
    fs.mkdirSync(path.dirname(file), {recursive:true});
    const before = JSON.stringify([{title:DEMO_TITLES[0], annotations:[{text:'Keep this note.'}]}]);
    fs.writeFileSync(file, before);
    const result = setup(home, '--postinstall');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  });
  it('guards pending proposal-only archives during setup', () => {
    const home = tmpDir('proposals');
    const dir = path.join(home, 'advisor-memory');
    fs.mkdirSync(dir);
    const file = path.join(dir, 'proposals.jsonl');
    const data = '{"id":"pending"}\n';
    fs.writeFileSync(file, data);
    for (const args of [['--empty'], ['--pack','robotics-embodied-ai']]) {
      const result = setup(home,...args);
      assert.notEqual(result.status,0);
      assert.match(result.stderr,/proposals\.jsonl/);
      assert.equal(fs.readFileSync(file,'utf8'),data);
    }
  });
  it('retries a truncated discovery without trimming the manuscript and fails closed', async () => {
    const pages = [{pageNumber:1,textBlocks:[{text:'Untouched sample.'}]}];
    for (const code of ['length', 'max-tokens', 'unavailable']) {
      const seen = [];
      const call = async ({prompt}) => {
        seen.push(prompt);
        throw Object.assign(Error(code),{code});
      };
      await assert.rejects(reviewManuscript(pages,[],call), error=>error.code===code);
      assert.equal(seen.length, code==='unavailable'?1:3);
      assert.equal(new Set(seen).size,1);
      assert.match(seen[0],/Untouched sample/);
    }
  });
  it('enables sparse retries only for manuscript review through DSH', async () => {
    const {makeIngestLlmCaller} = await import('../../dsh/host.mjs');
    const ctx={get:()=>null};
    assert.equal(makeIngestLlmCaller(ctx,{}).recoverSparseDecisions,false);
    assert.equal(makeIngestLlmCaller(ctx,{}, {manuscriptReview:true}).forReview().recoverSparseDecisions,true);
  });
});
