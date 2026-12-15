// Rebuild the shipped Edition 10 teaching set with only repository inputs.
//   node research/writing/runtime.mjs          write the JSONL file
//   node research/writing/runtime.mjs --check  verify exact reproducibility
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {assertAuditedCorpus,prepare} from './build.mjs';
import {readLines,serialize} from './contrast.mjs';
import {inventory,joinDomains} from './inventory.mjs';

// The v1 audit held entire groups for either reader disagreement or editorial
// review. Pin those IDs so dropping a flag cannot silently publish a sample.
const held=['W01.3','W04.2','W04.3','W05.3','W06.1','W06.2','W06.5','W07.3'];
const output=new URL('../../engine/data/writing-layers.jsonl',import.meta.url);

export function runtimeRows({rows,flags}=prepare()){
  assertAuditedCorpus(rows);
  assert.deepEqual(flags.map(f=>f.id).sort(),held,'Review the exclusions against the blind audit.');
  const refs=readLines(new URL('domain-links.jsonl',import.meta.url));
  const links=joinDomains(rows,refs,inventory());
  // Project just the fields used in teaching. No answer keys, reviewer
  // judgments, graph excerpts or personal memories belong in this artifact.
  return rows.filter(r=>!held.includes(r.id)).map(row=>{
    const {id,title,principle,trigger,pass,check,sourceIds}=row;
    const {context,problem,cosmetic,repair,alternative,reason,verboseGap,concisePass}=row.case;
    return {id,title,principle,trigger,pass,check,sourceIds,
      links:links.filter(l=>l.id===id).map(({pack,criterionId,focus})=>({pack,criterionId,focus})),
      example:{context,problem,cosmetic,repair,alternative,reason,
        ...(verboseGap?{verboseGap,concisePass}:{})}};
  });
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const args=process.argv.slice(2);
  assert(!args.length||(args.length===1&&args[0]==='--check'),'Usage: node runtime.mjs [--check]');
  const rows=runtimeRows(),text=serialize(rows);
  if(args.length)assert(readFileSync(output,'utf8')===text,'Rebuild writing-layers.jsonl with runtime.mjs');
  else writeFileSync(output,text);
  console.log((args.length?'Verified ':'Wrote ')+rows.length+' teaching groups in writing-layers.jsonl');
}
