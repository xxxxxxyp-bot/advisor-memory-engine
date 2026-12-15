'use strict';

// The opening reader owns the question. An editor may consolidate two
// occurrences of the same repair, but may not change what it should explain.
const text=s=>typeof s==='string'&&!!s.trim();
const purposes=new Set(['interface','logic','comparison','scope']);
const firstRead=[
  'For every question also give purpose: "interface" for information flow or distinct input, inference and action roles, "logic" for a missing rationale, "comparison" for an empirical contrast, or "scope" for boundaries. Spell out the missing relation in expectation.',
  'Trace how information becomes a decision. If a representation is described as shared, can the reader tell what is observed, what is inferred, what can be changed, and whether the inference actually enters a decision? Never assume a direct connection. Keep an unresolved dependency distinct from a question about evaluating a method. Do not ask for a comparison in place of an explanation. Allow roles that are already clear.',
  'Use only an exact excerpt from ONE text block for quote. Copy the anchor and rule ID from the supplied keys. Do not copy format placeholders.'
].join('\n');
const reader=[
  'Judge each original purpose independently. Interface, explanatory rationale, empirical contrast and scope serve different revisions even at the same words. A comparison cannot explain how information becomes an action. Another question about performance cannot settle that dependency. Distinguish natural deferral of implementation from a missing conceptual role.',
  'When the primary need is an interface, look for a local explanation of the observed inputs, inference, and distinct outputs. If a connecting role is needed here, use kind "interface" and verdict "bridge" with gain, knownRef and known. If allowing it, include knownRef and known copied from the opening to show why. Do not decide an actual dependency exists.',
  'For a duplicate, supply jointEdit describing ONE specific change satisfying both original expectations. The target must be a bridge with the same purpose. Common terminology, a shared paragraph or an overlapping citation cannot justify merging. Give separate decisions when removing either suggestion would leave a distinct improvement unanswered. For items marked standalone choose only allow or bridge. Never renumber IDs.'
].join('\n');
const facts=[
  'The first-reader needs and proposed joint edits are questions, never evidence. For each interface find the actual observed inputs, interpretation, and action outputs independently. If no direct dependency is documented, the distinct roles may still be supported. Cite both ends and explain any boundary in reason. Do not substitute experimental comparisons. Use contradicted or uncertain if the clarification itself is unsupported.'
].join('\n');
const edit=[
  'Satisfy the stated reading purpose at its original anchor. An interface edit should connect the available observations to what can be inferred, then distinguish the action or target. If a direct connection is undocumented, describe only the supported parallel roles or ask the author to clarify the connection. Never infer an unavailable data path. A performance comparison cannot substitute for these roles.',
  'Keep the reader’s order. Do not introduce method acronyms, protocol counts, or named variants before their definitions. Distinguish a component inside a method from an experimentally tested baseline unless the sources explicitly identify them as identical. Focus on a conceptual relation that matters here.'
].join('\n');

function purposeOf(row){
  if(purposes.has(row.purpose))return row.purpose;
  // Backwards-compatible hint. A hint can prevent a merge, never create
  // a review question, evidence, or an approval.
  const need=[row.issue,row.expectation].join(' ');
  const input=/\b(?:observ\w+|measur\w+|sensor\w*|sens(?:e|ing)|perception|estimat\w+|inference|inputs?|signals?)\b|测量|观测|感知|估计|输入|信号/iu;
  const output=/\b(?:commands?|targets?|outputs?|actions?|decisions?|controls?|controller|planner|actuation|setpoints?)\b|控制|目标|动作|指令|输出|决策/iu;
  const compare=/\b(?:ablation|compar\w+|baseline|outperform\w*)\b|比较|消融|对照|基线/iu;
  if(!compare.test(need)&&input.test(need)&&output.test(need))return 'interface';
}

// Accept an integer serialized as a decimal string, never a floating point
// approximation, sign, leading zeros, missing id or arbitrary coercion.
function sameId(raw,id){
  return Number.isSafeInteger(id)&&id>=0&&(raw===id||raw===String(id));
}
function repair(row,item,rows,items){
  const protectedRole=item.purpose==='interface';
  if(row.verdict==='bridge'&&item.purpose&&row.kind!==item.purpose&&
      (protectedRole||row.kind==='comparison'||item.purpose==='comparison'))
    return 'The bridge changes the original purpose. Reconsider the original need independently.';
  if(protectedRole&&row.verdict==='allow'&&!row.localAnswer)
    return 'Identify the existing phrasing that makes this role clear or justifies deferral, with knownRef and verbatim known. Otherwise supply a bridge with its distinct gain.';
  if(row.verdict!=='duplicate')return;
  const target=rows.get(row.target),other=items.find(i=>i.id===row.target);
  if(!other||target?.verdict!=='bridge'||row.kind!==target.kind||
     other.purpose&&target.kind!==other.purpose||
     item.purpose&&item.purpose!==row.kind)
    return 'There is no surviving bridge with the same editing purpose. Decide this question on its own.';
  if(!text(row.jointEdit)||!row.refs.some(ref=>target.refs.includes(ref)))
    return 'The proposed merge lacks a common revision or supporting passage. Decide this question on its own.';
}

// A full-text reader cannot rescue a missed editorial decision. Retry only
// the conflicting items while the view is still sealed to the opening.
function checkDecisions(items,rows,issues){
  const failures=[];
  for(const item of items){
    const row=rows.get(item.id);
    if(!row)continue;
    const message=repair(row,item,rows,items);
    if(message)failures.push({item,row,message});
  }
  for(const {item,row,message} of failures){
    rows.delete(item.id);
    issues.set(item.id,message);
    item.standalone=true;
    item.priorDecision={verdict:row.verdict,kind:row.kind,...(row.verdict==='duplicate'?{target:row.target}:{})};
  }
}

function wrongEdit(item,row){
  if(item.kind!=='interface'||!text(row.comment))return;
  const outcome=/\b(?:outperform\w*|baseline|ablation|compar(?:e|ison|ing)|versus|whether.+improv\w*)\b|对比|比较|消融|基线|能否提高/iu;
  if(outcome.test(row.comment))
    return 'Explain the interface using only supported roles. Remove performance comparisons and experimental questions. If no distinct explanation is possible return unsupported.';
}

// Some PDFs split a sentence into separate line blocks. Recover the exact
// original passage only if it is a unique, continuous two-block span in
// the visible prefix. The cited anchor must be one of its two addresses.
function visibleSpan(visible,anchor,quote,sourceQuote){
  const entries=Object.entries(visible);
  let found;
  for(let i=1;i<entries.length;i++){
    const [left,a]=entries[i-1],[right,b]=entries[i];
    const pair=a+'\n'+b;
    const match=sourceQuote(pair,quote);
    if(!match)continue;
    const start=pair.indexOf(match),end=start+match.length;
    if(start>=a.length||end<=a.length+1)continue;
    if(found||pair.lastIndexOf(match)!==start)return;
    const parts=[{ref:left,quote:a.slice(start)},{ref:right,quote:b.slice(0,end-a.length-1)}];
    if(parts.every(p=>/\p{L}/u.test(p.quote)))found=parts;
  }
  const cited=found?.find(p=>p.ref===anchor);
  if(!cited)return;
  const primary=found[0].quote.length>=found[1].quote.length?found[0]:found[1];
  return {anchor:primary.ref,quote:primary.quote,quoteParts:found};
}

module.exports={firstRead,reader,facts,edit,purposeOf,sameId,checkDecisions,wrongEdit,visibleSpan};
