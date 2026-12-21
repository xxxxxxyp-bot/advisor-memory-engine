'use strict';

// Read-only prioritization. No paper IDs, evaluation labels, page-specific
// shortcuts or external model. Only integer features enter the Rust worker.
const path=require('node:path');
const child=require('node:child_process');
const {textMap}=require('./review_inquiry');
const program=path.resolve(__dirname,'../../native/retrieval/target/release',
  process.platform==='win32'?'advisor-focus.exe':'advisor-focus');
const limits={A:null,B:20,C:10,D:5,E:null};
const normalize=t=>String(t??'').normalize('NFKC').toLowerCase().replace(/[‐‑–—_/-]/gu,' ').replace(/\s+/gu,' ').trim();
const stop=new Set('the that which when whether with under where state specify report describe indicate explain provide should could from this these those figure panel panels label labels using used were each both include including please into over give above make more than what different compared method values between such same other'.split(' '));
function terms(text){
  const out=new Set();
  for(const token of text.match(/[a-z]{3,}|\p{Script=Han}+|\d+(?:\.\d+)?/gu)||[]){
    if(stop.has(token))continue;
    if(/\p{Script=Han}/u.test(token)){
      const chars=[...token];
      for(let i=1;i<chars.length;i++)out.add(chars[i-1]+chars[i]);
    }else out.add(token.replace(/s$/u,''));
  }
  return [...out];
}

// Relative priorities for the current editing round. Different scientific
// objects sharing a term are never merged. Low-cost repeatable checks get
// a representative in the adaptive route, not credit for the other figures.
function intent(a,t,parts,stage){
  const purpose=a.purpose;
  const writing=a.writingRuleId||a.category==='writing';
  const late=['submission','final','camera-ready'].includes(stage);
  if(writing){
    const link=purpose==='interface'||/\b(?:causal|link|inform|condition|contribution|connect|gap|motivat\w*)\b|因果|动机|衔接|断层/u.test(t);
    return ['argument',link?'dependency':'opening',(link?55:40)+(late?-6:4),link,false];
  }
  if(a.category==='organization')return ['argument','sequence',late?38:50,true,false];
  if(a.category==='submission')return ['format','compliance',late?64:14,late,false];
  if(a.category==='visual'){
    if(purpose==='figure-duplication')return ['figure','provenance',54,true,false];
    if(purpose==='figure-layout')return ['figure','composition',44,true,false];
    if(/\b(?:overlap\w*|occlu\w*|obscur\w*|clutter\w*|representative|fewer|subset|reduce the number|simplify)\b|遮挡|简化|重叠/u.test(t))
      return ['figure','crowding',36,true,true];
    if(/\b(?:vector graphics|resolution|pixelat\w*)\b|分辨率|矢量图/u.test(t))
      return ['figure','resolution',late?51:28,false,true];
    return ['figure','legibility',late?39:21,true,true];
  }
  const has=p=>parts.some(i=>i.purpose===p);
  if(has('data-split')||has('split-overlap')||has('test-independence')||
    /\b(?:leakage|held out split|train test|training and test|independent test)\b|数据泄漏|训练集|评测集/u.test(t))
    return ['validity','partition',69,true,false];
  if(/\b(?:contradict\w*|reconcile|inconsisten\w*|discrepanc\w*|conflicting|trade off)\b|矛盾|不一致|冲突/u.test(t)||
    /\bhigher\b.*\blower\b|\blower\b.*\bhigher\b/u.test(t))
    return ['validity','inconsistency',68,true,false];
  if(has('metric-population')||has('marker-meaning')||/\b(?:aggregat\w*|denominator|per class|sampling unit|observations were used|confusion matrix)\b|分母|统计口径|逐类/u.test(t))
    return ['validity','population',61,true,false];
  if(/\b(?:baseline|confound\w*|comparable|fair comparison|control group)\b|公平|混杂|对照组/u.test(t))
    return ['validity','comparison',55,true,false];
  if(has('controller-parameters')||has('parameter-bounds')||/\b(?:control law|update law|gains?|thresholds?|setpoints?|gate changes|activation condition)\b|控制律|阈值|设定值|增益/u.test(t))
    return ['method','parameters',55,true,false];
  if(has('validation-scope')||has('uncertainty')||/\b(?:validity|hysteresis|assumptions?|calibration|error propagation|validat\w* range|ground truth|independent reference)\b|适用范围|不确定度|标定/u.test(t))
    return ['method','assumptions',52,true,false];
  if(has('trial-allocation')||has('metric-definition')||has('sample-count'))
    return ['validity','accounting',46,false,false];
  if(purpose==='alternative')return ['method','choice',43,true,false];
  if(purpose==='mechanism')return ['method','mechanism',47,true,false];
  if(a.category==='science')return ['method','scientific',44,false,false];
  if(a.category==='reproducibility')return ['method','replication',41,false,false];
  if(a.category==='quantitative')return ['validity','summary',38,false,false];
  return ['other','unspecified',34,false,false];
}

function features(a,member,visible,stage){
  const t=normalize(a.text),parts=member?.issues||[],decisions=member?.decisions||[];
  const refs=[...new Set((Array.isArray(a.evidenceRefs)?a.evidenceRefs:[]).filter(k=>typeof k==='string'&&Object.hasOwn(visible,k)))];
  const [lane,topic,value,represent,repetitive]=intent(a,t,parts,stage);
  const reasons=[];
  if(a.severity==='MUST_BLOCK')reasons.push('blocker');
  if(a.originalAiText!==a.text)reasons.push('edited');
  if(a.visualConflict||decisions.some(d=>d.status==='contradicted'))reasons.push('conflict');
  if(parts.some(i=>i.mentor?.outcome==='open'))reasons.push('mentor-open');
  if(decisions.some(d=>d.kind==='followup'))reasons.push('follow-up');
  const must=reasons.length>0;
  let confidence=a.severity==='TIER2_RADAR'?-6:a.severity==='SHOULD_RAISE'?5:0;
  // The number of citations is not a vote. Credit only a second location.
  if(!refs.length){confidence-=10;reasons.push('missing-location');}
  if(refs.length>1)confidence+=3;
  if(new Set(refs.map(k=>k.split('#')[0])).size>1)confidence+=3;
  if(a.visualEvidence)confidence+=4;
  if(a.peerWarning||['disputed','unverified'].includes(a.reviewTrack)){
    confidence-=7;reasons.push('check-dispute');
  }
  if(parts.some(p=>p.finding==='answer-candidate'))reasons.push('check-existing-answer');
  if(parts.some(p=>p.references?.some(r=>r.previousOutcome==='open'))){confidence+=4;reasons.push('prior-question');}
  if(decisions.some(d=>d.status==='support')){confidence+=4;reasons.push('supported');}
  if(decisions.some(d=>['pass','exception'].includes(d.status)))reasons.push('check-release');
  if(parts.length&&parts.every(i=>['resolved','dismissed'].includes(i.mentor?.outcome))){
    confidence-=35;reasons.push('mentor-settled');
  }
  const expensive=/\b(?:run|perform|conduct|collect|repeat|add) (?:a |an )?(?:new |additional |another )?(?:experiments?|trials?|ablations?|data)\b|补做|增加实验|重新采集/u.test(t);
  const cost=expensive&&!/\b(?:no|without|do not)\b|无需|不必/u.test(t)?8:0;
  if(cost)reasons.push('additional-work');
  return {lane,topic,value,confidence,cost,must,reasons,represent,repetitive,terms:terms(t),refs};
}
function encode(items){
  const keys=new Map();
  function code(k){if(!keys.has(k))keys.set(k,keys.size);return keys.get(k);}
  const ids=xs=>xs.map(code).sort((a,b)=>a-b);
  return items.map(({lane,topic,terms,refs,reasons,...rest})=>({...rest,
    lane:code(lane),topic:code(topic),terms:ids(terms),refs:ids(refs)}));
}

function shared(a,b){
  let i=0,j=0,total=0;
  while(i<a.length&&j<b.length){
    if(a[i]===b[j]){i++;j++;total++;}
    else if(a[i]<b[j])i++;else j++;
  }
  return total;
}
function penalty(a,b){
  if(a.topic===b.topic&&a.repetitive&&b.repetitive)return 28;
  const n=shared(a.terms,b.terms),total=a.terms.length+b.terms.length;
  if(n>=3&&n*10>=total*4)return 25;
  if(a.topic===b.topic&&n>=2&&n*10>=total*2)return shared(a.refs,b.refs)?15:8;
  return 0;
}
function fallback(rows,adaptiveMode){
  const picks=[],used=new Set(),lanes=new Set(),topics=new Set(),overlap=rows.map(()=>0);
  while(picks.length<rows.length){
    let best;
    rows.forEach((r,index)=>{
      if(used.has(index))return;
      const base=r.value+r.confidence-r.cost,first=!topics.has(r.topic);
      const score=base+(lanes.has(r.lane)?0:6)+(first?4:0)-overlap[index];
      if(!best||(r.must!==rows[best.index].must?r.must:score>best.score))
        best={index,base,score,overlap:overlap[index],first,adaptive:r.must||score>=61||(r.represent&&first&&!overlap[index])};
    });
    picks.push(best);used.add(best.index);
    if(adaptiveMode&&!best.adaptive)continue;
    const picked=rows[best.index];
    lanes.add(picked.lane);topics.add(picked.topic);
    rows.forEach((r,i)=>{if(!used.has(i))overlap[i]=Math.max(overlap[i],penalty(picked,r));});
  }
  return picks;
}

function native(rows,adaptive){
  const input=JSON.stringify({v:1,rows,adaptive});
  const res=child.spawnSync(program,[],{input,encoding:'utf8',timeout:10000,env:{},windowsHide:true,
    maxBuffer:1024+Buffer.byteLength(input)*2});
  if(res.error||res.status!==0)throw Error('mentor_focus_unavailable');
  const {v,picks}=JSON.parse(res.stdout);
  const seen=new Set(),lanes=new Set(),topics=new Set(),prior=[];
  if(v!==1||!Array.isArray(picks)||picks.length!==rows.length)throw Error('mentor_focus_invalid');
  for(const p of picks){
    const i=p.index,r=rows[i];
    // A stale worker could invent an overlap with an unseen row and send
    // a whole topic to reserve. Verify every penalty against the shown set.
    if(!Number.isSafeInteger(i)||!r||seen.has(i)||
       p.overlap!==prior.reduce((max,other)=>Math.max(max,penalty(r,other)),0)||
       p.base!==r.value+r.confidence-r.cost||p.first!==!topics.has(r.topic)||
       p.score!==p.base+(lanes.has(r.lane)?0:6)+(p.first?4:0)-p.overlap||
       p.adaptive!==(r.must||p.score>=61||(r.represent&&p.first&&p.overlap===0)))
      throw Error('mentor_focus_invalid');
    seen.add(i);
    if(!adaptive||p.adaptive){topics.add(r.topic);lanes.add(r.lane);prior.push(r);}
  }
  return picks;
}

// Every pending AI decision belongs to exactly one list. Nothing is saved
// as a vote, no original is replaced, and an overflow is always explicit.
function focusCandidates(paper,plan,{route='A',rust=true,reviewFocus=0,limit=require('./candidate_budget').defaultLimit}={}){
  const bounded=route==='bounded';
  const compact=bounded||route==='compact';
  if(compact)require('./candidate_budget').validateLimit(limit);
  if(typeof route!=='string'||!compact&&!Object.hasOwn(limits,route))throw Error('Unknown focus route');
  const pending=paper.annotations.filter(a=>a.source==='ai'&&a.status==='pending');
  const list=plan.units.flatMap(u=>u.members);
  const members=new Map(list.map(m=>[m.annotationId,m]));
  const inputIds=new Set(pending.map(a=>a.id));
  if(plan.paperId!==paper.id||plan.baseUpdatedAt!==paper.updatedAt||plan.reviewId!==paper.reviewId||
    list.length!==members.size||members.size!==pending.length||inputIds.size!==pending.length||
    pending.some(a=>!a.id||!members.has(a.id)))throw Error('Stale or ambiguous review plan');
  const visible=textMap(paper.pages);
  const items=pending.map(a=>features(a,members.get(a.id),visible,paper.stage));
  if(compact){
    const {compactFeatures}=require('./candidate_budget');
    items.forEach((f,i)=>compactFeatures(pending[i],normalize(pending[i].text),f));
  }
  if(bounded){
    require('./mentor_priority').contextualize(items,pending,visible,terms);
    const {validateFocus,weight}=require('./review_focus');
    validateFocus(reviewFocus);
    items.forEach((item,i)=>weight(item,pending[i],reviewFocus));
  }
  const rows=encode(items),budget=compact?limit:limits[route],adaptive=route==='E';
  let picks,backend='original';
  if(route==='A'||!pending.length)picks=rows.map((_,index)=>({index}));
  else {
    if(rust===true||rust==='required'){
      try{picks=native(rows,adaptive);backend='rust';}
      catch{if(rust==='required')throw Error('mentor_focus_unavailable');}
    }
    if(!picks){picks=fallback(rows,adaptive);backend='js';}
  }
  const priority=[],reserve=[];
  const protectedCount=rows.filter(r=>r.must).length;
  let free=budget===null?0:Math.max(0,budget-protectedCount);
  const chosen=[];
  for(const p of picks){
    const a=pending[p.index],f=items[p.index];
    // Defer similar advice only when the stronger item was actually
    // selected. Shared terminology alone is not an editing decision.
    const repeated=compact&&chosen.some(({item,row})=>{
      if(item.text===a.text)return true;
      if(bounded&&require('./candidate_budget').sameMetricQuestion(item,a))return true;
      if(item.page!==a.page||row.topic!==f.topic)return false;
      return (item.excerpt&&item.excerpt===a.excerpt)||
        (row.refs.filter(k=>f.refs.includes(k)).length>=2&&row.terms.filter(t=>f.terms.includes(t)).length>=2);
    });
    // Lexical similarity affects rank. It cannot by itself disqualify
    // distinct experiments that happen to use the same wording.
    const eligible=!compact||!repeated&&(bounded||p.base>=50||!chosen.length);
    const show=route==='A'||f.must||(adaptive?p.adaptive:budget===null||free>0&&eligible);
    if(show&&!f.must&&budget!==null)free--;
    const reasons=[...f.reasons];
    if(compact&&show)chosen.push({item:a,row:f});
    if(repeated||p.overlap)reasons.push('similar-request');
    if(adaptive&&show&&!f.must&&p.score<61)reasons.push('representative');
    const row={annotationId:a.id,page:a.page,lane:f.lane,topic:f.topic,protected:f.must,
      score:p.score??null,reasons};
    (show?priority:reserve).push(row);
  }
  if(bounded&&budget!==null&&priority.length<budget){
    // Sharing an anchor does not mean the same edit. Backfill distinct
    // suggestions only after considering all independent locations.
    const byId=new Map(pending.map(a=>[a.id,a.text]));
    const seen=new Set(priority.map(r=>byId.get(r.annotationId)));
    for(let i=0;i<reserve.length&&priority.length<budget;){
      const text=byId.get(reserve[i].annotationId);
      if(seen.has(text)){i++;continue;}
      seen.add(text);
      priority.push(...reserve.splice(i,1));
    }
  }
  return {paperId:paper.id,baseUpdatedAt:paper.updatedAt,route,backend,budget,protectedCount,
    overflow:budget===null?0:Math.max(0,priority.length-budget),requiredDecisions:pending.length,priority,reserve};
}
module.exports={focusCandidates,terms};
