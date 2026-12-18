'use strict';

// Classify the requested change, never a manuscript excerpt, image or caption.
// A presentation cue is insufficient to reject a mixed scientific question.
const reviewScope='Review only the scientific content, evidence, argumentative structure and writing that affects meaning. Exclude purely cosmetic or typesetting requests. For mixed concerns retain the scientific question, including variables, units, scales, legend mappings, statistical populations and conflicts between text and data.';

// Bind size and resolution to printed matter. A change in sample size,
// overlap between splits or the resolution of a sensor is scientific.
const presentation=[
  /\b(?:fonts?|typeface|point size|text size|lettering|typograph\w*|typesett\w*|line spacing|page margins?|page breaks?|pagination|dpi|ppi|pixelat\w*|vector graphics?|vector format|low[- ]res(?:olution)?|higher[- ]resolution|print size|publication size|legibility|illegible|undersized|overcrowded|formatting)\b/iu,
  /字号|字体|字形|字太小|字过小|排版|页边距|行距|页眉|页脚|页码|矢量图|像素化|版式|印刷尺寸|图片清晰度|图像清晰度|图表格式|格式规范|格式不统一/u,
  /\b(?:axes|axis|ticks?|labels?|legends?|callouts?|annotations?|panels?|fig(?:ure)?s?|captions?|charts?|plots?|graphics?|images?|diagrams?|text|print)(?: (?:\d+\w*|are|is|appear|appears|looks?|printed|too|very|much|quite|extremely|slightly|severely)){0,4} (?:small|tiny|faint|hard to read|difficult to read|blurry|crowded|cluttered|cramped)\b/iu,
  /\b(?:enlarge|resize|tiny|small|faint|larger|overlapping|crowded|blurry) (?:the |all |these )?(?:(?:axis|tick|plot|panel|figure|legend|text|internal|diagram) )?(?:ticks?|labels?|legends?|captions?|callouts?|annotations?|figures?|plots?|panels?|charts?|diagrams?|graphics?)\b/iu,
  /\b(?:figure|graphic|plot|chart|diagram|illustration|image) (?:readability|resolution|quality)\b|\b(?:export|render|redraw|recreate|replace|provide|use|increase|improve)\b.{0,32}\b(?:resolution|readability|vector image)\b/iu,
  /(?:图例|图注|图表|图中|图内|标签|标注|刻度|坐标轴|文字|表格|图片|图像|插图|图\s*\d+).{0,8}(?:过小|偏小|太小|分辨率|模糊不清|看不清|重叠|拥挤|过密|可读性)|(?:放大|调大|增大|提高).{0,6}(?:图例|刻度|标签|图注|分辨率|文字)/u
];

// Judge the requested operation. Enlarging the names of variables or
// instruments is still typography. Defining them or reconciling their
// values is a scientific request, even in a legacy readability annotation.
const substance=[
  /\b(?:denominator|sample size|sampling|statistic\w*|uncertaint\w*|error bars?|confidence intervals?|aggregation|aggregate[ds]?|contradict\w*|conflict\w*|discrepanc\w*|mismatch\w*|reconcil\w*|swapped|reversed|mislabel\w*|inference|hypotheses|logarithmic|log scale|calibration|accuracy|precision|recall|detection|training|prediction|evaluation|regression)\b/iu,
  /统计|样本|分母|误差|置信|显著性|不确定|采样|均值|中位数|矛盾|冲突|不符|错标|标反|反了|对调|含义|代表什么|对数|标定|实验|准确率|训练|评测|检测/u,
  /\b(?:independent (?:questions?|validation)|(?:different|distinct|separate) (?:questions?|claims?|comparisons?|functions?)|evidence|reuse[ds]?|cross[- ]referenc\w*|corresponds? to|represents?|model quantities)\b|证据|独立验证|不同(?:问题|功能|论点)|复用|重复使用/iu,
  /\b(?:sensor|camera|spatial|temporal|measurement|input|model)\b.{0,40}\bresolution\b|\bresolution\b.{0,40}\b(?:sensor|camera|measured|calibrated|input)\b|(?:传感器|相机|时间|空间|测量|输入).{0,10}分辨率/iu,
  /(?:axes|axis|legend|series|scale|values?|data|figure|text|variables?|units?|mapping|图例|坐标|单位|变量|数据|数值|正文|图文).{0,45}(?:missing|undefined|incorrect|inconsistent|disagree|ambiguous|wrong|未说明|缺失|错误|不一致|不匹配|不明|不清楚)/iu,
  /(?:\b(?:clarify|define|explain|specify|identify|report|verify|correct|missing|state|confirm|check|indicate|describe)\b|说明|解释|明确|缺少|注明|标明|补充|核对|核实|确认).{0,35}(?:axes|axis|legend|series|scale|values?|data|units?|variables?|mapping|图例|坐标|数据|数值|单位|变量|物理量|对应关系|映射)/iu,
  /\b(?:add|label|mark|give|show)\b.{0,30}\b(?:the unit|units|variables?|mapping|which|whether)\b|(?:单位|变量|图例|坐标)缺(?:少|漏)|未(?:标明|注明|定义|解释).{0,10}(?:单位|变量|图例|坐标)/iu,
  // Changing which data or process steps remain visible can change the
  // scientific interpretation, even when legibility motivated the change.
  /\b(?:reduce|reducing|omit|select|remove|filter|subsample)\b.{0,65}\b(?:series|curves?|traces?|plotted lines|trajectories|representative|data points?)\b|\b(?:split|group|partition)\b.{0,50}\b(?:plots?|panels?|curves?|data)\b.{0,40}\bby\b/iu,
  /\b(?:remove|removing|omit|omitting|delete|deleting)\b.{0,40}\b(?:labels?|descriptions?|steps?|parameters?|annotations?)\b|\b(?:simplify|simplifying)\b.{0,25}\b(?:block|step|method) descriptions?\b/iu,
  /(?:筛选|只留|只保留|删减|减少|省略|去掉|移除).{0,15}(?:曲线|数据|序列|轨迹|参数|步骤|标签|标注)|(?:按|根据).{0,20}(?:分图|拆图|子图|分组)/u,
  /(?:颜色|曲线|图例|序列|组别).{0,22}(?:无法对应|对应不清|无法区分|没有区分|混淆|不吻合)|(?:未标|漏标|没有标|缺|标错).{0,8}(?:单位|物理量|变量|刻度|图例|坐标)/u,
  /(?:下标|上标|符号|subscript|superscript|symbol).{0,20}(?:错字|拼写|typo\b|wrong|incorrect)/iu
];
const fields=['issue','action','comment','request','residual','reviewComment','content','attention','triggerCondition','passCondition','text','gap'];
function isFormattingOnly(value){
  if(!value)return false;
  const body=(typeof value==='string'?value:fields.map(k=>value[k]).filter(v=>typeof v==='string').join(' ')).normalize('NFKC');
  const cue=value.purpose==='figure-readability'||['format','formatting','typography'].includes(value.category)||
    presentation.some(pattern=>pattern.test(body));
  return cue&&!substance.some(pattern=>pattern.test(body));
}
module.exports={isFormattingOnly,reviewScope};
