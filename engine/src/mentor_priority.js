'use strict';
// The local journal decides which declarations are in scope. A question
// can move, but its text, evidence, severity and approval never change.
const child=require('node:child_process');
const path=require('node:path');
const binary=path.resolve(__dirname,'../../native/retrieval/target/release',
  process.platform==='win32'?'advisor-focus.exe':'advisor-focus');
const concepts=[
  /\b(?:ablation\w*|baselines?|control group|fair comparison|confound\w*)\b|消融|对照组|基线|公平比较|混杂/u,
  /\b(?:generaliz\w*|generalis\w*|unseen|held out|leakage|dataset shift|data split|out of distribution)\b|泛化|划分|泄漏|分布外/u,
  /\b(?:variance|uncertaint\w*|confidence interval\w*|significan\w*|standard deviation|error bars?|random seeds?)\b|方差|置信区间|显著性|随机种子|不确定性/u,
  /\b(?:theorem\w*|proofs?|lemmas?|propositions?|corollar\w*|derivations?|convergence)\b|定理|证明|推导|收敛/u,
  /\b(?:assumptions?|assume\w*|approximation\w*|identifiab\w*|causal\w*|mechanism\w*)\b|假设|近似|机制|因果|可辨识/u,
  /\b(?:equations?|notations?|symbols?|definitions?|define\w*)\b|公式|定义|符号/u,
  /\b(?:motivat\w*|introduction|narrative|rationale|logical flow|organization|structure of the paper)\b|引言|动机|逻辑|衔接|组织结构/u,
  /\b(?:readab\w*|clarity|writing|exposition|presentation|explanations?|confusing|ambiguous)\b|表达|行文|写作|可读性|歧义/u,
  /\b(?:controller\w*|feedback|stability|saturation|control law)\b|控制律|控制器|反馈|稳定性|饱和/u,
  /\b(?:calibrat\w*|hysteresis|sensor\w*|measurement error)\b|标定|迟滞|传感器|测量误差/u
];
const tagged=t=>concepts.flatMap((re,i)=>re.test(t)?[i]:[]);
const normalize=t=>t.normalize('NFKC').toLowerCase().replace(/[‐‑–—_/-]/gu,' ');
const skip=/^(?:should|would|about|review|check|discuss|report|explain|please|provide|authors?|paper|result|experiment|proposed|model|training|dataset|their|method|specific|evidence|是否|需要|检查|说明|给出|方法|问题|论文|实验)$/u;
function content(terms){return terms.filter(w=>(w.length>=5||/\p{Script=Han}/u.test(w))&&!skip.test(w));}

// Use the same features across venues. Repeated technical vocabulary is
// evidence of topical relevance only, never a vote for factual correctness.
function contextualize(items,notes,visible,terms){
  const freq=new Map();
  const words=items.map(f=>content(f.terms));
  for(const ws of words)for(const w of ws)freq.set(w,(freq.get(w)||0)+1);
  items.forEach((f,i)=>{
    const a=notes[i],t=normalize(a.text),w=words[i];
    const refs=new Set(terms(normalize(f.refs.map(k=>visible[k]).join(' '))));
    const common=w.filter(k=>freq.get(k)>1&&freq.get(k)<=items.length/2);
    const grounded=w.filter(k=>refs.has(k));
    const themes=tagged(t);
    // Full-text revision review already assigned a priority. Vocabulary
    // overlap must not replace that signal for a graded suggestion.
    if(a.valueReviewId==null&&!a.purpose&&!a.writingRuleId&&a.category!=='visual'){
      // Avoid a fixed list of preferred scientific subfields. Reward a
      // concrete, corroborated question over generic requests for detail.
      f.value=Math.round((f.value+49)/2);
      f.value+=Math.min(12,common.length*2)+Math.min(12,grounded.length*3);
      if(themes.length)f.value+=4;
      if(/\b(?:why|whether|how|affect\w*|compare\w*|depend\w*|limit\w*|justify|validity|robust\w*|bias\w*)\b|为何|假设|对照|影响|可靠|适用/u.test(t))f.value+=4;
      if(/\b(?:typos?|spelling|punctuation|grammar|font size)\b|字号|标点|错别字/u.test(t))f.cost+=30;
      if(w.length<2)f.cost+=12;
    }
  });
}
function memorySignals(notes,preferences,terms){
  const rules=preferences.filter(r=>r.prioritize===true&&r.type==='proposal'&&
    ['writing','science'].includes(r.task)&&typeof r.trigger==='string').map(r=>{
    const t=normalize(r.trigger);
    return {task:r.task,tags:tagged(t),words:new Set(content(terms(t)))};
  });
  return notes.map(a=>{
    if(!rules.length||a.category==='submission'||a.peerWarning||a.visualConflict||
       a.reviewTrack==='unverified'||a.severity==='TIER2_RADAR')return 0;
    const t=normalize(a.text),tags=tagged(t),words=content(terms(t));
    const writing=a.category==='writing'||a.category==='organization'||a.writingRuleId;
    let best=0;
    for(const r of rules){
      if((r.task==='writing')!==!!writing)continue;
      const overlap=words.filter(w=>r.words.has(w)).length;
      const matches=tags.filter(id=>r.tags.includes(id)).length;
      if(matches||overlap>=2)best=Math.max(best,Math.min(18,8+4*matches+2*overlap));
    }
    return best;
  });
}

// The top eight of twelve and every protected decision stay in place.
// Only promote near misses. Equal scores preserve the original order.
function swaps(rows,n){
  const moves=[],used=new Set();
  const start=Math.max(0,n-4);
  for(let j=0;j<Math.min(2,Math.floor(n/6));j++){
    let best=0,pair;
    for(let i=start;i<n;i++){
      const victim=rows[i];
      if(victim.keep||victim.signal||used.has(i))continue;
      for(let k=n;k<rows.length;k++){
        const other=rows[k];
        if(!other.signal||other.keep||used.has(k))continue;
        const gain=other.score+other.signal-victim.score;
        if(gain>best){best=gain;pair=[i,k];}
      }
    }
    if(!pair)break;
    moves.push(pair);pair.forEach(x=>used.add(x));
  }
  return moves;
}
function prioritize(ranked,notes,preferences,terms,rust){
  const n=ranked.priority.length;
  const ordered=[...ranked.priority,...ranked.reserve];
  const lookup=new Map(notes.map(a=>[a.id,a]));
  const signals=memorySignals(ordered.map(r=>lookup.get(r.annotationId)),preferences,terms);
  // In a pool with full-text adjudication, preference is a tiebreaker.
  // Scores are integers, so +1 can never displace a higher-scoring item.
  const adjudicated=notes.some(a=>a.valueReviewId!=null);
  const rows=ordered.map((r,i)=>({keep:r.protected||r.reasons.includes('similar-request')||
    r.reasons.includes('check-release')||r.reasons.includes('mentor-settled'),score:r.score,signal:adjudicated?Number(signals[i]>0):signals[i]}));
  const audit={matches:signals.filter(Boolean).length,moves:[],backend:'none'};
  if(!signals.slice(n).some(Boolean)||n<6)return audit;
  let pairs=swaps(rows,n);audit.backend='js';
  if(rust===true||rust==='required'){
    try{
      const res=child.spawnSync(binary,[],{input:JSON.stringify({v:2,n,priority:rows}),encoding:'utf8',timeout:10000,env:{},windowsHide:true});
      const out=JSON.parse(res.stdout);
      if(res.status!==0||out.v!==2||JSON.stringify(out.moves)!==JSON.stringify(pairs))throw Error();
      audit.backend='rust';pairs=out.moves;
    }catch{if(rust==='required')throw Error('mentor_priority_unavailable');}
  }
  for(const [i,k] of pairs){
    const a=ordered[i],b=ordered[k];
    audit.moves.push({in:b.annotationId,out:a.annotationId});
    ranked.priority[i]=b;ranked.reserve[k-n]=a;
  }
  return audit;
}
module.exports={contextualize,prioritize,swaps,memorySignals};
