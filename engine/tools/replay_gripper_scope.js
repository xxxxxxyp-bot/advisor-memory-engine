'use strict';
// Offline acceptance test. No credentials, prompts or writes to any workspace.
const fs=require('node:fs'),assert=require('node:assert/strict');
const {applyControllerScope}=require('../src/controller_scope');
const {applyExperimentalScope}=require('../src/experimental_scope');
const {checkGripperScope}=require('./check_gripper_scope');
const files=process.argv.slice(2);
if(files.length!==3)throw Error('Usage: node engine/tools/replay_gripper_scope.js <edition5.json> <edition7.json> <edition8.json>');
const [e5,e7,e8]=files.map(path=>JSON.parse(fs.readFileSync(path,'utf8')));
assert.equal(e5.sha256,e8.sha256);
assert.equal(e7.sha256,e8.sha256);
assert.deepEqual(e5.paper.pages,e8.paper.pages);
const p=structuredClone(e7.paper),coverage=p.reviewCoverage;
const records=new Map(coverage.decisions.map(d=>[d.id,d]));
const blocks=new Map(p.pages.flatMap(p=>p.textBlocks.map((block,i)=>['p'+p.pageNumber+'#'+i,{block,page:p.pageNumber}])));
const manuscript=Object.fromEntries([...blocks].map(([ref,b])=>[ref,b.block.text]));
const accepted=new Map(), index=new Map();
for(const [i,a] of p.annotations.entries()){
 const keep=coverage.decisions.filter(d=>d.status==='keep'&&!accepted.has(d.id)&&a.evidenceRefs.includes(d.anchor)&&manuscript[d.anchor].includes(a.excerpt)&&d.category===a.category);
 const d=keep.find(d=>d.source==='local'&&d.issue.includes('gating')&&a.text.includes('contact gate'))||keep.find(d=>d.reason===a.rationale)||keep.find(d=>d.anchor===a.evidenceRefs[0])||keep[0];
 assert.ok(d,[i+1,a.excerpt].join(' '));
 index.set(d.id,i+1);accepted.set(d.id,{...a,anchor:d.anchor,refs:a.evidenceRefs,quote:a.excerpt,comment:a.text});
}
const state={accepted,records,coverage,blocks,manuscript,unreadPages:[]};
for(let i=0;i<2;i++){applyExperimentalScope(state);applyControllerScope(state);}
const edits=coverage.scopeEdits.map(e=>({...e,oldNumber:index.get(e.id)})).sort((a,b)=>a.oldNumber-b.oldNumber);

assert.equal(accepted.size,e7.paper.annotations.length);
assert.deepEqual(new Set(edits.map(e=>e.kind)),new Set([
  'policy-timing','displacement-command','trial-windows','reference-scope','calibration-sampling'
]));
assert.equal(new Set(edits.map(e=>e.oldNumber)).size,edits.length);
const checks=[e5,e7,e8].map(checkGripperScope);

const latest=checks.at(-1);
for(const k of ['overreach','repeatedQuestions','omitted'])assert.deepEqual(latest[k],[]);
assert.equal(latest.possibleOverlap,false);
const {paper}=e8;assert.deepEqual(paper.pages,p.pages);
const c=paper.reviewCoverage;
for(const f of c.controllerFacts)assert.ok(manuscript[f.ref].includes(f.quote));
for(const d of c.decisions)if(d.status==='merge')assert.equal(c.decisions.find(x=>x.id===d.targetId)?.status,'keep');
assert.equal(c.decisions.filter(d=>d.status==='keep').length,paper.annotations.length);
for(const a of paper.annotations) {
  assert.ok(a.evidenceRefs.every(k=>blocks.has(k)));
  assert.ok(a.evidenceRefs.some(k=>blocks.get(k).page===a.page&&manuscript[k].includes(a.excerpt)));
}
const replay={sha256:e8.sha256,checks,unchanged:e7.paper.annotations.length-edits.length,edits};
console.log(JSON.stringify(replay,null,2));
