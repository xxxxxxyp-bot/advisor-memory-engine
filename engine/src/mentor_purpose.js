'use strict';

const childProcess=require('node:child_process');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const worker=path.join(__dirname,'../../native/retrieval/target/release',
  process.platform==='win32'?'advisor-purpose.exe':'advisor-purpose');

// Extract cues in the requested edit, never from a rationale, a previous
// review, a model-proposed purpose or an identifier. Context is kept separate.
const coarseLabels=new Set(['alternative','interface','mechanism','figure-readability','figure-layout','figure-duplication','structure']);
const coarsePurpose=hit=>coarseLabels.has(hit?.purpose)?hit.purpose:undefined;
const declared=hit=>typeof hit?.purpose==='string' && hit.purpose.trim() &&
  !(hit.coarsePurpose===hit.purpose && coarsePurpose(hit));
const cues={
  request:/\b(?:clarify|specify|indicate|explain|justify|motivate|compare|contrast|discuss|identify|state|report|list|describe|define|give|provide|show|add|include|document|outline|distinguish|separate|tell|say|disclose|expand|detail|address|note|reconcile|why|what|which|how|whether|please|consider|make|increase|enlarge|raise|use|adjust|improve)\b|[?？]|请|需要|建议|说明|阐明|阐述|给出|补充|交代|明确|解释|注明|标出|标明|列出|指出|讨论|对比|为何|为什么|如何|是否|区分|增大|加大|放大|调大|提高|调整/u,
  negative:/\b(?:do not|don't|no need to|avoid|need not|not necessary to|refrain from|already (?:specified|explained|reported|stated))\b|不必|无需|不需要|没必要|不要|不用|已(?:经)?(?:说明|交代|明确|报告)/u,
  choice:/\b(?:why|instead of|rather than|over (?:a|the|an)|trade offs?|advantages?|alternatives?|rationale|motivation|choice|justify|prefer(?:red)?|merits?|benefits? of|motivate)\b|选择依据|选用理由|为何|为什么|取舍|相比|优势|而非|而不是|不用.*而|替代|选型依据/u,
  estimator:/\b(?:estimators?|estimation|estimating|predictors?|jacobians?|identification|regression|observers?|curve fits?|(?:empirical|local|linear|learned|fitted|analytic(?:al)?) (?:models?|mappings?|maps?|fits?))\b|估计器|估计方法|辨识|雅可比|回归|拟合|观测器|预测器|局部映射|经验映射/u,
  controller:/\b(?:controllers?|(?:proportional|integral|derivative)(?: \w+){0,3} (?:corrections?|updates?|feedback)|reference governors?|control (?:laws?|strateg(?:y|ies)|polic(?:y|ies)|methods?|schemes?|architectures?|algorithms?)|pid|mpc|(?:impedance|admittance|predictive|adaptive|proportional|feedback) control)\b|比例(?:力|位置|速度)?(?:修正|反馈)|参考调节器|控制器|控制律|控制策略|控制方法|控制方案|控制算法|阻抗控制|导纳控制/u,
  region:/\b(?:rois?|regions? of interest|regions? (?:selected|chosen|used)|(?:image|spatial|contact|selected|target) regions?|cropping|crop windows?)\b|感兴趣区域|选区|裁剪区域|接触区域/u,
  select:/\b(?:select(?:ion|ed|ing)?|cho(?:ose|ice|sen)|choose|why|criteria|determine[ds]?|pick(?:ed)?)\b|选择|选取|划定|选定|确定|为何/u,
  data:/\b(?:data(?:sets?)?|train(?:ing)?|testing|test (?:sets?|samples?)|validation|evaluat(?:ion|ed)|holdout|held out|cross validation|leakage)\b|数据|训练|测试集|验证集|评测|留出|交叉验证/u,
  split:/\b(?:splits?|splitting|partitions?|partitioned|held out (?:from|by)|holdout|leakage|disjoint|overlap|cross validation|train(?:ing)?[ /]+(?:validation[ /]+)?test)\b|划分|切分|分割|留出|泄漏|泄露|重叠|交叉验证|互斥|分配到/u,
  layout:/\b(?:split|partition|overlap(?:ping)?) (?:the |both )?(?:fig(?:ure)?s?|panels?|subplots?|charts?|axes|labels?|legends?|tables?|diagrams?)\b|拆分(?:图|子图|表)|标签重叠/u,
  training:/\b(?:train(?:ing|ed)?|fine tun(?:e|ed|ing)|optimizers?|epochs?|learning rate|backpropagation)\b|训练|微调|学习率|优化器/u,
  protocol:/\b(?:hyperparameters?|optimizers?|epochs?|learning rates?|batch size|loss (?:functions?|weights?)|training (?:procedures?|settings?|process|protocols?|configuration|details|parameters?|schedules?)|how (?:the )?(?:model|network) (?:is|was) trained)\b|超参数|优化器|训练(?:流程|过程|细节|设置|参数|轮数|方法)|学习率|批大小|损失函数/u,
  count:/\b(?:how many|number of|counts?|sample sizes?|repetitions?|(?:report|state|give) (?:the )?trials? per)\b|多少|数量|样本量|次数|重复了几/u,
  allocation:/\b(?:allocations?|distribut(?:ion|ed) (?:across|among)|allocated (?:across|among))\b|试次分配|分配比例/u,
  sample:/\b(?:trials?|runs?|repeats?|repetitions?|samples?|observations?|participants?|subjects?|trajectories|demonstrations?|attempts?|experiments?|objects?|episodes?)\b|试验|实验|重复|试次|次数|轨迹|样本|受试|人数|物体|场景/u,
  statistic:/\b(?:statistics?|rates?|averages?|means?|percentages?|accuracy|success(?:es)?|metrics?|scores?|performance|errors?|probabilit(?:y|ies)|rmse|denominators?|aggregation methods?)\b|统计|成功率|平均|均值|百分比|准确率|指标|误差|分母/u,
  aggregate:/\b(?:denominators?|numerators?|aggregat(?:es?|ed|ion)|pool(?:ed|ing)?|averaged|averaging|normaliz(?:ed|ation)|computed|calculated|formula|weighted|unit of analysis|per (?:trial|object|episode|frame|run))\b|统计口径|分母|分子|汇总|聚合|计算(?:方式|方法|公式)|如何计算|加权|取平均|按(?:次|组|帧|对象)/u,
  uncertainty:/\b(?:standard (?:deviations?|errors?)|confidence intervals?|error bars?|variance|uncertainty|significance|p values?|statistical tests?)\b|标准差|置信区间|误差[棒线]|方差|不确定度|显著性/u,
  hardware:/\b(?:hardware|(?:physical|real|actual) (?:tests?|robots?|systems?|experiments?|platforms?|setups?|world|devices?)|prototype|physical trials?|sim to real)\b|真机|实机|实物|实体机器人|硬件|实际实验|真实实验/u,
  simulation:/\b(?:simulat(?:ors?|ed|ions?)|sim to real|virtual environment)\b|仿真|模拟实验/u,
  scope:/\b(?:whether|which|only|both|also|limited|applicab(?:le|ility)|appl(?:y|ies|ied)|carried (?:out|over)|transfer(?:red)?|distinguish|scope|separate|implemented|deployed|validated|tested|used|same|difference)\b|是否|哪些|仅|适用|区分|范围|迁移|用在|用于|一致|差异/u,
  resize:/\b(?:increase|enlarge|raise|larger|bigger|too small|scale up|resize|adjust|minimum (?:font|type) size|magnify)\b|加大|增大|放大|调大|调整|太小|过小|偏小|统一字号/u,
  labels:/\b(?:fonts?|typeface|text size|lettering|labels?|tick marks?|legends?|tick values?|annotations?)\b|字号|字体|字太小|标注文字|刻度|轴标|图例|标签/u,
  visual:/\b(?:fig(?:ure)?s?|plots?|charts?|panels?|axes|axis|ticks?|legend|diagram|graphs?|tables?|subfigures?)\b|图|坐标轴|刻度|示意|表格/u,
  panels:/\b(?:panels?|subfigures?|subplots?|sub figures?)\b|子图|分图|图中各部分/u,
  roles:/\b(?:roles?|purpose|represents?|depicts?|relationship|correspond(?:s|ence)?|connection|distinguish|what each|meaning|each (?:panel|subplot|subfigure) shows)\b|含义|各自|作用|关系|对应|分别表示|区别/u,
  tuning:/\b(?:gains?|tuning|controller parameters?|control parameters?|feedback coefficients?)\b|增益|整定|控制参数|控制器参数/u,
  settings:/\b(?:setpoints?|set points?|gain values?|reference values?)\b|给定值|设定值|增益取值/u,
  value:/\b(?:values?|units?|numbers?|numeric(?:al)?|settings?|list|specify|report|provide|give)\b|数值|单位|取值|参数值|列出|给出/u
};

// Only context fields may use the quote/category. The action and object
// always have to occur together in a positive request within the comment.
const rules=[
  ['estimator-choice','choice','estimator'],
  ['controller-choice','choice','controller',null,'settings'],
  ['controller-settings','choice','settings','controller'],
  ['region-selection','select','region'],
  ['data-split','request','split','data','layout'],
  ['training-protocol','request','protocol','training'],
  ['sample-count','count','sample'],
  ['trial-allocation','request','allocation','sample'],
  ['metric-definition','aggregate','statistic'],
  ['uncertainty','request','uncertainty'],
  ['hardware-scope','scope','hardware','simulation'],
  ['label-size','resize','labels','visual'],
  ['panel-roles','roles','panels'],
  ['controller-parameters','value','tuning']
];
const names=Object.keys(cues);
const codes=keys=>[...new Set(keys.map(k=>names.indexOf(k)))];
const patterns=rules.map(([,action,object,context,exclude])=>({
  require:codes(['request',action,object]),context:context?codes([context]):[],exclude:codes(exclude?['negative',exclude]:['negative'])
}));
const normalize=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase()
  .replace(/[-‐‑–—]/gu,' ').replace(/\s+/gu,' ').trim():'';
const extract=value=>codes(names.filter(name=>cues[name].test(value)));
function prepare(hit){
  const clauses=normalize(hit?.comment).split(/(?<=[!?。！？；;])|(?<=\.)\s+(?!\d)/u).filter(Boolean).map(extract);
  const quoted=extract(normalize(hit?.quote));
  if(hit?.category==='visual')quoted.push(names.indexOf('visual'));
  return {clauses,quoted};
}

function resolve({clauses,quoted}){
  const candidates=[],contextual=[];
  patterns.forEach(({require:needed,context,exclude},i)=>{
    const matches=clauses.filter(c=>needed.every(x=>c.includes(x)) && !exclude.some(x=>c.includes(x)));
    const direct=matches.some(c=>context.every(x=>c.includes(x)));
    if(!direct && !matches.some(c=>context.every(x=>c.includes(x)||quoted.includes(x))))return;
    candidates.push(i);
    if(!direct)contextual.push(i);
  });
  return {candidates,contextual};
}

function native(comments){
  const input=JSON.stringify({v:1,rules:patterns,comments});
  const result=childProcess.spawnSync(worker,[],{input,encoding:'utf8',windowsHide:true,timeout:10000,env:{},
    maxBuffer:1024+comments.length*(64+rules.length*12)});
  if(result.error||result.status!==0)throw Error('mentor_purpose_unavailable');
  const {v,decisions}=JSON.parse(result.stdout);
  // A stale helper must not turn an ambiguous request into a unique match.
  if(v!==1||!Array.isArray(decisions)||decisions.length!==comments.length||
      decisions.some((d,i)=>!isDeepStrictEqual(d,resolve(comments[i]))))throw Error('mentor_purpose_invalid');
  return decisions;
}

function inferPurposes(hits,{rust=true}={}){
  if(!hits.length)return [];
  const comments=hits.filter(hit=>!declared(hit)).map(prepare);
  let decisions;
  if(comments.length && (rust===true||rust==='required')){
    try {decisions=native(comments);}
    catch {if(rust==='required')throw Error('mentor_purpose_unavailable');}
  }
  const results=decisions||comments.map(resolve);
  let offset=0;
  return hits.map(hit=>{
    if(declared(hit))return {purpose:hit.purpose,source:'explicit',reason:'declared'};
    const {candidates,contextual}=results[offset++];
    if(candidates.length!==1)return {purpose:null,source:'unresolved',
      reason:candidates.length?'ambiguous':'insufficient',candidates:candidates.map(i=>rules[i][0])};
    const [purpose,action,object]=rules[candidates[0]];
    return {purpose,source:'inferred',reason:contextual.length?'context':'direct',action,object};
  });
}
module.exports={inferPurposes,coarsePurpose};
