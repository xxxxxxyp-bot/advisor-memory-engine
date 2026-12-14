'use strict';
// Read-only acceptance checks for a fresh workspace export. No network calls,
// graph writes, or paper text stored in the package.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {analyzeQuantities}=require('../src/quantitative_review');
const {controlFindings}=require('../src/control_review');
const {explicitAnswer,splitRequests}=require('../src/review_requests');

function checkGripper(paper,previous) {
  const manuscript=Object.fromEntries(paper.pages.flatMap(p=>p.textBlocks.map((b,i)=>['p'+p.pageNumber+'#'+i,b.text])));
  const coverage=paper.reviewCoverage, comments=paper.annotations.filter(a=>a.source==='ai'&&a.status!=='rejected');
  assert.equal(coverage.textPages,paper.pages.length);
  assert.deepEqual(coverage.unreadPages,[]);
  assert.ok(comments.length);
  for (const c of comments) {
    assert.ok(c.evidenceRefs.length && c.evidenceRefs.every(r=>Object.hasOwn(manuscript,r)));
    assert.ok(c.evidenceRefs.some(r=>r.startsWith('p'+c.page+'#')&&manuscript[r].includes(c.excerpt)));
    assert.ok(c.rationale && c.category);
  }
  const {checks}=analyzeQuantities(manuscript);
  const impact=checks.find(c=>c.type==='macro-f1' && c.status==='review');
  assert.ok(impact?.results.length,'Missing class-wise aggregation check');
  const saved=coverage.checks.find(c=>c.type===impact.type&&c.anchor===impact.anchor);
  assert.deepEqual(saved?.results,impact.results);
  const stiffness=checks.find(c=>c.type==='normal-stiffness');
  assert.ok(stiffness?.eigenvalues.length);
  assert.deepEqual(coverage.checks.find(c=>c.type===stiffness.type)?.eigenvalues,stiffness.eigenvalues);
  const annotations=comments.filter(c=>c.evidenceRefs.includes(impact.anchor)&&c.text.includes(impact.missing)&&/macro[- ]F1/i.test(c.text));
  assert.equal(annotations.length,1,'Expected one supported class-metric finding');
  assert.match(annotations[0].text,/if .*same samples/i);
  assert.ok(!comments.some(c=>/number of (?:independent )?records|how many records|confirm.*context cache|记录(?:的数量|数目)|多少条记录/i.test(c.text)));
  const controls=controlFindings(manuscript);
  assert.ok(controls.length);
  for(const f of controls)assert.ok(comments.some(c=>c.evidenceRefs.includes(f.anchor)&&c.text.includes(f.action)));
  assert.ok(comments.some(c=>c.category==='submission'));
  const amended={...manuscript,'control-test':'The feedback gain was set to 3. The reference force was 2 N. The clipping bounds were [0, 4]. The contact gate disables the update when pressure is below 2.'};
  assert.equal(controlFindings(amended).length,0,'Control alert did not close after adding the missing fields');
  if (previous) {
    assert.deepEqual(previous.pages,paper.pages);
    const old=previous.annotations.find(a=>/number of records/.test(a.text));
    assert.ok(old);
    const clauses=splitRequests(old.text);
    assert.equal(clauses.length,2);
    for(const q of clauses){
      const answer=explicitAnswer(q,manuscript,old.evidenceRefs);
      assert.ok(answer && manuscript[answer.ref]?.includes(answer.quote));
    }
  }
  return {verifiedExcerpts:comments.length,impact:impact.results.map(r=>[r.name,r.interval]),
    previousRequestChecked:!!previous,controlNegativeTest:true,unverified:coverage.unverifiedCandidates||[]};
}
if(require.main===module) {
  const [file,prior]=process.argv.slice(2);
  if (!file) throw Error('Usage: node engine/tools/check_gripper_regression.js review.json [previous-workspace.json]');
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  const paper=data.paper||data;
  const previous=prior && JSON.parse(fs.readFileSync(prior,'utf8')).find(p=>p.title===paper.title&&p.edition===4);
  if (prior) assert.ok(previous,'Expected Edition 4 in previous workspace');
  console.log(JSON.stringify(checkGripper(paper,previous),null,2));
}
module.exports={checkGripper};
