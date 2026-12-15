'use strict';

// A request is redundant only if the surviving edit supplies the same
// information at the same source. Never normalize symbols, units, test
// conditions or indices into topic keywords.
function requestPurpose(text){
  const body=text.trim().replace(/[.!?。！？;；]$/u,'').replace(/\s+/gu,' ');
  const m=body.match(/^(?:please )?(give|report|provide|state|specify|list|indicate|describe|explain|define|justify|compare|clarify|show|identify) (?:the )?(.+)$/i);
  if(!m)return body;
  const verb=m[1].toLowerCase();
  const task=/^(?:give|report|provide|state|specify|indicate)$/.test(verb)?'report':verb;
  const target=m[2]
    .replace(/\bnumber of (trials|samples|observations|participants|demonstrations|trajectories)\b/g,
      (_,s)=>(s==='trajectories'?'trajectory':s.slice(0,-1))+' count')
    .replace(/\bfor each\b/g,'per')
    .replace(/\b(?:numeric|numerical) value of (?:the )?/g,'');
  return task+' '+target;
}

// Read only complete independent requests. Keep a conditional or anaphoric
// follow-up with its parent, even if that costs a possible duplicate.
const imperative=/(?:please )?(?:give|report|provide|state|specify|list|indicate|describe|explain|define|justify|compare|clarify|show|identify|confirm|verify)\b/u;
const boundary=new RegExp('(?:(?<=[.!?;])\\s+|,?\\s+and\\s+)(?='+imperative.source+')|'+
  '(?<=[。！？；])\\s*(?=(?:请)?(?:说明|报告|给出|列出|确认|明确|解释))','iu');
function atoms(text){
  const parts=text.split(boundary);
  if(parts.some(t=>/\b(?:it|its|those|them|they|these|that value|this|former|latter|above|also|thereof)\b|其余|该项|此处|上述|前者|后者/i.test(t)))return [text];
  return parts.map(t=>t.trim()).filter(Boolean);
}

const fold=t=>t.normalize('NFKC').replace(/(\p{L})-[ \t]*\r?\n\s*(?=\p{Ll})/gu,'$1')
  .replace(/[‐‑–—]/g,'-').replace(/\s+/gu,' ').trim().toLowerCase();
const device=/\b(?:(?:fixed|external|overhead|stationary|reference|tracking|high[- ]speed)[- ](?:camera|sensor|tracker|encoder|imu|microphone)|(?:motion[- ]capture|mocap)(?: system)?)\b|(?:固定|外部|外置|高速|顶置)(?:相机|摄像机|传感器|编码器)|动作捕捉系统/gu;
const devices=t=>[...t.matchAll(device)].map(m=>m[0].replace(/-/gu,' '));
const exclusive=/^(?:the )?@(?: (?:reference|measurements?|signal|readings?|data|measurements? of [a-z]+))? (?:is |was |are |were )?(?:(?:reserved|dedicated|(?:only|exclusively|solely) used|used (?:only|exclusively|solely)) for (?:offline )?(?:evaluation|assessment|validation)|used for (?:offline )?(?:evaluation|assessment|validation) only)[.!]?$/u;
const chineseExclusive=/^@(?:的)?(?:测量值|数据|参考值|信号)?(?:仅|只|专门)用于(?:离线)?(?:评测|评估|评价|验证)[。！]?$/u;
const feedback=/\b(?:control(?:ler)?|commands?|feedback|governor|policy|policies|closed[- ]loop|real[- ]time|online)\b|控制|反馈|闭环|在线/u;
function exclusions(manuscript){
  const roles=new Map(),conflicts=new Set();
  for(const [ref,source] of Object.entries(manuscript)){
    if(typeof source!=='string')continue;
    for(const quote of source.split(/(?<=[.!?])\s+|(?<=[。！？])/u)){
      const text=fold(quote),names=devices(text);
      if(!names.length)continue;
      const sentence=text.replace(device,'@');
      if(names.length===1&&(exclusive.test(sentence)||chineseExclusive.test(sentence))){
        const evidence=roles.get(names[0])||[];
        evidence.push({ref,quote});
        roles.set(names[0],evidence);
      }else if(feedback.test(text)||/\b(?:not|except|also|sometimes|unless)\b|并非|并不|还用于/u.test(text)){
        for(const key of names)conflicts.add(key);
      }
    }
  }
  for(const key of conflicts)roles.delete(key);
  return roles;
}

// The status of a particular instrument only answers a binary role question.
// It says nothing about the source, precision, calibration, timestamps or
// sampling of an independent measurement.
const yesNo=/^(?:(?:please )?(?:state|specify|clarify|confirm|indicate|report|verify) (?:whether|if|that)|does|did|is|was|were|are) (?:the )?/u;
const consumer=/^(?:reference |feedback |position |force |motion )?(?:controller|governor|policy|control loop|feedback loop) (?:use[sd]?|receive[sd]?|relies on|rely on) (?:the )?@(?: (?:reference|signal|measurements?|data|readings?|estimate))?(?: or (?:an? |the )?on[- ]?board (?:estimate|measurement|signal))?$/u;
const input=/^@(?: (?:reference|signal|measurements?|data|readings?))? (?:(?:is |was |are |were )?(?:used |fed back )?(?:for |as |in |into )?(?:the )?(?:online |closed[- ]loop |real[- ]time )?(?:feedback|control|controller|control loop|feedback loop|feedback signal|control input)|(?:feeds?|enters?|drives?) (?:the )?(?:controller|control loop|feedback loop))$/u;
const chineseRole=/^(?:请)?(?:说明|明确|确认)?@(?:的)?(?:参考值|测量值|信号|数据)?是否(?:被)?(?:用于|参与|进入)(?:在线|实时|闭环)?(?:控制|反馈|控制回路|控制器)$/u;
function closedRole(q,roles,hit){
  const text=fold(q);
  const keys=devices(text);
  if(keys.length!==1||!roles.has(keys[0]))return;
  const role=text.replace(device,'@').replace(/[?.!。？]$/u,'');
  if(!chineseRole.test(role)){
    if(!yesNo.test(role))return;
    const question=role.replace(yesNo,'');
    if(!consumer.test(question)&&!input.test(question))return;
  }
  const page=hit.anchor?.match(/^p(\d+)#/u)?.[1];
  const candidates=roles.get(keys[0]);
  const cited=candidates.filter(e=>hit.refs.includes(e.ref));
  if(cited.length===1)return cited[0];
  if(candidates.length===1&&page&&candidates[0].ref.startsWith('p'+page+'#'))return candidates[0];
}

function sameScope(a,b){
  if(a.category!==b.category||a.rule?.id!==b.rule?.id)return false;
  if(['purpose','revisionGoal','experiment','population'].some(k=>
       (a[k]||b[k])&&a[k]!==b[k]))return false;
  if(a.anchor===b.anchor)return a.quote===b.quote;
  return a.quote===b.quote&&a.refs.includes(b.anchor)&&b.refs.includes(a.anchor);
}
const order={MUST_BLOCK:3,SHOULD_RAISE:2,TIER2_RADAR:1};

function reviewPurposes({hits,coverage,manuscript,accepted}){
  if(!hits.length||coverage.unreadPages?.length)return;
  const roles=exclusions(manuscript);
  const rows=coverage.decisions||[];
  const records=new Map(rows.map(r=>[r.id,r]));
  const ids=new Map(accepted?[...accepted].map(([id,h])=>[h,id]):[]);
  const owners=[],removed=new Set();
  const evidenceValid=h=>h.anchor&&h.quote&&manuscript[h.anchor]?.includes(h.quote)&&
    h.refs?.includes(h.anchor)&&h.refs.every(k=>typeof manuscript[k]==='string');
  for(const h of [...hits].sort((a,b)=>(order[b.severity]||0)-(order[a.severity]||0))){
    if(!h.comment||h.writingRuleId||h.rule||h.visualEvidence?.length||h.visualConflict||h.peerWarning||
        ['writing','submission'].includes(h.category)||h.severity==='MUST_BLOCK'||!evidenceValid(h))continue;
    const id=ids.get(h),record=records.get(id);
    if(accepted&&(!record||record.status!=='keep'||record.criterionId||['visual','writing','local'].includes(record.source)))continue;
    const before=h.comment,parts=atoms(before),cuts=[],kept=[];
    for(const part of parts){
      const evidence=closedRole(part,roles,h);
      if(evidence){cuts.push({kind:'explicit-exclusion',part,evidence});continue;}
      const key=requestPurpose(part);
      const owner=owners.find(o=>o.keys.has(key)&&sameScope(h,o.hit));
      if(owner)cuts.push({kind:'same-purpose',part,owner});
      else kept.push(part);
    }
    const targets=[...new Set(cuts.map(c=>c.owner).filter(Boolean))];
    // A union of edits to several different comments is not a single
    // subsuming owner. Never redirect an earlier merge to a partial cover.
    if(!kept.length&&targets.length>1)continue;
    if(cuts.length){
      const after=kept.map(s=>s.replace(/[;；]$/u,'.').replace(/^\p{Ll}/u,c=>c.toUpperCase())
        .replace(/([^.!?。！？])$/u,'$1.')).join(' ');
      const proof=cuts.flatMap(c=>c.evidence?[c.evidence]:[]);
      const refs=[...new Set([...h.refs,...proof.map(p=>p.ref)])];
      const reason=proof.length?'The cited instrument is explicitly reserved for assessment. No inference about the actual controller input follows.':
        'The same source and requested change are covered by the retained suggestion.';
      const edit={id,kind:proof.length?'explicit-exclusion':'same-purpose',before,after,refs,reason,
        removed:cuts.map(c=>({kind:c.kind,part:c.part,evidence:c.evidence,targetId:c.owner?.id}))};
      (coverage.scopeEdits??=[]).push(edit);
      if(record){record.purposeAudit=edit;record.refs=refs;}
      if(kept.length){
        h.comment=after;h.refs=refs;
      }else{
        removed.add(h);
        accepted?.delete(id);
        const target=targets[0];
        if(target){
          target.hit.refs=[...new Set([...target.hit.refs,...refs])];
          if(target.record)target.record.refs=target.hit.refs;
        }
        if(record){
          Object.assign(record,{status:target?'merge':'drop',reason,...(target?{targetId:target.id}:{})});
          for(const row of rows.filter(d=>d.status==='merge'&&d.targetId===id)){
            if(target)row.targetId=target.id;
            else{
              row.previousTargetId=id;
              delete row.targetId;
              row.status='unverified';
              row.reason='The retained target was answered. Check this related request independently.';
              const pending=coverage.unverifiedCandidates??=[];
              if(!pending.includes(row.id))pending.push(row.id);
            }
          }
        }
      }
    }
    if(kept.length)owners.push({id,hit:h,record,keys:new Set(kept.map(requestPurpose))});
  }
  for(let i=hits.length-1;i>=0;i--)if(removed.has(hits[i]))hits.splice(i,1);
}

module.exports={reviewPurposes,requestPurpose};
