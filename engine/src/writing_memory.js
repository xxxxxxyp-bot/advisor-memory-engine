'use strict';
const fs=require('node:fs');
const path=require('node:path');

// Shipped, read-only teaching examples are deliberately outside the editable
// graph. They are neither a mentor's judgements nor evidence about this paper.
function load(file) {
  const lines=fs.readFileSync(path.join(__dirname,'../data',file),'utf8').split(/\r?\n/).filter(Boolean);
  return Object.freeze(lines.map(line=>JSON.parse(line,(_,value)=>
    value && typeof value==='object'?Object.freeze(value):value)));
}
const rules=load('writing-memory.jsonl');
const revisions=load('writing-revisions.jsonl');
const coaching=load('writing-coaching.jsonl');
const byId=new Map(rules.map(rule=>[rule.id,rule]));
function writingRule(id){return byId.get(id);}

function writingMemory(cards){
  const personal=cards.filter(({criterion:c})=>writingRule(c.writingRuleId) && c.status==='active' && c.severity!=='IGNORE')
    .map(({criterion:c,evidence=[]})=>({
      ruleId:c.writingRuleId,content:c.content,trigger:c.triggerCondition,pass:c.passCondition,
      cases:evidence.filter(e=>e.node.nodeType==='episode').map(({relation,node})=>({
        relation,excerpt:node.manuscriptExcerpt,comment:node.reviewComment,
        excerptVerified:node.excerptVerified===true,revisionRole:node.paperMeta?.revisionRole,
        precedingContext:node.paperMeta?.precedingContext,outcome:node.paperMeta?.outcome
      }))
    }));
  return {rules,personal,revisions,coaching};
}

module.exports={writingMemory,writingRule,loadTeachingData:load};
