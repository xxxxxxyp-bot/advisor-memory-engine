import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

export const readLines=file=>readFileSync(file,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
export const serialize=rows=>rows.map(row=>JSON.stringify(row)).join('\n')+'\n';
export const hash=value=>createHash('sha256').update(value).digest('hex');
export const seedRows=()=>['01-02','03-04','05-06','07-08'].flatMap(range=>
  readLines(new URL('./w'+range+'.jsonl',import.meta.url)));
export const counterRows=()=>['early','late'].flatMap(range=>
  readLines(new URL('./counter-'+range+'.jsonl',import.meta.url)));
export const initial={problem:'RAISE',cosmetic:'RAISE',repair:'ALLOW',alternative:'ALLOW'};
export const controls={verboseGap:'RAISE',concisePass:'ALLOW'};
export function combine(rows,extras){
  const cases=new Map(extras.map(x=>[x.id,x]));
  assert.equal(cases.size,extras.length,'Repeated control');
  return rows.map(row=>{
    const extra=cases.get(row.id);
    const {problem,cosmetic,repair,alternative}=row.case;
    const longer=Math.min(repair.length,alternative.length)>Math.max(problem.length,cosmetic.length);
    assert.equal(Boolean(extra),longer,'Check counterexample coverage for '+row.id);
    if(!extra)return row;
    assert(extra.verboseGap.length>extra.concisePass.length);
    assert(extra.reason.trim());
    return {...row,case:{...row.case,verboseGap:extra.verboseGap,concisePass:extra.concisePass,controlReason:extra.reason}};
  });
}
const sortByHash=(seed,x,y)=>hash(seed+x).localeCompare(hash(seed+y),'en');
export function partition(rows,expected=initial,offset=0){
  const packets=Object.keys(expected).map(()=>[]),key=[];
  for(const row of rows){
    const {context}=row.case;
    const variants=Object.keys(expected).sort((a,b)=>sortByHash('writing-v1/'+row.id+'/',a,b));
    variants.forEach((kind,i)=>{
      const passage=row.case[kind];
      const id=hash(JSON.stringify([context,passage])).slice(0,16);
      packets[i].push({id,context,passage,criterion:row.principle});
      key.push({id,group:row.id,variant:kind,expected:expected[kind],packet:offset+i+1});
    });
  }
  for(const packet of packets)packet.sort((a,b)=>a.id.localeCompare(b.id,'en'));
  assert.equal(new Set(key.map(k=>k.id)).size,key.length);
  return {packets,key};
}

export function score(key,predictions){
  const remaining=new Map(key.map(k=>[k.id,k]));
  assert(remaining.size&&remaining.size===key.length);
  const all=new Map(),byGroup=new Map();
  for(const {id,decision,reason} of predictions){
    const k=remaining.get(id);
    assert(k,'Unknown or repeated item '+id);
    assert(['RAISE','ALLOW','UNSURE'].includes(decision)&&typeof reason==='string'&&reason.trim(),'Bad response for '+id);
    remaining.delete(id);
    const result={...k,decision,reason,agrees:decision===k.expected};
    all.set(id,result);
    if(!byGroup.has(k.group))byGroup.set(k.group,[]);
    byGroup.get(k.group).push(result);
  }
  assert(!remaining.size,'Missing '+remaining.size+' answers');
  const rows=key.map(k=>all.get(k.id));
  const count=items=>({total:items.length,agree:items.filter(k=>k.agrees).length,
    unsure:items.filter(k=>k.decision==='UNSURE').length});
  return {...count(rows),groups:byGroup.size,wholeGroupsAgree:[...byGroup.values()].filter(g=>g.every(k=>k.agrees)).length,
    byVariant:Object.fromEntries([...new Set(rows.map(r=>r.variant))].sort().map(v=>[v,count(rows.filter(r=>r.variant===v))])),
    inspect:rows.filter(k=>!k.agrees)};
}
