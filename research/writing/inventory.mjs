import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {readLines} from './contrast.mjs';

export const counts=(items,select)=>items.reduce((m,x)=>{
  const value=select(x);
  m[value]=(m[value]||0)+1;
  return m;
},Object.create(null));
const unique=(items,select)=>new Set(items.map(select)).size;
const registry=new URL('../../packs/registry.json',import.meta.url);

export function inventory(){
  const criteria=[],examples=[],paperIds=new Set();
  for(const pack of JSON.parse(readFileSync(registry,'utf8')).packs){
    const read=name=>readLines(new URL('./'+pack.id+'/'+name+'.jsonl',registry));
    const nodes=read('nodes'),edges=read('edges');
    const rules=nodes.filter(n=>n.nodeType==='criterion'), byRule=new Map();
    for(const rule of rules){
      const item={pack:pack.id,version:pack.version,criterionId:rule.id,content:rule.content,
        TRIGGERS_BLOCK:0,SATISFIES_PASS:0,IGNORED_WHEN:0};
      byRule.set(rule.id,item);
      criteria.push(item);
    }
    for(const ep of nodes.filter(n=>n.nodeType==='episode')){
      const relation=ep.exception?'IGNORED_WHEN':ep.verdict==='PASS'?'SATISFIES_PASS':'TRIGGERS_BLOCK';
      assert(['PASS','BLOCK'].includes(ep.verdict)&&(!ep.exception||ep.verdict==='PASS'));
      const targets=edges.filter(e=>e.sourceId===ep.id&&e.relation===relation);
      assert.equal(targets.length,1);
      const rule=byRule.get(targets[0].targetId);
      assert(rule&&ep.paperMeta.paper_uid);
      rule[relation]++;
      paperIds.add(ep.paperMeta.paper_uid);
      examples.push({pack:pack.id,criterionId:rule.criterionId,episodeId:ep.id,relation,
        source:'domain_pack',excerptVerifiedInPack:ep.excerptVerified===true});
    }
  }
  return {summary:{packs:unique(criteria,r=>r.pack),criteria:criteria.length,examples:examples.length,
    paperIdentifiers:paperIds.size,relations:counts(examples,r=>r.relation),
    withBoth:criteria.filter(r=>r.TRIGGERS_BLOCK&&r.SATISFIES_PASS).length,
    withExceptions:criteria.filter(r=>r.TRIGGERS_BLOCK&&r.SATISFIES_PASS&&r.IGNORED_WHEN).length},
    criteria,examples,paperIds};
}

// Optional read-only audit. Keep archive excerpts and reviewer text out of all exports.
export function stageSummary(path,paperIds){
  const raw=readLines(path);
  const summary=rows=>({units:rows.length,paperIdentifiers:unique(rows,r=>r.paper_uid),
    polarity:counts(rows,r=>r.polarity)});
  const categories=['novelty_clarity_framing','claim_evidence_alignment'];
  return {all:summary(raw),overlapWithPacksByExactUid:unique(raw.filter(r=>paperIds.has(r.paper_uid)),r=>r.paper_uid),
    candidatesOnly:summary(raw.filter(r=>categories.includes(r.dimension))),
    ...Object.fromEntries(categories.map(k=>[k,summary(raw.filter(r=>r.dimension===k))]))};
}

export function joinDomains(rows,links,catalog){
  return links.map(link=>{
    const rule=catalog.criteria.find(c=>c.pack===link.pack&&c.criterionId===link.criterionId);
    assert(rule&&link.focus&&rows.some(r=>r.id===link.id),'Invalid domain reference '+link.id);
    return {...rule,...link,relationship:'related_topic_only'};
  });
}
