'use strict';

const childProcess=require('node:child_process');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {inferPurposes,coarsePurpose}=require('./mentor_purpose');
const program=path.join(__dirname,'../../native/retrieval/target/release',
  process.platform==='win32'?'advisor-parts.exe':'advisor-parts');

// Role 0 is unknown, 1 is a count. All other IDs are opaque to the planner.
const roles=[null,'sample-count','data-source','data-split','split-size','split-overlap','shared-data',
  'trial-allocation','controller-parameters','parameter-bounds','test-independence','conditional-label',
  'independent-result','balanced-accuracy','confusion-matrix','model-assumption','validation-scope',
  'uncertainty','operating-scope','alternative-method','marker-meaning','metric-population',
  'damage-description','impact-speed','impact-conditions','comparison-conditions','metric-definition'];
const objects=[null,'trial','trajectory','sample','demonstration','specimen','gain','reference','condition'];
const normalize=text=>text.normalize('NFKC').toLowerCase().replace(/[-‐‑–—]/gu,' ').replace(/\s+/gu,' ').trim();
const pair={'(':')','[':']','{':'}','（':'）','【':'】','“':'”','‘':'’','"':'"'};

// All addresses refer to the original JS string. Never split on abbreviations,
// decimals, quoted examples, lists within parentheses or thousands separators.
function sentences(text){
  const tokens=/[()[\]{}（）【】“”‘’"]|(?<!\b(?:figs?|eqs?|sec|sect|ref|no|vs|i\.e|e\.g|et al))\.(?=\s|$)|[?!。！？;；]|(?<!\d),|,(?!\d)|[，、]|\s+(?:and|as well as)\s+|以及|并且|和|及|并(?=说明|解释|列出|报告|给出|确认|指出)/giu;
  const stack=[],result=[];
  let sentence=[],start=0;
  function append(end){
    while(start<end && /\s/u.test(text[start]))start++;
    while(start<end && /\s/u.test(text[end-1]))end--;
    if(end>start)sentence.push({start,end});
  }
  for(const {0:token,index} of text.matchAll(tokens)){
    if(stack.at(-1)===token){stack.pop();continue;}
    if(pair[token]){stack.push(pair[token]);continue;}
    if(stack.length || /[)\]}）】”’]/u.test(token))continue;
    const stop=/^[.?!。！？;；]$/u.test(token);
    append(stop?index+token.length:index);
    if(stop && sentence.length){result.push(sentence);sentence=[];}
    start=index+token.length;
  }
  append(text.length);
  if(sentence.length)result.push(sentence);
  return result;
}

const demand=/^(?:please |also |then |and )*(?:provide|clarify|state|confirm|add|report|indicate|give|specify|describe|list|explain|identify|name|justify|show|discuss|document|distinguish|define|compare|relabel|include|what|why|how|which)\b|^(?:请|建议|需|说明|补充|注明|确认|给出|指出|列出|报告|解释|明确|描述|阐明|区分|定义|对比|标注)/u;
const negative=/^(?:please )?(?:do not|don't|no need to|avoid|no (?:new|additional|extra))\b|^(?:请)?(?:不要|无需|不必|不用)/u;
const conditional=/^(?:if|unless|when applicable|where applicable|provided that)\b|^(?:若|如果|仅当|假如|除非)/u;
const alternative=/\beither\b.*\bor\b|\bor (?:how|state|report|give|explain|provide|show|describe|clarify|indicate|specify)\b|或(?:者)?(?:给出|提供|解释|报告|改为|说明)/u;
const overlap=/\b(?:overlap|disjoint|leakage|excluded|contributed|also (?:occurred|appeared|used)|kept separate|seen during|shared between)\b|重叠|泄漏|泄露|排除|是否参与|是否出现|是否也用于|互斥/u;
const data=/\b(?:data(?:sets?)?|train(?:ing)?|validation|evaluation|testing|test sets?|held out|holdout|fitting|demonstrations?|samples?|recordings?)\b|数据|训练|验证|评测|测试集|留出|样本|示范/u;
const split=/\b(?:splits?|partition(?:s|ed)?|unit of partition|split unit|holdout unit)\b|划分|切分|分割|留出单位/u;
const number=/\b(?:numbers? of|how many|counts?|sample size|repetitions?)\b|数量|样本量|个数|多少|次数/u;
const samples=[
  ['trial',/\b(?:trials?|runs?|attempts?|repetitions?|experiments?|episodes?)\b|试验|试次|实验次数|重复次数/u],
  ['trajectory',/\b(?:trajector(?:y|ies)|recordings?|sequences?)\b|轨迹|序列|录像/u],
  ['demonstration',/\b(?:demonstrations?|demonstrators?|demos?)\b|示范|演示数据/u],
  ['sample',/\b(?:samples?|observations?|instances?|examples?|measurements?|frames?|records?)\b|样本|观测|数据点|帧数/u],
  ['specimen',/\b(?:specimens?|objects?|subjects?|participants?|individuals?|patients?|items?|animals?|devices?|units?)\b|受试|对象|物体|个体|试件|样品/u]
];
const countObject=s=>samples.find(([,pattern])=>pattern.test(s))?.[0];
const countCoordination=/\b(?:number of|how many) (?:\p{L}+ ){0,2}\p{L}+ and (?:trials?|runs?|attempts?|repetitions?)\b|(?:个数|数量)(?:和|及)(?:试验|试次|重复次数)/u;

// Keep comparisons, conditional edits and alternative ways to answer one
// question intact. A reference to a trial count need not ask for that count.
function atomic(s){
  if(conditional.test(s))return [/\b(?:relabel|reclassify|rename)\b|重新标注|改称/u.test(s)?'conditional-label':null];
  if(/\b(?:independent|external|unseen) (?:test|evaluation) (?:results?|scores?|metrics?)\b|独立测试结果/u.test(s))
    return ['independent-result'];
  if(/\b(?:allocation|factorial design|distribution across|allocated across)\b|分配(?:方式|方案|情况)|组合分布/u.test(s) && countObject(s)==='trial')
    return ['trial-allocation'];
  if(/\b(?:comparable|equivalent|same|matched)\b|相同|等效|可比/u.test(s) &&
      /\b(?:impact|damage|failure|collision)\b|损伤|损坏|碰撞/u.test(s))return ['comparison-conditions'];
  if(/\b(?:same|identical|shared)\s+(?:training )?(?:demonstrations?|samples?|data|datasets?)\b|相同的?(?:示范|数据|样本)/u.test(s))
    return ['shared-data'];
  if(/\b(?:test|evaluation|holdout)\b|测试集|评测集/u.test(s) &&
      /\b(?:fitting|model selection|parameter selection|tuning)\b|拟合|模型选择|调参/u.test(s))return ['test-independence'];
  if(data.test(s) && overlap.test(s) && !number.test(s))
    return ['split-overlap',/\bconditions?\b|条件/u.test(s)?'condition':null];
  if(data.test(s) && split.test(s) && /\bsizes? of\b|\bsplit sizes?\b|各集大小|各集规模/u.test(s))
    return ['split-size'];
  if(/\beither\b.*\bor\b|,\s*or (?:state|give|report|explain|provide|describe)\b|或者(?:说明|提供|报告)/u.test(s))return [null];
}

function classify(s,whole){
  if(/\b(?:source|origin|provenance|collection method)\b|来源|采集方法/u.test(s) && (data.test(whole)||countObject(whole)))
    return ['data-source'];
  if(/\b(?:class balanced|balanced) accuracy\b|平衡准确率|均衡准确率/u.test(s))return ['balanced-accuracy'];
  if(/\bconfusion matri(?:x|ces)\b|混淆矩阵/u.test(s))return ['confusion-matrix'];
  if(/\b(?:fidelity|validation range|validated range|validated accuracy)\b|验证精度|保真度|验证范围/u.test(s))return ['validation-scope'];
  if(/\bgains?\b|增益/u.test(s) && !/\b(?:performance|accuracy|relative|absolute) gains?\b|性能增益/u.test(s))
    return ['controller-parameters','gain'];
  if(/\b(?:reference|target|desired|commanded) (?:force|torque|velocity|position|pressure|load)|\bset ?points?\b|参考(?:力|值|速度)|设定值|目标力/u.test(s))
    return ['controller-parameters','reference'];
  if(/\b(?:clipping|saturation|clamping|parameter) (?:bounds?|limits?|thresholds?)\b|限幅|饱和上限|裁剪(?:范围|上下界)/u.test(s))return ['parameter-bounds'];
  if(/\b(?:markers?|symbols?|points?)\b|标记|散点/u.test(s) && /\b(?:depict|represent|show|denote|meaning|indicate)\b|表示|含义|代表/u.test(s))
    return ['marker-meaning'];
  if(/\b(?:which|what|subset of) (?:samples?|observations?|points?|data|measurements?)\b|哪些(?:数据|样本|观测)/u.test(s) &&
      /\b(?:rmse|mae|errors?|metrics?|averages?|scores?)\b|误差|指标|平均值/u.test(whole))return ['metric-population'];
  if(/\b(?:denominators?|unit of analysis|aggregation method|averaging method)\b|分母|统计口径|汇总方法/u.test(s))
    return ['metric-definition'];
  if(/\b(?:operating|validity|applicability) (?:regime|range|domain)|\bscope of (?:application|use)\b|适用(?:范围|条件)|工作范围/u.test(s))
    return ['operating-scope'];
  if(/\b(?:name|naming|identify|identifying|list|specify)\b.*\balternatives?\b|列出替代|指出替代/u.test(s))
    return ['alternative-method'];
  if(/\b(?:assumptions?|hypotheses)\b|假设/u.test(s))return ['model-assumption'];
  if(/\b(?:uncertaint(?:y|ies)|confidence intervals?|error bars?|standard deviation)\b|不确定|标准差|置信区间/u.test(s))
    return ['uncertainty'];
  if(/\b(?:damage|failure mode|breakage|injury)\b|损坏|损伤|破损/u.test(s))return ['damage-description'];
  if(/\b(?:impact|collision|contact) (?:speed|velocity)\b|撞击速度|碰撞速度/u.test(s))return ['impact-speed'];
  if(/\bconditions?\b|条件/u.test(s) && /\b(?:damage|collision|impact|breakage)\b|损伤|碰撞|破损/u.test(whole))
    return ['impact-conditions'];
  if(number.test(s)){
    const object=countObject(s)??(countCoordination.test(whole)?'specimen':null);
    if(object)return ['sample-count',object];
  }
  if(split.test(s) && data.test(whole) && !/\bsplit (?:the )?(?:figure|panel|fig|plot)\b|拆分子图/u.test(s))return ['data-split'];
  return [null,countObject(s)];
}

function cue(s,whole,forced){
  const [role,object]=forced??classify(s,whole);
  return {role:roles.indexOf(role??null),object:objects.indexOf(object??null),
    request:demand.test(s)||/^(?:explaining|justifying|describing|identifying|naming|indicating)\b/u.test(s),
    nominal:!!object && /^(?:the |of |per )?(?:trials?|attempts?|runs?|samples?|observations?|trajectories|repetitions?)\b|^(?:试验|试次|样本|轨迹|重复次数)/u.test(s),
    dependent:negative.test(s)||/^(?:or|including|such as|e\.g\.|i\.e\.|namely|for example|rather than|without)\b|^(?:或|包括|例如|即|而非)/u.test(s)};
}

function prepare(hit){
  const text=typeof hit?.comment==='string'?hit.comment:'';
  const groups=[];
  const manual=typeof hit?.purpose==='string' && hit.purpose.trim() &&
    !(coarsePurpose(hit) && hit.coarsePurpose===hit.purpose);
  for(const chunks of manual?[]:sentences(text)){
    const start=chunks[0].start,end=chunks.at(-1).end;
    const whole=normalize(text.slice(start,end));
    const forced=atomic(whole);
    const pieces=forced?[{start,end}]:chunks;
    const cues=pieces.map(({start,end})=>cue(normalize(text.slice(start,end)),whole,forced));
    const active=!negative.test(whole) && (chunks.some(x=>demand.test(normalize(text.slice(x.start,x.end)))) ||
      conditional.test(whole)||/[?？]$/u.test(whole));
    if(!active){
      // A factual preface or a disclaimer is context, not a new demand.
      if(groups.length)groups.at(-1).end=end;
      continue;
    }
    groups.push({start:groups.length?start:0,end,pieces,cues,conditional:conditional.test(whole),alternative:alternative.test(whole)});
  }
  if(!groups.length)groups.push({start:0,end:text.length,pieces:[{start:0,end:text.length}],
    cues:[cue('','',[null])],conditional:false,alternative:false});
  return {text,groups};
}

function plan(cues){
  const parts=[];
  cues.forEach((cue,index)=>{
    if(cue.dependent && index>0)return;
    const last=parts.at(-1);
    let role=cue.role;
    if(!role && cue.nominal && !cue.request && cue.object && last?.role===1 && last.object!==cue.object)role=1;
    if(!role && !cue.request)return;
    const object=role?cue.object:0;
    if(!cue.request && last){
      if(!last.role){Object.assign(last,{role,object});return;}
      if(last.role===role && last.object===object)return;
    }
    parts.push({at:parts.length?index:0,role,object});
  });
  return parts.length?parts:[{at:0,role:0,object:0}];
}

function native(groups){
  const input=JSON.stringify({v:1,groups});
  const result=childProcess.spawnSync(program,[],{input,encoding:'utf8',timeout:10000,windowsHide:true,env:{},
    maxBuffer:1024+Buffer.byteLength(input)});
  if(result.status!==0||result.error)throw Error('mentor_parts_unavailable');
  const {v,plans}=JSON.parse(result.stdout);
  // Never accept a stale helper that drops a clause or redirects a source.
  if(v!==1||!Array.isArray(plans)||plans.length!==groups.length||
      plans.some((p,i)=>!isDeepStrictEqual(p,plan(groups[i]))))throw Error('mentor_parts_invalid');
  return plans;
}

function splitPurposes(hits,{rust=true}={}){
  if(!hits.length)return [];
  const prepared=hits.map(prepare);
  const groups=prepared.flatMap(h=>h.groups.map(g=>g.cues));
  let plans;
  if(rust===true||rust==='required'){
    try{plans=native(groups);}
    catch{if(rust==='required')throw Error('mentor_parts_unavailable');}
  }
  let index=0;
  return prepared.map(({text,groups},i)=>{
    const keys=new Map(),hit=hits[i];
    return groups.flatMap(group=>{
      const {pieces,conditional,alternative}=group;
      const context=text.slice(group.start,group.end);
      const parts=plans?plans[index++]:plan(group.cues);
      return parts.map((p,j)=>{
        const start=j?pieces[p.at].start:group.start;
        const end=j+1<parts.length?pieces[parts[j+1].at-1].end:group.end;
        const body=text.slice(start,end);
        const object=objects[p.object];
        const purpose=roles[p.role]??inferPurposes([{...hit,comment:body}],{rust:false})[0].purpose;
        const base=(purpose||'unclassified')+(object?':'+object:'');
        const n=(keys.get(base)||0)+1;
        keys.set(base,n);
        return {key:n===1?base:base+'#'+n,purpose,object,text:body,start,end,context,conditional,alternative};
      });
    });
  });
}
module.exports={splitPurposes};
