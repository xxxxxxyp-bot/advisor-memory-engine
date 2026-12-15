'use strict';
// Read-only. Do not open the archive through the engine, send telemetry,
// or derive identifiers from titles, names, paths, excerpts or comments.
const fs=require('node:fs');
const path=require('node:path');
const {writingMemory,writingRule}=require('../src/writing_memory');

function group(){
  const counts=()=>({accepted:0,edited:0,rejected:0,manual:0});
  return {papers:0,coverage:{complete:0,partial:0,skipped:0,failed:0},
    totals:counts(),rules:Object.fromEntries(writingMemory([]).rules.map(r=>[r.id,counts()]))};
}
function summarize(papers){
  const report={generalOnly:group(),personalized:group()};
  for(const p of papers){
    const audit=p?.reviewCoverage?.writingReview;
    if(p?.status!=='finalized'||!Number.isInteger(audit?.personalRules)||audit.personalRules<0)continue;
    const target=audit.personalRules?report.personalized:report.generalOnly;
    if(!Object.hasOwn(target.coverage,audit.status))continue;
    target.coverage[audit.status]++;
    target.papers++;
    for(const note of p.annotations){
      const rule=writingRule(note.writingRuleId);
      if(!rule)continue;
      const result=note.source==='manual'&&note.status==='saved'?'manual':
        note.source==='ai'&&note.status==='rejected'?'rejected':
        note.source==='ai'&&note.status==='accepted'?(note.text===note.originalAiText?'accepted':'edited'):null;
      if(!result)continue;
      target.rules[rule.id][result]++;
      target.totals[result]++;
    }
  }
  return report;
}
if(require.main===module){
  if(process.argv.length!==3){
    console.error('Usage: node engine/tools/writing_feedback.js <archive-directory>');
    process.exitCode=1;
  }else try{
    const file=path.join(process.argv[2],'workspace','papers.json');
    console.log(JSON.stringify(summarize(JSON.parse(fs.readFileSync(file,'utf8'))),null,2));
  }catch{
    console.error('Cannot read the selected review workspace.');
    process.exitCode=1;
  }
}
module.exports={summarize};
