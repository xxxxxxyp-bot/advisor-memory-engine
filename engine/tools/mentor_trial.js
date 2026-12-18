'use strict';
// Stage 2 offline measurement. No graph writes and no provider calls.
// Keep annotations in JS. Pass only opaque IDs, clock data and counters to Rust.
const {execFileSync}=require('node:child_process');
const {isDeepStrictEqual}=require('node:util');
const path=require('node:path');
const executable=path.resolve(__dirname,'../../native/retrieval/target/release',
  process.platform==='win32'?'advisor-trial.exe':'advisor-trial');

function compute(request){
  const input=JSON.stringify({v:1,...request});
  return JSON.parse(execFileSync(executable,[],{input,env:{},encoding:'utf8',windowsHide:true,
    stdio:['pipe','pipe','pipe'],maxBuffer:Math.max(1024*1024,Buffer.byteLength(input)*2)}));
}

function unique(rows){
  const map=new Map();
  for(const row of rows){
    if(typeof row.id!=='string'||!row.id.trim()||map.has(row.id))throw Error('Missing or duplicate annotation identity');
    map.set(row.id,row);
  }
  return map;
}

function pair({id,group,baseline,augmented,labels,receipts}){
  const before=unique(baseline),after=unique(augmented);
  const scienceIds=[],technicalIds=[],added=[];
  for(const [key,a] of before){
    // A changed finding cannot quietly inherit the old annotation's credit.
    if(after.has(key) && !isDeepStrictEqual(a,after.get(key)))throw Error('Modified baseline annotation');
    if(a.reviewTrack)continue;
    if(a.category==='science')scienceIds.push(key);
    if(['science','quantitative','reproducibility','visual'].includes(a.category))technicalIds.push(key);
  }
  for(const [key,a] of after){
    if(before.has(key))continue;
    if(!Object.hasOwn(labels,key)||a.status!=='pending')throw Error('Expected labeled pending addition');
    added.push({id:key,label:labels[key]});
  }
  let input=0,output=0,ms=0;
  const seen=new Set();
  for(const {hash,usage,ms:elapsed} of receipts){
    if(!hash||seen.has(hash))throw Error('Missing or repeated request receipt');
    seen.add(hash);
    const {prompt_tokens:i,completion_tokens:o,total_tokens:t}=usage;
    if(![i,o,t,elapsed].every(v=>Number.isSafeInteger(v)&&v>=0)||i+o!==t)throw Error('Invalid usage or duration');
    input+=i;output+=o;ms+=elapsed;
  }
  const trial={id,group,baseIds:[...before.keys()],memoryIds:[...after.keys()],scienceIds,added,input,output,ms};
  return {trial,technical:technicalIds.length,technicalRetained:technicalIds.filter(k=>after.has(k)).length};
}

module.exports={compute,pair};
