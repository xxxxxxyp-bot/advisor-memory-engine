'use strict';
// Acceptance tests for a saved dual review. These expectations never enter
// model prompts or manuscript review code.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {checkGripper}=require('./check_gripper_regression');

function checkMultimodal(data,baseline) {
  const {paper,stats}=data;
  if(baseline) {
    assert.equal(data.sha256,baseline.sha256);
    assert.deepEqual(paper.pages,baseline.paper.pages);
  }
  const basic=checkGripper(paper);
  const {vision,decisions}=paper.reviewCoverage;
  assert.equal(vision.pages.length,paper.pages.length);
  assert.ok(vision.pages.every(p=>p.status==='reviewed'||p.status==='empty'));
  const readings=stats.filter(s=>s.key==='plot-read');
  const imageUsage=s=>s.usage.prompt_tokens_details?.image_tokens>0;
  assert.deepEqual(new Set(stats.filter(s=>s.key==='visual-read'&&imageUsage).flatMap(s=>s.pages)),new Set(paper.pages.map(p=>p.pageNumber)));
  const {verifyDistributions}=require('../src/plot_distribution');
  const {calibrate}=require('../src/plot_review');
  const links=verifyDistributions(vision.plots);
  assert.ok(links.length,'Expected at least one reconstructed distribution');
  assert.deepEqual(vision.distributions,links);
  const link=links.find(d=>vision.plots.some(p=>p.label===d.targetLabel&&p.calibration?.x.scale==='log'));
  assert.ok(link,'Missing calibrated logarithmic threshold curve');
  const curve=vision.plots.find(p=>p.page===link.page&&p.label===link.targetLabel);
  const scatter=vision.plots.find(p=>p.calibration?.summary?.separated);
  assert.ok(scatter,'Expected a scatter plot with an unresolved sampling question');
  const models=new Set([data.model,data.peerModel]);
  assert.equal(models.size,2);
  for(const p of [curve,scatter]) {
    assert.equal(p.dual,true);
    assert.ok(p.reads.every(r=>r.axesVerified));
    for(const r of p.reads)assert.ok(readings.some(s=>s.pages[0]===p.page&&s.model===r.model&&imageUsage(s)));
    assert.deepEqual(new Set(p.reads.map(r=>r.model)),models);
    const rebuilt=calibrate(p);
    assert.deepEqual(rebuilt.curves,p.calibration.curves);
    assert.deepEqual(rebuilt.summary,p.calibration.summary);
  }
  assert.ok(curve.calibration.aligned.length);
  for(const row of curve.calibration.aligned)assert.deepEqual(row.observed,row.values);
  assert.ok(!paper.annotations.some(a=>a.page===curve.page&&a.text.includes(curve.label)&&/discrepan|mismatch|inconsisten|contradict/i.test(a.text)));
  const s=scatter.calibration.summary;
  const decision=decisions.find(d=>d.id===scatter.decisionId);
  assert.ok(decision?.peerReview?.verified&&decision.status==='keep');
  const notes=paper.annotations.filter(a=>a.page===scatter.page&&a.visualEvidence?.some(v=>v.label===scatter.label));
  assert.equal(notes.length,1);
  assert.match(notes[0].text,/subset|aggregat/i);
  assert.match(notes[0].text,/RMSE/i);
  assert.doesNotMatch(notes[0].text,/wrong|incorrect|contradict/i);
  assert.ok(paper.annotations.filter(a=>/relative error/i.test(a.text)&&/denominator|divides|normali[sz]/i.test(a.text)).length<=1);
  return {verified:basic.verifiedExcerpts,pairedCrops:vision.plots.filter(p=>p.dual).length,
    reconstructed:link.series.flatMap(s=>s.points).length,summary:s,peer:decision.peerReview.model};
}
if(require.main===module){
  const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
  const [file,baseline]=process.argv.slice(2);
  console.log(checkMultimodal(read(file),baseline&&read(baseline)));
}
module.exports={checkMultimodal};
