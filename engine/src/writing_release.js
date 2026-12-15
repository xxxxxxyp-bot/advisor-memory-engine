'use strict';
const {loadTeachingData}=require('./writing_memory');

// Fictional L2 contrasts, separate from mentor memory and manuscript evidence.
const examples=loadTeachingData('writing-release.jsonl');

function releaseMemory(ruleIds){
  if(!Array.isArray(ruleIds))return [];
  const selected=new Set(ruleIds);
  return examples.filter(row=>selected.has(row.ruleId));
}

module.exports={releaseMemory};
