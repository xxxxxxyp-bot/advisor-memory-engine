'use strict';
const {checkConsistency}=require('./writing_consistency');
const qualityJudge=[
  'Test marginal value before choosing bridge. Read the strongest local answer across the opening, including hyphenated lines and neighboring blocks. For each bridge supply a field gain: the concrete distinction or inference a reader will acquire from this edit. If the existing passage already names the underlying operation and its correction or purpose, allow it. A request to relabel old and new parts, catalogue provenance, or restate a mechanism is not a gain. Keep a distinct unanswered empirical question if justified.',
  'For each bridge also include known: a phrase copied exactly from one opening block, and knownRef: its ID. Choose the most relevant existing explanation. Test whether the added statement would change what a reader can infer from it. A descriptive paper need not run an ablation of every step. Ask for an internal comparison only when it matters to an actual research claim or design choice here. The transfer contrasts are fictional. Apply their distinction across wording or paragraph boundaries, never their facts.'
].join('\n');
const qualityEditor=[
  'Deliver the frozen reading gain, once. For each comment include a field addition: name the newly inferable relation, not an editing instruction. If the proposed edit amounts to rephrasing the opening, return unsupported with a reason instead. Never add internal notes, evidence IDs or generic advice. Prefer one directly usable insertion in the language of the manuscript.',
  'Only passages are evidence for later facts. Open scientific questions are fallible constraints, not a source of facts. Do not resolve them in a suggested insertion. Matched evaluation does not establish identical training data, hyperparameters or weights. Frozen parameters do not imply constant output. Never claim a sole difference or isolated causal effect in an editorial instruction, example or impact. For a comparison use a neutral question contrasting the named variants and outcomes in the tested setting. Omit assumptions about controls and data parity.'
].join('\n');
const normalize=s=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
const present=s=>typeof s==='string'&&!!normalize(s);
function gainRecord(row,opening,sourceQuote){
  if(row.verdict!=='bridge')return {};
  const {knownRef,known,gain}=row;
  const quote=typeof knownRef==='string'&&Object.hasOwn(opening,knownRef)&&present(known)&&sourceQuote(opening[knownRef],known);
  if(!quote||!present(gain)||normalize(quote)===normalize(gain))
    return {revision:'For a bridge supply knownRef and known copied exactly from that opening block, plus gain describing a distinct new inference. Otherwise allow or merge.'};
  return {benefit:Object.freeze({knownRef,known:quote,gain})};
}

function planEdit(q,item,science){
  const {matches}=checkConsistency({refs:Object.keys(item.passages)},science,item.passages);
  const relevant=matches.filter(m=>m.sharedRefs.length||m.concerns.length);
  q.consistency={links:relevant.map(m=>({id:m.id,refs:m.sharedRefs,concerns:m.concerns})),checks:[]};
  const openQuestions=relevant.map(m=>({id:m.id,question:science[m.index].comment}));
  return {...item,benefit:q.reader.benefit,openQuestions};
}
function inspectEdit(q,r,item,science,opening){
  const check=checkConsistency(r,science,item.passages);
  const risks=check.risks.map(({code,related,reason})=>({code,reason,related:related.map(i=>science[i].id)}));
  let revision=check.revision;
  const before=Object.values(opening).map(normalize).join('');
  if(!present(r.addition)||before.includes(normalize(r.addition))||present(r.comment)&&before.includes(normalize(r.comment))){
    revision+=' Supply a distinct addition supported by the passages. If it restates the opening, return unsupported with the reason.';
    risks.push({code:'no-gain',reason:'The new inference is absent or repeats the opening.'});
  }
  q.consistency.checks.push({risks});
  if(revision)return {revision:revision.trim()};
  return {addition:r.addition};
}
module.exports={qualityJudge,qualityEditor,gainRecord,planEdit,inspectEdit};
