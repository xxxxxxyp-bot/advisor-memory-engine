'use strict';
// Compare recorded transports without contacting a provider or mutating a
// workspace. Count the observed request times, including retained retries.
const assert=require('node:assert/strict');
const fs=require('node:fs');
function intervals(stats,join=0){
  const parts=[];
  for(const {started,finished} of [...stats].sort((a,b)=>a.started-b.started)){
    assert.ok(Number.isFinite(started)&&Number.isFinite(finished)&&started<=finished);
    const last=parts.at(-1);
    if(!last||started-last[1]>join)parts.push([started,finished]);
    else last[1]=Math.max(last[1],finished);
  }
  return {segmentsMs:parts,activeMs:parts.reduce((t,[a,b])=>t+b-a,0),
    elapsedIncludingPausesMs:parts.length?parts.at(-1)[1]-parts[0][0]:0};
}
function usage(stats){
  const values={requests:stats.length,input:0,output:0,total:0,ms:0};
  for(const s of stats){
    const u=s.usage;
    assert.ok(u&&u.total_tokens===u.prompt_tokens+u.completion_tokens);
    values.input+=u.prompt_tokens;
    values.output+=u.completion_tokens;
    values.total+=u.total_tokens;
    values.ms+=s.finished-s.started;
  }
  return values;
}
function compare(runs){
  return runs.map(d=>{
    const {paper,stats,sha256,model,peerModel}=d;
    assert.ok(sha256&&stats.length);
    assert.equal(sha256,runs[0].sha256);
    assert.equal(model,runs[0].model);
    assert.equal(peerModel,runs[0].peerModel);
    assert.deepEqual(paper.pages,runs[0].paper.pages);
    const totals=usage(stats);
    assert.equal(totals.total,d.totals.total);
    const calls=stats.filter(s=>s.key.startsWith('writing-'));
    const writing=usage(calls);
    const notes=paper.annotations.filter(r=>r.source==='ai'&&r.status!=='rejected');
    const audit=paper.reviewCoverage.writingReview;
    const decisions=audit?.decisions||[];
    const kept=notes.filter(r=>r.writingRuleId);
    assert.equal(kept.length,decisions.filter(d=>d.status==='keep').length);
    for(const a of kept){
      assert.ok(decisions.some(d=>d.status==='keep'&&d.comment===a.text&&d.quote===a.excerpt&&
        d.anchor.startsWith('p'+a.page+'#')&&a.evidenceRefs.includes(d.anchor)));
    }
    const outcomes=Object.fromEntries(['keep','resolved','duplicate','unverified'].map(k=>
      [k,decisions.filter(d=>d.status===k).length]));
    return {edition:paper.edition,sha256,model,peerModel,timing:intervals(stats,10000),totals,
      writing:{...writing,unionMs:intervals(calls).activeMs,outcomes,status:audit?.status,
        stages:calls.map(r=>({key:r.key,model:r.model,ms:r.ms,tokens:r.usage.total_tokens}))},
      otherTokens:totals.total-writing.total,annotations:notes.length,writingAnnotations:kept.length};
  });
}
if(require.main===module){
  const files=process.argv.slice(2);
  if(!files.length)throw Error('Pass saved edition JSON reports in comparison order.');
  console.log(JSON.stringify(compare(files.map(f=>JSON.parse(fs.readFileSync(f,'utf8')))),null,2));
}
module.exports={compare,intervals,usage};
