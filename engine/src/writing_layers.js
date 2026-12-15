'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {loadTeachingData}=require('./writing_memory');

const rows=loadTeachingData('writing-layers.jsonl');
const family=id=>id.split('.')[0];
const unique=values=>[...new Set(values)];
const checkpoints={
  opening:['W01','W02','W05','W07'],
  related:['W02','W03','W04','W05','W07'],
  contribution:['W02','W03','W04','W05','W06','W07','W08']
};

// Pack-local criterion numbers collide. Older Desktop archives were copied
// verbatim without a packId, so require the original declaration as well.
const catalog=new Map();
function original(pack,id){
  if(!catalog.has(pack)){
    const file=path.join(__dirname,'../../packs',pack,'nodes.jsonl');
    const index=new Map();
    if(fs.existsSync(file))for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
      if(!line.trim())continue;
      const n=JSON.parse(line);
      if(n.nodeType==='criterion')index.set(n.id,n);
    }
    catalog.set(pack,index);
  }
  return catalog.get(pack).get(id);
}
function matches(c,{pack,criterionId}){
  if(c.status!=='active'||c.severity==='IGNORE'||c.writingRuleId)return false;
  if(c.metadata?.packId&&c.metadata.packId!==pack)return false;
  if(c.id!==criterionId&&c.id!==pack+'::'+criterionId)return false;
  const reference=original(pack,criterionId);
  return reference&&['content','triggerCondition','passCondition'].every(k=>c[k]===reference[k]);
}
function mappedDomains(cards){
  const mapped=[];
  for(const row of rows)for(const link of row.links){
    const card=cards.find(({criterion})=>matches(criterion,link));
    if(!card)continue;
    const {criterion:c,evidence=[]}=card;
    const cases=evidence.filter(e=>e.node?.nodeType==='episode'&&
      ['TRIGGERS_BLOCK','SATISFIES_PASS','IGNORED_WHEN'].includes(e.relation))
      .map(({relation,node:n})=>({relation,excerpt:n.manuscriptExcerpt,comment:n.reviewComment,
        verified:n.excerptVerified===true}));
    mapped.push({id:link.pack+'::'+link.criterionId,rule:row.id,focus:link.focus,
      content:c.content,trigger:c.triggerCondition,pass:c.passCondition,cases});
  }
  return mapped;
}
const principles=list=>list.map(({id,principle,trigger,pass,check})=>({id,principle,trigger,pass,check}));
const contrasts=list=>list.map(({id,example})=>({id,...example}));
function createLayers(cards){
  const audit={l0:[],l1:[],l2:[],variants:0,episodes:0};
  function record(rules,examples,domain=[]){
    audit.l0=unique([...audit.l0,...rules.map(r=>r.id)]);
    audit.l1=unique([...audit.l1,...domain.map(d=>d.id)]);
    audit.l2=unique([...audit.l2,...examples.map(r=>r.id)]);
    audit.variants=rows.filter(r=>audit.l2.includes(r.id)).reduce((n,r)=>n+(r.example.verboseGap?6:4),0);
    audit.episodes=domain.reduce((n,d)=>n+d.cases.length,0);
  }
  function prefix(section,families){
    const active=families||checkpoints[section];
    const rules=rows.filter(r=>!active||active.includes(family(r.id)));
    // One complete contrast per reading task. A single undivided introduction
    // gets all three. No prior paper or archive text can enter this request.
    const demos={opening:'W07.4',related:'W03.1',contribution:'W06.4'};
    const ids=families||!demos[section]?Object.values(demos):[demos[section]];
    const examples=rules.filter(r=>ids.includes(r.id));
    record(rules,examples);
    return {l0:principles(rules),l2Synthetic:contrasts(examples)};
  }
  function full(questions){
    const domain=mappedDomains(cards);
    const routes=questions.map(q=>{
      const selected=rows.filter(r=>q.detailId?r.id===q.detailId:family(r.id)===q.ruleId);
      const rules=selected.map(r=>r.id);
      return {id:q.id,rules,domain:domain.filter(d=>rules.includes(d.rule)).map(d=>d.id),examples:rules};
    });
    const selected=rows.filter(r=>routes.some(x=>x.rules.includes(r.id)));
    // Include all mapped standards as an independent scope check. Historical
    // examples are retrieved only for routed topics, never as paper evidence.
    const standards=domain.map(({cases,...declaration})=>declaration);
    const linked=domain.filter(d=>routes.some(x=>x.domain.includes(d.id)));
    record(selected,selected,linked);
    audit.l1=unique(standards.map(d=>d.id));
    return {routes,l0:principles(selected),l1:standards,l2Synthetic:contrasts(selected),
      l2Domain:linked.map(({id,cases})=>({id,cases}))};
  }
  return {audit,prefix,full};
}
module.exports={createLayers};
