'use strict';
// A local pass must be demonstrable in the cited opening paragraph itself.
// These predicates deliberately leave diagrams, vague references to other
// sections, and qualified or conflicting accounts to a human/model reader.
const clean=t=>t.normalize('NFKC').replace(/(\p{L})-\s*\n\s*(?=\p{L})/gu,'$1').replace(/\s+/g,' ').trim().toLowerCase();
const sentences=s=>s.split(/(?<=[.!?])\s+|(?<=[。？！])/u);
const unresolved=/\b(?:unspecified|unclear|unknown|contradict\w*|inconsistent|hypothetically|might|could|not|never|neither|whether or not)\b|不明|尚未|未能|并非|可能|矛盾|无法|不一致/u;
const content=t=>new Set((t.match(/[a-z]{4,}/g)||[]).filter(w=>
  !['this','that','from','with','into','while','using','same','each','both','under','only','about','here','their','which','between','whether','would'].includes(w)));
function overlap(a,b){
  const words=content(b);
  const shared=[...content(a)].filter(w=>words.has(w));
  if(shared.length>=2)return true;
  const chars=new Set(b.match(/\p{Script=Han}/gu)||[]);
  return [...new Set(a.match(/\p{Script=Han}/gu)||[])].filter(c=>chars.has(c)).length>=4;
}

function rolePair(lines,need){
  for(const [i,line] of lines.entries()){
    const sensing=/\b(?:uses?|reads?|observes?|takes?|consumes?)\b.+\b(?:measured|observed|actual|sensed|recorded)\b.+\b(?:infer\w*|estimat\w*|interpret\w*|classif\w*|predict\w*)\b|\b(?:infer\w*|estimat\w*|interpret\w*|predict\w*)\b.+\b(?:from|using)\b.+\b(?:measured|observed|sensed)\b|(?:利用|使用|读取|根据).*(?:测得|实测|观测).*(?:推断|估计|解释|分类|预测)/u;
    if(!sensing.test(line))continue;
    for(const pair of [line,line+' '+(lines[i+1]||'')]){
      if(unresolved.test(pair)||!overlap(pair,need))continue;
      if(/\b(?:commands?|issues?|sets?|adjusts?|selects?|outputs?)\b.+\b(?:target|setpoint|reference|desired|commanded)\b|(?:下达|输出|设定|调整).*(?:目标|指令|参考值)/u.test(pair))return pair;
    }
  }
}
function comparison(lines,need){
  for(const line of lines){
    if(unresolved.test(line)||!overlap(line,need))continue;
    const explicit=/\b(?:test|examine|ask|assess|evaluate|investigate|determine)\s+whether\b|\bdoes\b.+\?|(?:检验|考察|验证|评估|研究).*是否/u;
    if(!explicit.test(line))continue;
    if(/\bwith and without\b|(?:有无|加入与不加入|开启和关闭)/u.test(line))return line;
    const contrast=line.match(/\b(?:add(?:ing)?|introduc(?:e|ing)|includ(?:e|ing)|with)\s+(.+?)\b(?:compared (?:with|to)|versus|relative to|against)\b.+?\bwithout\s+(.+)/u);
    if(contrast&&[...content(contrast[2])].some(w=>content(contrast[1]).has(w)))return line;
  }
}

const {checkOpening,transferContrasts}=require('./writing_transfer');
function explicitEvidence(q,row,opening){
  return checkOpening(q,row,opening,clean);
}
function explicitPass(q,row,opening,{generalize=false}={}){
  if(generalize)return explicitEvidence(q,row,opening)?.reason;
  if(row.verdict!=='bridge'||!Object.hasOwn(opening,q.anchor))return;
  const body=clean(opening[q.anchor]);
  const need=clean(row.reason);
  if(unresolved.test(body)||/\b(?:contradict\w*|inconsistent|incompatible|conflicting|ambiguous units?)\b|矛盾|冲突|不一致/u.test(need))return;
  const lines=sentences(body);
  if(row.kind==='interface'&&row.releaseId==='R05'&&rolePair(lines,need))
    return 'The opening already identifies measured inputs, the inference and the target command. Keep implementation questions in the methods review.';
  if(row.kind==='comparison'&&row.releaseId==='R04'&&comparison(lines,need))
    return 'The opening already states the intervention, alternative and testable question. Check the details of matching the variants in the methods review.';
}
module.exports={explicitPass,explicitEvidence,transferContrasts};
