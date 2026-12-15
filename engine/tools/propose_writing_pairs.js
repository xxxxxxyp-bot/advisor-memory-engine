'use strict';
// node engine/tools/propose_writing_pairs.js pairs.jsonl [--apply /path/to/local/archive]
// Each line is one revision, identified by a stable, pseudonymous string id.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {Store}=require('../src/store');
const {propose}=require('../src/review');
const {writingRule}=require('../src/writing_memory');

const required=['id','ruleId','before','advisorComment','after','advisorReevaluation','outcome'];
const fields=new Set([...required,'precedingContext']);
const nonempty=v=>typeof v==='string'&&v.trim()&&!/^(?:unknown|n\/a|tbd|未知|待定|未复评)$/iu.test(v.trim());
const normalize=s=>s.normalize('NFC').trim().replace(/\s+/gu,' ');
class InputError extends Error {}

function parse(raw,line){
  const invalid=new InputError('Invalid writing pair at line '+line);
  let row;
  try{row=JSON.parse(raw);}catch{throw invalid;}
  if(!row||!required.every(k=>nonempty(row[k]))||
      Object.keys(row).some(k=>!fields.has(k)||!nonempty(row[k]))||
      !['resolved','needs_revision'].includes(row.outcome)||normalize(row.before)===normalize(row.after))throw invalid;
  const rule=writingRule(row.ruleId);
  if(!rule)throw invalid;
  const source='writing-pair/'+createHash('sha256').update(row.id.trim()).digest('hex');
  const context=row.precedingContext?{precedingContext:row.precedingContext}:{};
  return {
    source,action:'adopt',
    draftCriterion:{writingRuleId:rule.id,content:rule.content,severity:'SHOULD_RAISE',
      triggerCondition:rule.trigger,passCondition:rule.pass},
    evidenceEpisode:[
      {manuscriptExcerpt:row.before,reviewComment:row.advisorComment,verdict:'BLOCK',
        excerptVerified:false,exception:false,paperMeta:{revisionRole:'before',...context}},
      {manuscriptExcerpt:row.after,reviewComment:row.advisorReevaluation,
        verdict:row.outcome==='resolved'?'PASS':'BLOCK',excerptVerified:false,exception:false,
        paperMeta:{revisionRole:'after',outcome:row.outcome}}
    ]
  };
}

// Compare the submitted evidence, independent of decision state or later
// edits to the bundled wording of a general rule.
function checkDuplicate(input,prior,line){
  if(!prior)return false;
  if(input.draftCriterion.writingRuleId!==prior.draftCriterion?.writingRuleId||
     !isDeepStrictEqual(input.evidenceEpisode,prior.episodes??prior.evidenceEpisode))
    throw new InputError('Conflicting writing pair at line '+line);
  return true;
}

function run(args){
  const [file,flag,dir]=args;
  if(!file?.trim()||file.startsWith('-')||!(args.length===1||
    (args.length===3&&flag==='--apply'&&dir.trim()&&!dir.startsWith('-')&&!dir.includes('://'))))
    throw new InputError('Usage: node engine/tools/propose_writing_pairs.js <pairs.jsonl> [--apply <archive-directory>]');
  const batch=new Map();
  let validated=0;
  for(const [i,raw] of fs.readFileSync(file,'utf8').split(/\r?\n/).entries()){
    if(!raw.trim())continue;
    const input=parse(raw,i+1);
    if(!checkDuplicate(input,batch.get(input.source)?.input,i+1))batch.set(input.source,{input,line:i+1});
    validated++;
  }
  if(!validated)throw new InputError('No writing pairs found.');
  const result={dryRun:!dir,validated,pending:0,skipped:validated-batch.size};
  if(!dir)return result;

  // Opening Store directly avoids automatic recovery/approval in MemoryEngine.
  const store=Store.open(path.resolve(dir));
  const seen=new Map([...store.proposals.values()].map(p=>[p.source,p]));
  const fresh=[];
  for(const {input,line} of batch.values()){
    if(checkDuplicate(input,seen.get(input.source),line))result.skipped++;
    else fresh.push(input);
  }
  for(const input of fresh){propose(store,input);result.pending++;}
  return result;
}

if(require.main===module){
  process.umask(0o077);
  try{console.log(JSON.stringify(run(process.argv.slice(2))));}
  catch(e){
    // File paths and JSON parser exceptions may contain sensitive text.
    console.error(e instanceof InputError?e.message:'Cannot read the input or access the local archive.');
    process.exitCode=1;
  }
}
