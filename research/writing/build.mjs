import assert from 'node:assert/strict';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {seedRows,counterRows,combine,partition,controls,score,readLines,serialize,hash} from './contrast.mjs';
import {counts,inventory,stageSummary,joinDomains} from './inventory.mjs';
import {render} from './render.mjs';

const data=file=>readLines(new URL(file,import.meta.url));
const version='04322f201756a874228e2c6b424c35ecf8ec042b607cf2a728004cc1e231d024';
export function assertAuditedCorpus(rows){
  assert.equal(hash(serialize(rows)),version,'Review inputs changed. Freeze a new blind run separately.');
}
const valid=x=>typeof x==='string'&&x.trim()!=='';
export function prepare(){
  const sources=data('sources.jsonl'),flags=data('review-flags.jsonl');
  const rows=combine(seedRows(),counterRows());
  const parents=data('../../engine/data/writing-memory.jsonl').map(r=>r.id);
  assert.deepEqual(rows.map(r=>r.id),parents.flatMap(id=>[1,2,3,4,5].map(i=>id+'.'+i)));
  assert.equal(new Set(sources.map(s=>s.id)).size,sources.length);
  for(const r of rows){
    assert([r.title,r.principle,r.trigger,r.pass,r.check,r.case.reason,r.case.context].every(valid));
    assert(r.sourceIds.length&&r.sourceIds.every(id=>sources.some(s=>s.id===id&&s.url.startsWith('https://'))));
  }
  assert(flags.every(f=>valid(f.reason)&&rows.some(r=>r.id===f.id)));
  const main=partition(rows);
  const extra=partition(rows.filter(r=>r.case.verboseGap),controls,4);
  const key=[...main.key,...extra.key],packets=[...main.packets,...extra.packets];
  const unique=new Set();
  for(const item of packets.flat()){
    assert(valid(item.passage));
    unique.add(item.passage.normalize('NFKC').replace(/\s/gu,''));
  }
  assert.equal(unique.size,key.length,'Repeated passage');
  return {rows,sources,flags,main,extra,key,packets};
}

export function build(directory,{evaluate=false,stage}={}){
  const dir=resolve(directory), blind=join(dir,'blind');
  const {rows,sources,flags,main,extra,key,packets}=prepare();
  const digest=hash(serialize(rows));
  const catalog=inventory(),links=joinDomains(rows,data('domain-links.jsonl'),catalog);
  const answers=[];
  if(evaluate){
    assertAuditedCorpus(rows);
    for(const [i,items] of packets.entries()){
      assert.deepEqual(readLines(join(blind,'form-'+(i+1)+'.jsonl')),items,'Blind input changed');
      const out=readLines(join(blind,'answer-'+(i+1)+'.jsonl'));
      assert.deepEqual(out.map(x=>x.id).sort(),items.map(x=>x.id).sort(),'Wrong answer set');
      answers.push(...out);
    }
  }else{
    mkdirSync(blind,{recursive:true});
    for(const [i,items] of packets.entries()){
      const form=join(blind,'form-'+(i+1)+'.jsonl');
      if(existsSync(form))assert.deepEqual(readLines(form),items,'Use a new directory for new packets');
      else writeFileSync(form,serialize(items),{flag:'wx'});
    }
    return {forms:packets.length,items:key.length,digest};
  }
  const summaryFor=run=>score(run.key,answers.filter(a=>run.key.some(k=>k.id===a.id)));
  const evaluation={main:summaryFor(main),controls:summaryFor(extra),combined:score(key,answers)};
  const review=new Map(answers.map(a=>[a.id,a]));
  const rules=rows.map(({case:ignored,...r})=>({...r,parent:r.id.split('.')[0],
    layer:'L0',status:'candidate',origin:'editorial_synthesis',mentorVerified:false}));
  const groups=rows.map(r=>{
    const {context,reason,controlReason}=r.case;
    const flagsForGroup=flags.filter(f=>f.id===r.id).map(f=>f.reason);
    const variants=key.filter(k=>k.group===r.id).map(k=>{
      const {decision,reason:readerReason}=review.get(k.id);
      return {id:k.id,kind:k.variant,passage:r.case[k.variant],expected:k.expected,
        blindDecision:decision,readerReason,packet:k.packet};
    });
    const disagreement=variants.some(v=>v.expected!==v.blindDecision);
    return {group:r.id,layer:'L2',origin:'synthetic',mentorVerified:false,purpose:'diagnostic_only',
      status:disagreement||flagsForGroup.length?'needs_review':'candidate',disagreement,
      flags:flagsForGroup,context,variants,reason,controlReason};
  });
  const usable=groups.filter(g=>g.status==='candidate'),held=groups.filter(g=>g.status==='needs_review');
  const report={digest,sourceDocuments:sources.length,sourceFamilies:new Set(sources.map(s=>s.lineage)).size,
    generalRules:rules.length,parents:new Set(rules.map(r=>r.parent)).size,
    domain:catalog.summary,links:links.length,linkedPacks:new Set(links.map(l=>l.pack)).size,
    stageA:stage?stageSummary(stage,catalog.paperIds):undefined,
    synthetic:{groups:rows.length,byLanguage:counts(rows,r=>/\p{Script=Han}/u.test(r.case.context)?'zh':'en'),
      candidates:usable.length,candidatePassages:usable.flatMap(g=>g.variants).length,
      held:held.map(g=>g.group),heldPassages:held.flatMap(g=>g.variants).length},
    evaluation};
  const files={'sources.jsonl':sources,'l0.jsonl':rules,'l1.jsonl':catalog.criteria,
    'l1-links.jsonl':links,'l2-domain-index.jsonl':catalog.examples,
    'l2-synthetic.jsonl':usable,'l2-needs-review.jsonl':held};
  for(const [name,content] of Object.entries(files))writeFileSync(join(dir,name),serialize(content));
  writeFileSync(join(dir,'report.json'),JSON.stringify(report,null,2)+'\n');
  writeFileSync(join(dir,'index.html'),render({report,rules,links,groups,sources}));
  return report;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [mode,dir,stage,...extra]=process.argv.slice(2);
  assert(['forms','audit'].includes(mode)&&dir&&!extra.length&&(mode==='audit'||!stage),
    'Usage: node build.mjs forms <work-dir> | audit <work-dir> [stage_a_atomic_units.jsonl]');
  console.log(JSON.stringify(build(dir,{evaluate:mode==='audit',stage}),null,2));
}
