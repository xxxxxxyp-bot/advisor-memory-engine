'use strict';
// Offline usage (Node 18+ and system unzip):
// node engine/tools/profile_writing_corpora.js /path/to/downloads > docs/writing-corpus-profile.json
// Input names: cars.zip, edit_labels_train.jsonl, review_comments.jsonl, paper_edits.jsonl.
const fs=require('node:fs');
const path=require('node:path');
const {createInterface}=require('node:readline');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');

const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const increment=(counts,key)=>{counts[key]=(counts[key]||0)+1;};
function check(ok){if(!ok)throw Error('Unexpected corpus format');}

function cars(file){
  // This release uses simple, flat <step> elements inside <fulltext>.
  // No extraction to disk or XML entity expansion.
  const xml=execFileSync('unzip',['-p',file,'*.xml'],{encoding:'utf8',maxBuffer:Infinity,stdio:['ignore','pipe','ignore']});
  const steps={'1':0,'2':0,'3':0},presence={'1':0,'2':0,'3':0},sets={},transitions={};
  const sequences=new Set();
  let documents=0,backward=0,revisited=0,linear=0;
  for(const [,body] of xml.matchAll(/<fulltext>([\s\S]*?)<\/fulltext>/g)){
    const moves=Array.from(body.matchAll(/<step>\s*([123])[a-z]\s*<\/step>/g),m=>m[1]);
    check(moves.length>0&&moves.length===body.match(/<sentence>/g)?.length&&moves.length===body.match(/<step>/g)?.length);
    for(const m of moves)increment(steps,m);
    const set=[...new Set(moves)].sort();
    for(const m of set)increment(presence,m);
    increment(sets,set.join(''));
    const seq=moves.filter((m,i)=>m!==moves[i-1]);
    for(let i=1;i<seq.length;i++)increment(transitions,seq[i-1]+'->'+seq[i]);
    if(seq.some((m,i)=>i&&m<seq[i-1]))backward++;
    if(seq.length>set.length)revisited++;
    if(seq.join('')==='123')linear++;
    sequences.add(seq.join(''));
    documents++;
  }
  check(documents===50&&documents===xml.match(/<fulltext>/g)?.length);
  return {
    source:'CaRS-50, Charles Lam and Nonso Nnamoko, 2025. Derived counts from XML step annotations.',
    doi:'10.17632/kwr9s5c4nk.1',url:'https://data.mendeley.com/datasets/kwr9s5c4nk/1',
    license:'CC BY 4.0',licenseUrl:'https://creativecommons.org/licenses/by/4.0/',
    archiveSha256:digest(file),documents,annotatedSentences:Object.values(steps).reduce((a,b)=>a+b,0),
    method:'Count the first digit of each step. For order statistics, collapse adjacent equal digits within each document. A backward step decreases the digit. A revisit returns to a digit after a different digit. These counts describe order only and carry no quality judgment.',
    sentencesByPrefix:steps,documentsByPrefix:presence,documentsByExactPrefixSet:sets,
    distinctCollapsedSequences:sequences.size,documentsExactly123:linear,
    documentsWithBackwardStep:backward,documentsRevisitingPrefix:revisited,transitionCounts:transitions
  };
}

async function* lines(file){
  const input=fs.createReadStream(file,{encoding:'utf8'});
  const reader=createInterface({input,crlfDelay:Infinity});
  try{for await(const line of reader)if(line)yield line;}
  finally{reader.close();input.destroy();}
}

async function aries(dir){
  const train=path.join(dir,'edit_labels_train.jsonl');
  const docs=new Map(),mappings=new Map();
  // Build the allowlist before reading either shared file. Each train row
  // in this release points at a single positive edit and has no negatives.
  for await(const line of lines(train)){
    const t=JSON.parse(line);
    check(t.split==='train'&&t.annotation==='synthetic'&&typeof t.doc_id==='string'&&Number.isInteger(t.comment_id));
    check(t.positive_edits.length===1&&Number.isInteger(t.positive_edits[0])&&t.negative_edits.length===0);
    const key=t.doc_id+':'+t.comment_id;
    check(!mappings.has(key));
    mappings.set(key,{doc:t.doc_id,edit:t.positive_edits[0]});
    if(!docs.has(t.doc_id))docs.set(t.doc_id,new Set());
    docs.get(t.doc_id).add(t.positive_edits[0]);
  }
  check(mappings.size>0);
  const connected=new Set();
  // Require the published metadata prefix. Never fall back to decoding
  // unknown rows or inspecting comments from a different split.
  for await(const line of lines(path.join(dir,'paper_edits.jsonl'))){
    const m=/^\s*\{\s*"doc_id"\s*:\s*"([\w-]+)"/.exec(line);
    check(m);
    const allowed=docs.get(m[1]);
    if(!allowed)continue;
    for(const e of JSON.parse(line).edits){
      if(!allowed.has(e.edit_id))continue;
      const key=m[1]+':'+e.edit_id;
      check(!connected.has(key));
      connected.add(key);
    }
  }
  const terms={
    introduction:/\bintroduction\b/i,
    relatedWork:/\brelated[ -]+work\b/i,
    motivation:/\bmotivation\b/i
  };
  const hits={introduction:0,relatedWork:0,motivation:0};
  const comments=new Set(),joinedDocs=new Set(),matchedDocs=new Set();
  let joined=0,any=0;
  for await(const line of lines(path.join(dir,'review_comments.jsonl'))){
    const m=/^\s*\{\s*"comment_id"\s*:\s*(\d+)\s*,\s*"doc_id"\s*:\s*"([\w-]+)"\s*,\s*"annotation"\s*:\s*"([\w-]+)"/.exec(line);
    check(m);
    const key=m[2]+':'+m[1],mapping=mappings.get(key);
    if(!mapping||m[3]!=='synthetic')continue;
    check(!comments.has(key));
    comments.add(key);
    if(!connected.has(mapping.doc+':'+mapping.edit))continue;
    const {comment}=JSON.parse(line);
    check(typeof comment==='string');
    joined++;
    joinedDocs.add(mapping.doc);
    let found=false;
    for(const [name,pattern] of Object.entries(terms)){
      if(pattern.test(comment)){hits[name]++;found=true;}
    }
    if(found){any++;matchedDocs.add(mapping.doc);}
  }
  return {
    source:'Contains information from ARIES (Mike D’Arcy et al., 2024) which is made available under the ODC Attribution License.',
    url:'https://github.com/allenai/aries',publication:'https://aclanthology.org/2024.acl-long.377/',
    license:'ODC-BY 1.0',licenseUrl:'https://opendatacommons.org/licenses/by/1-0/',
    trainLabelsSha256:digest(train),split:'train',annotation:'synthetic',
    trainMappings:mappings.size,trainDocuments:docs.size,matchedCommentIds:comments.size,
    distinctMatchedEditIds:connected.size,joinedMappings:joined,joinedDocuments:joinedDocs.size,
    method:'Use doc_id with comment_id and positive edit_id to join each training alignment. Search only the comment field of joined rows. Count each pattern once per mapping, and deduplicate the union. The synthetic alignments and keyword matches do not establish human endorsement, edit quality or section location.',
    patterns:Object.fromEntries(Object.entries(terms).map(([name,re])=>[name,re.toString()])),
    matchingMappingsByPattern:hits,matchingMappingsAny:any,matchingDocumentsAny:matchedDocs.size
  };
}

async function main(){
  if(process.argv.length!==3){console.error('Usage: node engine/tools/profile_writing_corpora.js <downloads-directory>');process.exitCode=1;return;}
  const dir=path.resolve(process.argv[2]);
  const report={scope:'Derived aggregate statistics only. No manuscript text, review text, individual identifiers or model judgments.',
    cars:cars(path.join(dir,'cars.zip')),aries:await aries(dir)};
  console.log(JSON.stringify(report,null,2));
}

// JSON parser exceptions can quote private content. Keep diagnostics generic.
main().catch(()=>{console.error('Cannot profile these downloads. Check the four input files, release schemas and system unzip.');process.exitCode=1;});
