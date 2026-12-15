import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build,prepare} from './build.mjs';
import {readLines,score,serialize} from './contrast.mjs';
import {inventory,joinDomains} from './inventory.mjs';
import {runtimeRows} from './runtime.mjs';

const suite=prepare();
test('covers existing parents and sources without importing personal judgments',()=>{
  assert.equal(suite.rows.length,40);
  assert.equal(suite.sources.length,13);
  assert.equal(new Set(suite.sources.map(r=>r.lineage)).size,11);
  assert.equal(suite.rows.filter(r=>/\p{Script=Han}/u.test(r.case.context)).length,20);
  for(const row of suite.rows){
    assert.ok(row.case.reason&&row.sourceIds.length);
    assert.equal(row.mentorVerified,undefined);
    assert.equal(row.verdict,undefined);
  }
});
test('blind packets never include a sibling, variant label, case rationale or solution key',()=>{
  for(const [i,rows] of suite.packets.entries()){
    assert.equal(rows.length,i<4?40:22);
    const groups=new Set();
    for(const row of rows){
      assert.deepEqual(Object.keys(row),['id','context','passage','criterion']);
      const k=suite.key.find(k=>k.id===row.id);
      assert.equal(k.packet,i+1);
      assert(!groups.has(k.group));
      groups.add(k.group);
    }
  }
  assert.equal(new Set(suite.key.map(k=>k.id)).size,204);
});
test('length controls reverse every strictly separated group, without modifying original material',()=>{
  for(const {case:c} of suite.rows){
    const separated=Math.min(c.repair.length,c.alternative.length)>Math.max(c.problem.length,c.cosmetic.length);
    assert.equal(!!c.verboseGap,separated);
    if(separated)assert(c.verboseGap.length>c.concisePass.length);
  }
});
test('invalid or missing responses cannot inflate the agreement score',()=>{
  const key=suite.main.key;
  const results=key.map(k=>({id:k.id,decision:k.expected,reason:'fixture'}));
  assert.equal(score(key,results).wholeGroupsAgree,40);
  for(const bad of [[...results,results[0]],results.slice(1),[{id:'unknown'}]])assert.throws(()=>score(key,bad));
  results[0].decision='UNSURE';
  const partial=score(key,results);
  assert.equal(partial.wholeGroupsAgree,39);
  assert.equal(partial.unsure,1);
  assert.equal(partial.agree,159);
});
test('resolves all linked pack IDs in their own namespace and preserves exception edges',()=>{
  const catalog=inventory();
  assert.deepEqual({...catalog.summary.relations},{TRIGGERS_BLOCK:167,SATISFIES_PASS:176,IGNORED_WHEN:147});
  assert.equal(catalog.summary.withBoth,148);
  assert.equal(catalog.summary.paperIdentifiers,409);
  const links=joinDomains(suite.rows,readLines(new URL('domain-links.jsonl',import.meta.url)),catalog);
  assert.equal(new Set(links.map(x=>x.pack)).size,7);
  assert.equal(new Set(links.map(x=>[x.id,x.pack,x.criterionId].join('/'))).size,links.length);
  assert.equal(links.length,21);
  assert.throws(()=>joinDomains(suite.rows,[{...links[0],pack:'unknown'}],catalog));
});
test('Edition 10 ships exactly the clean groups, complete contrasts and scoped links',()=>{
  const file=new URL('../../engine/data/writing-layers.jsonl',import.meta.url);
  const shipped=readLines(file),held=new Set(suite.flags.map(f=>f.id));
  const refs=readLines(new URL('domain-links.jsonl',import.meta.url));
  assert.equal(readFileSync(file,'utf8'),serialize(runtimeRows()));
  assert.deepEqual(shipped.map(r=>r.id),suite.rows.map(r=>r.id).filter(id=>!held.has(id)));
  assert.equal(shipped.length,32);
  assert.equal(shipped.flatMap(r=>r.links).length,20);
  let passages=0;
  for(const row of shipped){
    const {case:c,...rule}=suite.rows.find(r=>r.id===row.id);
    const {controlReason,...example}=c;
    const links=refs.filter(l=>l.id===row.id).map(({id,...link})=>link);
    assert.deepEqual(row,{...rule,links,example});
    for(const {variant} of suite.key.filter(k=>k.group===row.id)){
      assert.equal(row.example[variant],c[variant]);
      passages++;
    }
  }
  assert.equal(passages,162);
});
test('runtime export fails closed when a held group is unflagged or the audited corpus changes',()=>{
  assert.throws(()=>runtimeRows({...suite,flags:suite.flags.slice(1)}),/exclusions/);
  const rows=suite.rows.map(r=>({...r,principle:'unreviewed'}));
  assert.throws(()=>runtimeRows({...suite,rows}),/changed/);
});
test('even a perfect simulated reader cannot promote flagged samples or overwrite a changed packet',t=>{
  const dir=mkdtempSync(join(tmpdir(),'writing-pilot-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  build(dir);
  const file=name=>join(dir,name);
  for(const [i,packet] of suite.packets.entries()){
    const answers=packet.map(({id})=>({id,decision:suite.key.find(k=>k.id===id).expected,reason:'fixture'}));
    writeFileSync(file('blind/answer-'+(i+1)+'.jsonl'),serialize(answers));
  }
  const report=build(dir,{evaluate:true});
  assert.equal(report.synthetic.held.length,suite.flags.length);
  const usable=readLines(file('l2-synthetic.jsonl'));
  assert(usable.every(g=>g.status==='candidate'&&!g.mentorVerified&&!g.disagreement&&g.origin==='synthetic'&&!g.flags.length));
  assert(usable.every(g=>!suite.flags.some(f=>f.id===g.group)));
  assert(readLines(file('l0.jsonl')).every(r=>!r.mentorVerified&&!r.case&&!r.variants&&!r.expected));
  assert.doesNotMatch(readFileSync(file('l2-domain-index.jsonl'),'utf8'),/manuscriptExcerpt|reviewComment|paper_uid/);
  assert.equal(readFileSync(file('index.html'),'utf8').match(/<details data-id=/g).length,40);
  writeFileSync(file('blind/form-1.jsonl'),'{}\n');
  assert.throws(()=>build(dir,{evaluate:true}),/changed/);
  assert.throws(()=>build(dir),/new directory/);
});
