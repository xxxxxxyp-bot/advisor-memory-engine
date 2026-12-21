'use strict';

// Only operate on the sealed opening and an already grounded editorial need.
// All suggested moves are whole sentences. No invented replacement claims.
const clean=s=>s.replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu,'$1').replace(/\s+/gu,' ').trim();
function sentences(opening,anchor){
  const refs=Object.keys(opening);
  const rows=[];
  let pending='',parts=[];
  for(const ref of refs.slice(refs.indexOf(anchor))){
    const line=clean(opening[ref]);
    if(!line||/^\d+$/.test(line))continue;
    if(/^(?:\d+[.)、]\s|[（(]\d+[）)]|(?:fig(?:ure)?|table)\s*\.?\s*\d+)/iu.test(line))break;
    for(const part of line.split(/(?<=[.!?])\s+(?=[\p{Lu}\p{Script=Han}])|(?<=[。！？])/u)){
      if(!part)continue;
      pending+=(pending&&!/\p{Script=Han}$/u.test(pending)?' ':'')+part;
      parts.push(ref);
      if(!/[.!?。！？]$/u.test(pending)||/\b(?:Fig|Eq|Dr|Sec|Ref|et al)\.$/iu.test(pending))continue;
      rows.push({text:pending,refs:[...new Set(parts)]});
      pending='';parts=[];
    }
  }
  return rows;
}
const task=/^(?:the (?:remaining (?:task|challenge|question)|central (?:problem|question)|key challenge)|to (?:address|overcome|tackle)|this (?:gap|challenge)|为此|针对|尚需|剩余|因此|为解决)/iu;
const approach=/^(?:(?:in this (?:paper|work),? )?we (?:combine|introduce|present|develop|propose|design|integrate)|this (?:work|paper|study) (?:combines|introduces|presents|proposes|integrates)|本文|本研究|我们)/iu;
const validation=/^(?:simulations?\b|experiments?\b|we (?:assess|evaluate|test|validate)\b|to (?:assess|evaluate|test|validate)\b|仿真|实验|试验|为验证)/iu;
function outline(opening,anchor){
  const headings=[];
  for(const [ref,line] of Object.entries(opening)){
    if(ref===anchor)break;
    const m=/^(\d+(?:\.\d+)+)\.?\s+(.+)$/u.exec(clean(line));
    if(m&&!/[。！？.!?]$/u.test(m[2]))headings.push({ref,number:m[1],name:m[2]});
  }
  const parent=x=>x.number.split('.').slice(0,-1).join('.');
  return headings.filter(h=>parent(h)===parent(headings.at(-1)));
}
// When a verified request quotes the opening words of a misplaced
// evaluation sentence, resolve its full extent and one explicit destination.
// A missing or ambiguous match leaves the original verified question intact.
function relocation(item,opening){
  if(item.axis!=='organization'||!Array.isArray(item.refs)||
     !/\b(?:move|relocate|transfer|shift)\b|移到|移至|移入|挪到|移出/iu.test(item.comment))return;
  const phrases=Array.from(item.comment.matchAll(/["“「‘']([^"”」’'\n]+)["”」’']/gu),
    m=>clean(m[1]).replace(/(?:…+|\.{3})$/u,'').trim());
  const source=sentences({[item.anchor]:opening[item.anchor]},item.anchor);
  const candidates=source.filter(s=>phrases.some(t=>t&&s.text.startsWith(t)));
  const moved=candidates[0];
  if(candidates.length!==1||source.at(-1)!==moved||source.length<2||
     !/\b(?:evaluat\w*|validat\w*|reference labels?|ground truth)\b|评估|验证|参考标签|真值/iu.test(moved.text))return;
  const keys=Object.keys(opening);
  const targets=[];
  for(const ref of keys.slice(keys.indexOf(item.anchor)+1)){
    if(!item.refs.includes(ref))continue;
    for(const row of sentences(opening,ref)){
      if(row.refs[0]!==ref||!validation.test(row.text))continue;
      if(/\b(?:evaluate|assess|test|validate)\b|验证|评估|检验/iu.test(row.text))targets.push(row);
    }
  }
  if(targets.length!==1)return;
  const target=targets[0],prior=source.at(-2);
  const clauses=target.text.split(/[;；]\s*/u);
  const split=clauses.length===2&&
    /^(?:simulations?\b|仿真)/iu.test(clauses[0])&&/^(?:real[- ]world|hardware|physical|实物|真机|实机)/iu.test(clauses[1])&&
    /simulat|仿真/iu.test(moved.text);
  const zh=/\p{Script=Han}/u.test(item.comment);
  const label=split?clauses[0]:target.text;
  const instruction=zh?
    '原段写到“'+prior.text+'”为止。将末句“'+moved.text+'”移到后面说明验证范围的段落。'+
      (split?'把“'+label+'”后的分号改为句号，接上移来的句子，再写实机验证。':'放在“'+label+'”之后。')+
      '这样读者先知道评估什么，再了解评价依据。':
    'End the original paragraph with “'+prior.text+'” Move “'+moved.text+'” to the evaluation overview. '+
      (split?'Break the sentence at the semicolon after “'+label+'”. Insert the moved sentence before the hardware discussion.':
        'Insert it after “'+label+'”.')+' Identify what is being evaluated before explaining the reference.';
  return {refs:[...new Set([item.anchor,...target.refs])],steps:[
    {action:'close-source',...prior},{action:'move-sentence',...moved},
    {action:split?'split-at-semicolon':'insert-after',...target,after:label}],comment:instruction};
}

function paragraphPlan(item,opening){
  if(!['organization','contributions','argument','motivation'].includes(item.axis)||
     !Object.hasOwn(opening,item.anchor)||!item.comment)return;
  const move=relocation(item,opening);
  if(move)return move;
  const rows=sentences(opening,item.anchor);
  const problem=rows.findIndex(r=>task.test(r.text));
  const design=rows.findIndex(r=>approach.test(r.text));
  const test=rows.findIndex(r=>validation.test(r.text));
  if(problem<0||design<0||test<0||!rows[problem].refs.includes(item.anchor))return;
  // An evaluation paragraph can also interrupt the problem-to-answer link.
  if(!((design===problem+1&&test===design+1)||(test===problem+1&&design===test+1)))return;
  const headings=outline(opening,item.anchor);
  if(headings.length<2)return;
  const [need,answer,evidence]=[rows[problem],rows[design],rows[test]];
  const refs=[...new Set([...headings.map(h=>h.ref),...need.refs,...answer.refs,...evidence.refs])];
  const sections=headings.map(h=>h.number).join('、');
  const contribution=Object.entries(opening).find(([k,line])=>refs.includes(k)&&/contributions? (?:are|include)|贡献[是为包如]/iu.test(clean(line)));
  const closing=contribution?'，再列贡献':'';
  const zh=/\p{Script=Han}/u.test(item.comment);
  const instructions=zh?[
    '用“'+need.text+'”收束第 '+sections+' 节。先对照这些小节，写清单独解决其中一项后，任务还面临什么困难。',
    '从“'+answer.text+'”另起一段。'+item.comment+' 用一句话说明上一步提供什么、下一步具体使用什么。并列的分析则分别说明它们回答的问题。',
    '另起验证范围段，保留整句“'+evidence.text+'” 将各项验证与对应的研究问题配对'+closing+'。'
  ]:[
    'Close the review with “'+need.text+'” Tie the limits of the preceding strands ('+sections+') to one unresolved requirement.',
    'Start a new paragraph with “'+answer.text+'” '+item.comment+' Identify any shared quantities and which outputs are used downstream. For parallel analyses, state the distinct question each answers.',
    'Move “'+evidence.text+'” into its own paragraph after that explanation. Match each evaluation to a question before listing the contributions.'
  ];
  return {refs,headings,steps:[{action:'close-review',...need},{action:'split-and-connect',...answer},
    {action:'separate-evaluation',...evidence}],comment:instructions.join('\n\n')};
}
module.exports={paragraphPlan,sentences};
