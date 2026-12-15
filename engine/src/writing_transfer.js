'use strict';

// Only the local opening judge receives these fictional L2 minimal pairs.
// The methods reviewer must never treat their details as manuscript evidence.
const transferContrasts=Object.freeze([
  {id:'T05',releaseId:'R05',
    allow:'We infer demand from measured depot stock. Our planner chooses a target stock for that same depot.',
    raise:'We infer demand from measured depot stock. Our planner chooses a target stock for a different depot.',
    check:'Read across paragraphs. Bind observation and target to the same object before allowing a shared role. Never assume a handoff.'},
  {id:'T04',releaseId:'R04',
    allow:'We compare filters with and without a shield. We ask whether the shield reduces noise.',
    raise:'We compare filters with and without a shield. We ask whether cooling reduces noise.',
    check:'The changed operation must answer the question. The conditions matched in training are a separate scientific issue.'},
  {id:'T06',releaseId:'R06',
    allow:'We retain the existing fare estimate. A queue surcharge adjusts that fare for waiting time.',
    raise:'We combine a fare model and a queue model.',
    check:'Allow a legible base and change. Do not demand an inventory of original parts. Keep a distinct question about testing the change.'}
].map(row=>Object.freeze(row)));

const ambiguity=/\b(?:contradict\w*|inconsistent|incompatible|conflict\w*|ambiguous units?|mismatch\w*)\b|矛盾|冲突|不一致|不匹配|不相容/u;
const doubt=/\b(?:not|no|never|cannot|can['’]t|neither|nor|unclear|unknown|unspecified|unresolved|perhaps|might|may|could|hypothetical\w*|would|instead|wrong|incorrect\w*|except|fails?|uncertain)\b|不会|未能|并未|不设|不予|不以|未设|不将|不曾|从不|不作|不明|并非|没有|尚未|不能|无法|可能|未必|未给|不再|从未|不涉及|并不|不是|不表示|却|存疑/u;
const different=/\b(?:another|other|different|separate|unrelated|elsewhere|respectively|prior work|in contrast|by contrast|whereas)\b|另一|其他|不同的|不同于|无关|相比之下|以往|相反/u;
const contrastScope=/\b(?:training|evaluation|simulated|simulation|simulator|hardware|physical robot|real[ -]world|real robot)\b|训练阶段|评估阶段|仿真|真机|实机/u;
const generic=new Set(('what when which then same these those from this that have they their such also into adds using uses used with after through between under both over without while only change when how each paper model models result estimate estimates measured observed reading input output value target reference desired command signal state rate method planner policy baseline system component controller monitor estimator existing action strategy planner sets reads test whether does study compare compared effect').split(' '));
function terms(s){
  const tokens=(s.match(/[a-z][a-z0-9]+/g)||[]).filter(t=>t.length>=4)
    .map(t=>t.replace(/(?<=[^s])s$/,'')).filter(t=>!generic.has(t));
  for(const h of s.match(/\p{Script=Han}+/gu)||[])
    for(let i=1;i<h.length;i++)tokens.push(h.slice(i-1,i+1));
  return new Set(tokens);
}
function shared(a,b){
  const right=terms(b);
  return [...terms(a)].filter(w=>right.has(w));
}
function linked(a,b,need){
  return shared(a,b).some(t=>need.includes(t));
}

// Keep explicit labels separate even when they share a measurement name.
function mismatch(text){
  const groups=new Map();
  for(const [,en,eid,zh,zid,prefix,label] of text.matchAll(/\b(robot|arm|stage|task|system|device|tank|vehicle|group|cohort|variant|unit|platform|site|depot|chamber|module|station|sensor|dataset|method|reservoir|zone)[ -]([a-z]|\d+)\b|(机械臂|机器人|关节|平台|实验|系统|设备|场景|水库|对象|传感器|模型|分组)\s*([a-z]|\d+|[甲乙丙丁一二三四])|([甲乙丙丁])(?:号)?(机械臂|机器人|关节|平台|实验|系统|设备|场景|水库|对象|传感器|模型|分组)/gu)){
    const noun=en||zh||label,id=eid||zid||prefix;
    if(groups.has(noun)&&groups.get(noun)!==id)return true;
    groups.set(noun,id);
  }
  return /\bleft\b.*\bright\b|\bright\b.*\bleft\b|左.*右|右.*左/u.test(text);
}
function sameSubject(a,b,need){
  const text=a+' '+b;
  if(different.test(text)||mismatch(text))return false;
  const contexts=new Set(text.match(new RegExp(contrastScope,'gu'))||[]);
  return contexts.size<=1 && linked(a,b,need);
}

const measurement=/\b(?:measured|observed|sensed|recorded|logged|readings?|measurements?|telemetry)\b|实测|观测|测得|测量|读数|采集/u;
const infer=/\b(?:infer(?:s|red|ring|ence)?|estimat(?:e|es|ed|ing|ion)|classif\w*|predict\w*|deduc\w*|reconstruct\w*|detect\w*|diagnos\w*|interpret\w*)\b|推断|估计|估算|预测|判定|识别|推测|推算|判断|重建/u;
const command=/\b(?:commands?|issues?|sets?|adjusts?|selects?|outputs?|chooses?|specif(?:y|ies)|computes?|determines?|generates?|prescribes?|assigns?|updates?|plans?)\b.+\b(?:target|set[ -]?point|reference|desired|commanded)\b|(?:设定|给出|生成|下达|输出|选取|规划|指定|调整|更新|选择|设置).*(?:目标|指令|参考值|期望|给定值)/u;
// Sharing only the name of a measured quantity cannot identify its owner.
const quantities=new Set('temperature pressure velocity speed position current voltage displacement angle length force level height intensity power timing energy temperature 温度 压力 速度 位置 电流 电压 位移 角度 高度 水位 功率 目标 目标值 指令'.split(' '));
function roles(a,b,need){
  if(!measurement.test(a)||!infer.test(a)||!command.test(b)||!sameSubject(a,b,need))return false;
  return shared(a,b).some(t=>!quantities.has(t)&&need.includes(t));
}

const variant=/\bwith and without\b\s*(.+)|(?:有无|开启和关闭|加入与不加入|含与不含|有和没有)(.+)/u;
const question=/\b(?:test|examine|ask|assess|evaluate|investigate|determine|study|explore)\s+(?:whether|if)\b|\b(?:does|can)\b.+\?|(?:检验|考察|验证|评估|研究|分析|探究|测试).*是否/u;
const outcome=/\b(?:improv|decreas|increas|boost|help|limit|rais|lower|reduc|affect|chang|prevent|maintain|benefit|enhanc|shorten|avoid|achiev|preserv|keep|cut|speed|slow|stabiliz)\w*\b|提高|提升|降低|减少|缩短|减小|增加|改善|增强|避免|保持|影响|改变|满足|防止/u;
function comparison(a,b,need){
  if(!question.test(b)||!outcome.test(b)||mismatch(a+' '+b))return false;
  const sides=variant.exec(a);
  if(sides){
    const intervention=(sides[1]||sides[2]).split(/[,，;；.!?。？！]|\b(?:to|and|whether|if|in|on|for|using)\b/u)[0];
    if(different.test(a)||!shared(intervention,need).length)return false;
    const test=b.match(question);
    if(a===b&&test.index<sides.index)return true;
    return linked(intervention,b.slice(test.index),need)&&!different.test(b);
  }
  if(a!==b)return false;
  const contrast=a.match(/\b(?:add(?:ing)?|introduc(?:e|ing)|includ(?:e|ing)|with)\s+(.+?)\b(?:compared (?:with|to)|versus|relative to|against)\b.+?\bwithout\s+(.+)/u);
  return contrast&&linked(contrast[1],contrast[2],need);
}

const preserve=/\b(?:retains?|preserves?|keeps?|retaining|preserving|keeping)\b.+\b(?:base|nominal|original|standard|existing|pretrained|underlying|reference|initial|baseline|prior|conventional)\b|(?:保留|沿用|保持|继承).*(?:原有|现有|名义|基准|基线|基础|初始|原始|既有)/u;
const added=/\b(?:adds?|adding|adapts?|learns?|learning|adjusts?|adjusting|refin(?:e|es|ing)|corrects?|correcting|modif(?:y|ies|ying)|updates?|updating)\b.+\b(?:corrections?|adaptations?|offsets?|residuals?|adjustments?|compensation|increments?|for|to|using|based|according)\b|(?:叠加|学习|增加|新增|添加|引入|修正|校正|补偿|调整).*(?:修正|补偿|调整|校正|偏差|增量|残差|用于|以|根据)/u;
const roleNeed=/\b(?:inherit\w*|provenance|originality|distinguish|addition\w*|baseline|added|underlying|retained|existing|inherited|novel\w*|backbone)\b|继承|沿用|区分|基础|基线|新增|原有|改动|改进|创新|哪些部分/u;
const separateNeed=/\b(?:why|mechanism by which|rationale|assumptions?|failure|caus\w+ effect|improv\w*|ablation|compared|compare|proof|priority|cite|attribution|claims? (?:to be )?(?:new|novel)|first to)\b|为何|为什么|原因|动机|是否|消融|前提|条件|对照|证明|优先权|引用|宣称|首次/u;
function baseChange(a,b,need){
  if(!roleNeed.test(need)||separateNeed.test(need)||!preserve.test(a)||!added.test(b))return false;
  if(mismatch(a+' '+b)||different.test(a+' '+b))return false;
  if(a!==b)return sameSubject(a,b,need);
  return shared(a,need).length>0&&/\b(?:while|and|by|then|plus|but)\b|同时|并|另外|再|，|；/u.test(a);
}
const checks=[
  {kind:'interface',ids:['R05'],test:roles,check:'T05',
    reason:'The opening already links observations and inference to a distinct target for the same subject. Leave implementation details to the methods review.'},
  {kind:'comparison',ids:['R04'],test:comparison,check:'T04',
    reason:'The opening already poses the comparison and names the outcome. Check how the variants were matched in the science review.'},
  {kind:'logic',ids:['R06','R03'],test:baseChange,check:'T06',
    reason:'The opening already states what is retained and what is changed. Repeating those roles adds no new inference. The value of the change is a separate comparison question.'}
];
function checkOpening(q,row,opening,clean){
  if(row?.verdict!=='bridge'||!opening||!Object.hasOwn(opening,q?.anchor))return;
  const rule=checks.find(c=>row.kind===c.kind&&c.ids.includes(row.releaseId));
  if(!rule||typeof row.reason!=='string'||!row.reason.trim())return;
  const need=clean([row.reason,q.issue,q.expectation].filter(Boolean).join(' '));
  if(ambiguity.test(need)||typeof opening[q.anchor]!=='string')return;
  const ids=Object.keys(opening),i=ids.indexOf(q.anchor);
  const cited=new Set([q.anchor,...(Array.isArray(row.refs)?row.refs:[])]);
  const lines=[];
  for(const j of [i-1,i,i+1]){
    const key=ids[j];
    if(!key||!cited.has(key)||typeof opening[key]!=='string')continue;
    const text=clean(opening[key]);
    if(!text||ambiguity.test(text)||doubt.test(text))return;
    for(const body of text.split(/(?<=[.!?;])\s+|(?<=[。？！；])/u))if(body)lines.push({key,body});
  }
  for(let j=0;j<lines.length;j++){
    const a=lines[j];
    for(const b of [a,lines[j+1]]){
      if(!b||a.key!==q.anchor&&b.key!==q.anchor)continue;
      let hit;
      if(rule.test===roles&&a===b){
        // Both roles in one sentence still need distinct clauses.
        const halves=a.body.split(/\s+(?:while|and (?:the |our )?(?:planner|controller|policy)|whereas)\s+|[,，]|(?:而|同时)/u);
        hit=halves.some((h,k)=>k&&roles(halves[k-1],h,need));
      }else hit=rule.test(a.body,b.body,need);
      if(hit)return {reason:rule.reason,check:rule.check,refs:[...new Set([a.key,b.key])]};
    }
  }
}
module.exports={checkOpening,transferContrasts};
