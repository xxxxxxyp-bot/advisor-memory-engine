'use strict';

// Compare a proposed edit with the still-open scientific requests. Neither
// the requests nor model rationales are evidence for manuscript facts.
const clean=s=>String(s??'').normalize('NFKC').replace(/(\p{L})-\s*\n\s*(?=\p{L})/gu,'$1')
  .replace(/[‐‑–—]/g,'-').replace(/\s+/g,' ').trim();
const refsOf=h=>[...new Set([h.anchor,...(Array.isArray(h.refs)?h.refs:[]),
  ...(Array.isArray(h.evidenceRefs)?h.evidenceRefs:[])].filter(r=>typeof r==='string'))];
const prose=h=>[h.comment??h.text,h.impact??h.rationale].filter(v=>typeof v==='string');
const tags={
  'training-data':/\b(?:demos?|demonstrations?|train(?:ing)? (?:examples?|data(?:sets?)?|sets?|samples?|corpus)|data splits?)\b|示范|演示数据|训练(?:数据|样本|集)|数据划分/i,
  'model-fit':/\b(?:(?:trained |model |network |learned |loss )weights?|checkpoints?|optimizer|learning rates?|training (?:runs?|seeds?|schedule|duration)|hyperparameters?)\b|权重|优化器|学习率|训练(?:过程|次数|策略)|超参数/i,
  configuration:/\b(?:confound\w*|controlled (?:variables?|factors?)|other (?:factors?|settings?)|ablation|matched variants?)\b|混杂因素|控制变量|其他设置|消融/i,
  'state-response':/\b(?:actions?|commands?|endpoints?|outputs?|setpoints?|target positions?)\b|动作|指令|端点|输出|设定值/i,
  comparison:/\b(?:compar\w+|variants?|baselines?|paired|methods?|polic(?:y|ies))\b|比较|对比|两组|变体|基线|配对|策略/i,
  'state-estimation':/\b(?:measurement|observer|sensor|estimat(?:or|e|ion)|inference|calibration)\b|测量|传感器|估计|估算|标定/i
};
function topics(s){
  return Object.keys(tags).filter(k=>tags[k].test(s));
}
function related(edit,science,entries){
  const refsForEdit=new Set([...refsOf(edit),...entries.map(([k])=>k)]);
  const subject=topics([...prose(edit),...entries.map(([,v])=>v)].join(' '));
  const matches=[];
  science.forEach((hit,index)=>{
    if(!hit||hit.writingRuleId||hit.category==='submission'||['drop','resolved','rejected','duplicate'].includes(hit.status))return;
    const refs=refsOf(hit);
    const concerns=topics(prose(hit).join(' '));
    const sharedRefs=refs.filter(r=>refsForEdit.has(r));
    const overlap=subject.filter(t=>concerns.includes(t));
    // One generic word like "method" is not a link. With disjoint blocks
    // require two matching concepts so a topic can guide, but not veto.
    if(sharedRefs.length||overlap.length>=2&&overlap.some(t=>['training-data','model-fit','configuration'].includes(t)))
      matches.push({index,id:hit.id??index,refs,sharedRefs,topics:overlap,concerns});
  });
  return matches;
}

const some=(...patterns)=>s=>patterns.some(p=>p.test(s));
const singleFactor=some(
  /\b(?:differ(?:s|ed|ing)?|var(?:y|ies|ied|ying)) (?:only|solely|exclusively) (?:by|in|on|with|from)\b/i,
  /\b(?:only|solely) differ(?:s|ed|ing)? (?:by|in|on|with)\b|\b(?:chang(?:e|es|ing)|varying|toggle|toggling) only (?:the |a )/i,
  /\b(?:only|sole|single) (?:difference|change|distinction|varying factor|independent variable)\b/i,
  /\b(?:otherwise identical|identical (?:except|apart|in every|in all)|without changing anything else)\b/i,
  /\b(?:(?:everything|all) else|all (?:other|remaining) [^,.:;]+) (?:(?:is|are|was|were|being|held|kept|left) )*(?:equal|constant|matched|unchanged|fixed|identical|the same)\b/i,
  /\b(?:isolat(?:es?|ing) the (?:effect|contribution|impact)|attribut(?:ed|able) (?:only|solely|exclusively) to)\b/i,
  /唯一(?:的)?(?:区别|差异|变化|不同|变量|改动)|(?:区别|差异|不同)(?:仅仅?|只)(?:在于|是)/,
  /(?:只|仅)(?:改变|变化|更改|改动|切换|增加|添加|移除|引入|相差|差在|在[^,。;]*不同)/,
  /(?:其余|其他|其它)(?:所有|的)?(?:条件|配置|参数|因素|设置|变量|部分|方面)(?:都|均|全部|完全|保持)*(?:一致|相同|不变)|完全归因于/
);
const trainingParity=some(
  /\b(?:same|identical|shared|common|matching) (?:set of )?(?:training (?:sets?|data(?:sets?)?|corpus|examples?|samples?|protocols?|conditions?|schedules?|runs?)|demonstrations?|demos?|weights?|checkpoints?|learned parameters)\b/i,
  /\b(?:training (?:sets?|data(?:sets?)?|protocols?|conditions?|schedules?)|demonstrations?|checkpoints?|weights?) (?:are |were |remain |remained )?(?:shared|identical|the same|matched)\b/i,
  /\btrained (?:on|with|using) (?:the )?(?:same|identical|shared) (?:data|examples|samples|corpus)\b/i,
  /(?:共享|共用|相同|同一|一致)(?:的|组|批|套|份)*(?:训练(?:数据|集|过程|配置|参数)|示范|演示数据|权重|模型参数)/,
  /(?:训练(?:数据|集|设置|参数)|示范数据|权重)(?:均|都|完全|保持)*(?:相同|一致|共享|共用)/
);
const constantOutput=some(
  /\b(?:fix(?:es|ed|ing)?|constant|invariant|unchanging|same) (?:the |a )?(?:nominal |base |target )?(?:actions?|outputs?|commands?|endpoints?|predictions?|setpoints?)\b/i,
  /\b(?:action|output|command|endpoint|prediction|setpoint)s? (?:is |are |remain |remains |stay |stays |held |kept )*(?:fixed|constant|invariant|unchanged)\b/i,
  /(?:固定|恒定|不变|相同)(?:的|了)?(?:名义|标称|目标|基准)?(?:动作|输出|指令|端点|预测)/,
  /(?:动作|输出|指令|端点|预测)(?:保持|始终|是|为|的)*(?:固定|恒定|不变|相同)/
);
const rules=[
  {code:'single-factor',concerns:['training-data','model-fit','configuration'],test:singleFactor,
    reason:'Evaluation pairing alone cannot establish a single-factor intervention. Name the compared variants and ask what changes on the measured outcomes. Omit claims that everything else was identical or that one effect was isolated.'},
  {code:'training-parity',concerns:['training-data','model-fit'],test:trainingParity,
    reason:'Shared evaluation conditions do not establish identical training data or weights. Omit unverified parity and leave the training question to methods review.'},
  {code:'constant-output',concerns:['state-response'],
    test:(s,context)=>constantOutput(s)&&/\b(?:frozen|freezing|fixed (?:weights|parameters|policy))\b|冻结|参数固定/i.test(context),
    reason:'Frozen parameters do not imply a constant output across inputs. Say what the component computes or supplies without claiming the resulting action is fixed.'}
];

// Work sentence by sentence. A question at the end of an edit cannot
// excuse an assertion in the instruction or its accompanying impact.
function assertions(s){
  return clean(s).split(/(?<=[。！？?!；;])|(?<=\.["'”’]?)\s+|\s+but\s+|但(?:是)?/iu)
    .map(t=>t.replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/g,'')).filter(t=>t&&
      !/[?？]$/.test(t)&&
      !/\b(?:if|whether|assuming|hypothetical(?:ly)?|suppos(?:e|ing)|might|could|would|unclear|unknown|not|never|avoid|without (?:assuming|implying|claiming)|no evidence|cannot|can't|don't)\b|(?:假如|假设|若|如果|是否|能否|有无|尚未|未知|不能|避免|不得|并非|不应|不要|未必|无法|并不|并没|没有证据|不意味|不表示|不代表|不等于|不说明|不可)/iu.test(t));
}

function checkConsistency(edit,science=[],passages={}){
  const cited=refsOf(edit);
  const entries=Object.entries(passages).filter(([ref,t])=>typeof t==='string'&&(!cited.length||cited.includes(ref)));
  const matches=related(edit,science,entries);
  const source=entries.flatMap(([,s])=>assertions(s)).map(t=>t.toLowerCase());
  const context=[...prose(edit),...entries.map(([,t])=>t)].map(clean).join(' ');
  const risks=[];
  for(const claim of prose(edit).flatMap(assertions)){
    for(const rule of rules){
      if(!rule.test(claim,context))continue;
      const related=matches.filter(m=>m.sharedRefs.length&&m.concerns.some(k=>rule.concerns.includes(k))).map(m=>m.index);
      // A literal, affirmative manuscript statement can support the edit
      // unless the same evidence is under an unresolved scientific query.
      const wording=claim.toLowerCase().replace(/[.。;；]$/u,'');
      if(!related.length&&source.some(s=>s.includes(wording)))continue;
      risks.push({code:rule.code,claim,related,reason:rule.reason});
    }
  }
  return {matches,risks,revision:[...new Set(risks.map(r=>r.reason))].join(' ')};
}

module.exports={checkConsistency};
