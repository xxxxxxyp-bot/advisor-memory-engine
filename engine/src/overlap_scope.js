'use strict';

// A first read and a method check can independently cover the same operation.
// Remove only a self-contained, fully covered phrase. Keep all other clauses.
const clean=text=>text.normalize('NFKC').replace(/(\p{L})-\s*\r?\n\s*(?=\p{L})/gu,'$1')
  .replace(/[–—−]/g,'-').replace(/\s+/g,' ').trim().toLowerCase();
const sentences=text=>text.split(/(?<=[.!?])\s+(?=[A-Z])/u);
const weight=/\b(?:rotation(?:-to-\w+)? (?:loss )?weight(?:s|ing)?|(?:loss )?weight (?:on|for) rotation)\b/i;

function residualOverlap(primary,method,source){
  if(!/\bresiduals?\b/.test(source)||[...source.matchAll(new RegExp(weight,'gi'))].length!==1)return;
  if(![primary,method].every(s=>weight.test(s)&&/\bresiduals?\b/i.test(s)&&
      !/\b(?:base|frozen|nominal) (?:policy|branch|network)\b/i.test(s)))return;
  // A generic middle element is covered by the numerical weighting request.
  // A separate term (regularizer, translation, or another objective) is not.
  if(!/\b(?:numerical|numeric|ratio|coefficient|rotation-to-)\b/i.test(method))return;
  const middle=/,\s+(?:the )?(?:numeric(?:al)? )?(?:rotation (?:loss )?weight|(?:loss )?weight (?:on|for) rotation),? and /i;
  if(!middle.test(primary))return;
  const reduced=primary.replace(middle,' and ');
  return {
    kind:'residual-weight-overlap',
    comment:reduced+' '+method,
    rationale:'Reproducing the residual training requires the loss definition and its numerical weighting alongside the training settings.',
    reason:'Both requests concern the same residual loss weight. The numerical request covers the generic weight question.'
  };
}

const metric=/\b(?:(?:median|mean|maximum|minimum) )?relative[- ]error\b/gi;
const percentages=text=>[...text.matchAll(/\d+(?:\.\d+)?(?=\s*%)/g)].map(m=>Number(m[0]));
function errorOverlap(primary,method,source){
  const names=source.match(metric)||[],values=percentages(source);
  if(names.length!==1||values.length!==1)return;
  const printed=names[0].replace('-',' ');
  for(const text of [primary,method]){
    const topics=clean(text).match(metric)||[];
    if(topics.length!==1 || !['relative error',printed].includes(topics[0].replace('-',' ')))return;
    if(percentages(text).some(n=>n!==values[0])||!/denominator/i.test(text)||!/aggregation/i.test(text))return;
  }
  // An additional noun or qualifier prevents removal. For example, a request
  // for uncertainty or per-group counts is not a definition of the metric.
  const parts=sentences(primary);
  const definition=parts.find(part=>/^(?:please )?(?:define|specify|report|state|give|clarify) /i.test(part)&&
    /denominator/i.test(part)&&/aggregation/i.test(part)&&
    !clean(part).replace(metric,'').replace(/\b(?:please|define|state|report|specify|give|clarify|the|and|of|for|denominator|aggregation|normalization|basis)\b/g,'')
      .replace(/[\d%().,\s]/g,''));
  if(!definition)return;
  const rest=parts.filter(part=>part!==definition);
  // Preserve the question about the evaluation population. Distinct error
  // measures need not be numerically equal, even for an identical sample.
  const compare=rest.findIndex(t=>/evaluation set|evaluation population/i.test(t)&&/RMSE/i.test(t));
  const purpose=method.match(/ so it can be reconciled with (?:the )?(per-\w+ )?RMSEs? in (Table [\w-]+)\.?$/i);
  let normalized=method;
  if(compare>=0&&purpose){
    const table=rest[compare].match(/\bTable [\w-]+/i)?.[0];
    if(!table||clean(table)!==clean(purpose[2]))return;
    if(purpose[1]&&!clean(rest[compare]).includes(clean(purpose[1])))
      rest[compare]=rest[compare].replace(/\bRMSEs?\b/i,word=>purpose[1]+word);
    normalized=method.slice(0,purpose.index)+'.';
  }
  return {
    kind:'relative-error-overlap',
    comment:[normalized,...rest].join(' '),
    rationale:compare>=0?'Interpreting the relative error requires its normalization, aggregation and evaluation population. Absolute RMSEs can use a different population.':
      'The denominator and aggregation determine how to reproduce the stated relative error.',
    reason:'Both requests ask for the same relative-error denominator and aggregation at the same reported value.'
  };
}

// A trial allocation is not a result. Remove the request for a count only
// when the quoted schedule itself gives the two signed allocations. A request
// for additional strata needs its own check against the author's actual claim.
const motionClaim=/\b(?:isotrop\w*|(?:counter-?|anti-?)?clockwise|c?cw|directional\w*|(?:both|each|either|all|opposite) (?:rotation )?directions?|direction[- ](?:dependent|independent|invariant|specific|agnostic)|(?:sign|direction) of rotation|rotation (?:sign|direction)|regardless of (?:the )?direction)\b/;
function directionEdit(hit,record,manuscript){
  if(hit.category!=='quantitative'||hit.severity!=='TIER2_RADAR'||
      !/\b\d+ trials per direction at ±\s*\d+(?:\.\d+)? (?:rad|deg) and \d+ at ±\s*\d+(?:\.\d+)? (?:rad|deg)\b/.test(clean(hit.quote)))return;
  const source=clean(manuscript[hit.anchor]);
  if(/\b(?:excluded|discarded|missing|planned|intended|only|except|not|up to)\b/.test(source))return;
  const parts=sentences(hit.comment);
  const allocation=/, including (?:the )?(?:sample|trial) count per direction\.$/i;
  const split=/^(?:please )?(?:report|give|provide) (?:the )?([\w ,]+) separately for clockwise and counter-?clockwise (?:target )?directions\.$/i;
  let changed=false,unsupported=false;
  const kept=parts.map(part=>{
    const request=part.replace(allocation,'.');
    const metrics=split.exec(request)?.[1];
    if(!metrics||!metrics.split(/[, ]+/).every(word=>
      /^(?:results?|and|holding|errors?|peak|force|qualification|rates?|success|mean|median)$/i.test(word)))return part;
    if(request!==part)changed=true;
    // Static anisotropy cannot establish an asserted invariance under motion
    // reversal. Abstain if the text discusses either direction or invariance.
    if(/\bisotrop(?:ic|y)\b[^.?!]*\bclaim\b/i.test(record.issue)&&
        hit.refs.some(ref=>/\banisotrop(?:ic|y)\b/.test(clean(manuscript[ref])))&&
        !motionClaim.test(clean(Object.values(manuscript).join(' ')))){
      changed=unsupported=true;
      return '';
    }
    return request;
  }).filter(Boolean);
  if(!changed)return;
  return {kind:'direction-allocation',after:kept.join(' '),
    reason:unsupported?'The trial counts are explicit. Static anisotropy does not establish the alleged isotropic performance claim or require a new direction-wise analysis.':
      'The signed trial counts are specified. The results by direction are a separate question.'};
}

// Limit removal to an independently audited sentence about the same class
// and the same reported aggregate. Never remove a threshold or a qualifier.
function classCountEdit(hit,record,{coverage,accepted,records,manuscript}){
  if(!/sample count/i.test(hit.comment))return;
  const parts=sentences(hit.comment);
  if(parts.length<2)return;
  for(const check of coverage.checks||[]){
    if(check.type!=='macro-f1'||check.status!=='review'||!check.missing||!hit.refs.includes(check.anchor))continue;
    const name=clean(check.missing);
    const owner=[...accepted].find(([id,h])=>records.get(id)?.source==='local'&&records.get(id).status==='keep'&&
      h.anchor===check.anchor&&h.quote&&manuscript[h.anchor]?.includes(h.quote)&&
      clean(h.comment).includes('report the '+name+' sample count and f1'));
    if(!owner)continue;
    const duplicate=parts.find(s=>clean(s).replace(/^please /,'')==='report the '+name+' sample count.');
    const proof=duplicate&&record.answerAudit?.find(a=>a.verified&&a.ref===check.anchor&&typeof a.quote==='string'&&
      clean(manuscript[a.ref]).includes(clean(a.quote))&&clean(a.quote).includes(name)&&
      typeof a.residual==='string'&&clean(a.residual).replace(/^please /,'')===clean(duplicate).replace(/^please /,''));
    if(!proof)continue;
    const after=parts.filter(s=>s!==duplicate).join(' ');
    if(after)return {kind:'class-count-overlap',after,coveredBy:owner[0],
      reason:'The aggregate metric check already requests the '+check.missing+' sample count for this evaluation.'};
  }
}

// Replace a narrowly stated question only when its units, population and
// numerical claim can be checked without relying on the model's reasoning.
const countWords='zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
function count(word){
  const n=/^\d+$/.test(word)?Number(word):countWords.indexOf(word);
  return Number.isSafeInteger(n)&&n>0?n:null;
}
const uncertain=/\b(?:not|except|different|only if|planned|proposed schedule|unconfirmed|intended|excluded|discarded|up to|approximately|about|at least|at most)\b/;

function forecastCount(hit,parts,passages){
  const m=/^(?:please )?(?:specify|report|give|state) the number of records and samples per record for the (\d+(?:\.\d+)?\s*[a-zA-Zµμ]+) forecast RMSE(?: and how they relate to the (\w+) held[- ]out conditions)?[.?]$/.exec(
    parts[0].replace(/^[A-Z]/,c=>c.toLowerCase()));
  if(!m)return;
  // Preserve case-sensitive SI prefixes. The count of targets is a
  // per-record count only when all of them came from a single record.
  const units=m[1].replace(/\s/g,'');
  const matches=passages.flatMap(({ref,raw})=>sentences(raw.replace(/(\p{L})-\s*\n\s*(?=\p{L})/gu,'$1')
    .replace(/\s+/g,' ')).filter(s=>/\bforecast\b/i.test(s)&&
      s.replace(/\s/g,'').includes(units+'RMSE')).map(s=>({ref,s})));
  if(matches.length!==1||matches[0].ref!==hit.anchor||uncertain.test(clean(matches[0].s)))return;
  const proof=/\b(\d+(?:\.\d+)?\s*[a-zA-Zµμ]+) RMSE (?:across|over) ([1-9]\d*(?:,\d{3})*) (?:held[- ]out )?(?:target times|samples) from (?:one|a single|1) record\b/;
  const evidence=matches[0].s.match(proof);
  if(!evidence||evidence[1].replace(/\s/g,'')!==units||
     !hit.quote.replace(/\s+/g,' ').includes(evidence[0])||
     !matches[0].s.endsWith(evidence[0]+'.'))return;
  let relation='';
  if(m[2]){
    const size=count(m[2]);
    const groups=passages.filter(p=>p.ref!==hit.anchor&&hit.refs.includes(p.ref)&&
      count(p.text.match(/\bon (\w+) held[- ]out conditions\b/)?.[1])===size);
    if(!size||groups.length!==1||uncertain.test(groups[0].text))return;
    // Distinct evaluations can still share data. Preserve the provenance
    // question and never infer that the displayed trace is this record.
    relation='Clarify how the record used for the '+m[1]+' forecast RMSE relates to the '+m[2]+' held-out conditions.';
  }
  return {kind:'forecast-count',after:[relation,...parts.slice(1)].filter(Boolean).join(' '),
    reason:'The forecast states both its evaluation count and single source record. Counts alone do not establish provenance.'};
}

function equivalentSchedule(hit,parts,passages){
  const q=clean(parts[0]).match(/^(?:please )?reconcile the (\d+(?:\.\d+)?)\s*(ms|s) policy cycle in (algorithm \d+) with the (?:stated )?(\d+(?:\.\d+)?)\s*hz action endpoints\.$/);
  if(!q)return;
  const [,period,unit,label,rate]=q;
  const seconds=Number(period)/(unit==='ms'?1000:1);
  if(!Number.isFinite(seconds)||seconds<=0||Math.abs(seconds*Number(rate)-1)>Number.EPSILON)return;
  const frequency=/\b(\d+(?:\.\d+)?)\s*hz action endpoints\b/g;
  const rateEvidence=clean(hit.quote);
  const endpoints=passages.flatMap(p=>[...p.text.matchAll(frequency)]);
  if(endpoints.length!==1||endpoints[0][1]!==rate||!rateEvidence.includes(endpoints[0][0])||
     !/\ball (?:methods|policies|variants) used\b/.test(rateEvidence)||uncertain.test(endpoints[0].input))return;
  // A heading is often in a separate PDF block. Follow only the cited
  // algorithm's own schedule, never an adjacent algorithm or sensor clock.
  const headers=passages.filter(p=>hit.refs.includes(p.ref)&&p.text.startsWith(label+' ')&&
    /\boutput: (?:executed )?(?:actuator|action) endpoints\b/.test(p.text));
  if(headers.length!==1)return;
  const header=headers[0];
  const cycles=passages.flatMap(p=>[...p.text.matchAll(/\b(\d+(?:\.\d+)?)\s*(ms|s) policy cycle\b/g)].map(m=>({p,m})));
  if(cycles.length!==1)return;
  const [{p,m}]=cycles;
  if(m[1]!==period||m[2]!==unit||!p.text.includes('each '+m[0])||
      (p!==header&&(p.index!==header.index+1||/\balgorithm\b/.test(p.text)))||
      uncertain.test(p.text)||uncertain.test(header.text))return;
  return {kind:'equivalent-schedule',after:parts.slice(1).join(' '),refs:[...new Set([...hit.refs,p.ref])],
    reason:'The stated policy period and endpoint frequency are reciprocal. This only identifies the schedule, not latency or execution time.'};
}

function signedTotal(list){
  const seen=new Set();
  let total=0,unit;
  for(const entry of list.split(/, (?:and )?| and /)){
    const m=entry.match(/^(\d+)(?: trials per direction)? at ±\s*(\d+(?:\.\d+)?) (rad|deg)$/);
    if(!m||!count(m[1])||!Number.isFinite(Number(m[2]))||Number(m[2])<=0||
       seen.has(Number(m[2]))||unit&&unit!==m[3])return;
    seen.add(Number(m[2]));
    unit=m[3];
    total+=2*count(m[1]); // one bin for each sign
  }
  if(seen.size>1)return total;
}

function balancedAllocation(hit,parts,passages){
  const q=clean(parts[0]).match(/^map the (\d+) trials to the ([a-z]+) grid \(trials per ([a-z, ]+)direction and magnitude\) and reconcile this with the ['‘](\w+) per \2 condition['’] statement\.$/);
  if(!q)return;
  const total=count(q[1]),factor=q[2],per=count(q[4]),quote=clean(hit.quote);
  const source=passages.find(p=>p.ref===hit.anchor);
  if(!total||!per||!source||uncertain.test(source.text)||
     !source.text.includes('each configuration underwent '+quote+'.')||
     q[3].split(/[, ]+/).some(s=>s&&!source.text.split(/\W+/).includes(s)))return;
  const allocation=quote.match(/^(\w+) trials per ([a-z]+) condition, with (\d+ trials per direction .+)$/);
  if(!allocation||allocation[2]!==factor||count(allocation[1])!==per||signedTotal(allocation[3])!==total)return;
  // Require independent evidence of the group count AND the same
  // per-configuration total. Marginals alone do not give the joint table.
  const plans=passages.flatMap(p=>[...p.text.matchAll(/\b(\d+) paired (?:[\w-]+ )?trials across (\w+) ([a-z]+) conditions\b/g)]
    .filter(m=>m[3]===factor).map(m=>({p,m})));
  if(plans.length!==1)return;
  const [{p:plan,m}]=plans;
  if(uncertain.test(plan.text)||count(m[1])!==total||count(m[2])*per!==total)return;
  const totals=passages.filter(p=>/\bincludes all \d+ trials per configuration\b/.test(p.text));
  if(totals.length!==1||uncertain.test(totals[0].text)||
      !totals[0].text.includes('includes all '+total+' trials per configuration')||
      source.index<=plan.index||source.index>=totals[0].index)return;
  return {kind:'trial-marginals',after:['Within each '+factor+' condition, report the trial allocation by direction and angular magnitude.',...parts.slice(1)].join(' '),
    refs:[...new Set([...hit.refs,plan.ref,totals[0].ref])],
    reason:'The per-condition counts and the signed magnitude counts each sum to the stated total. Their joint allocation is a separate question.'};
}

function numericalEdit(hit,{manuscript,blocks}){
  if(hit.severity!=='TIER2_RADAR'||!hit.refs.includes(hit.anchor)||!/(?:forecast RMSE|policy cycle|trials to the \w+ grid)/i.test(hit.comment))return;
  if(!Object.values(manuscript).every(raw=>typeof raw==='string'))return;
  const passages=Object.entries(manuscript).map(([ref,raw],index)=>({ref,index,raw,text:clean(raw)}));
  const parts=sentences(hit.comment);
  const edit=forecastCount(hit,parts,passages)||equivalentSchedule(hit,parts,passages)||balancedAllocation(hit,parts,passages);
  if(edit&&(!edit.refs||edit.refs.every(ref=>blocks.has(ref))))return edit;
}

function applyOverlapScope(state){
  const {records,accepted,manuscript,blocks,coverage,unreadPages=[]}=state;
  const edits=coverage.scopeEdits??=[];
  const candidates=[];
  for(const [id,hit] of accepted){
    const record=records.get(id);
    if(record?.status!=='keep'||['local','visual'].includes(record.source)||hit.visualEvidence?.length||
       hit.visualConflict||hit.severity==='MUST_BLOCK'||!hit.quote||!hit.comment||
       !blocks.has(hit.anchor)||!manuscript[hit.anchor]?.includes(hit.quote))continue;
    if(!unreadPages.length&&!hit.rule&&!record.criterionId&&hit.refs?.every(ref=>blocks.has(ref)&&typeof manuscript[ref]==='string')){
      const edit=directionEdit(hit,record,manuscript)||classCountEdit(hit,record,state)||numericalEdit(hit,state);
      if(edit){
        edits.push({id,before:hit.comment,refs:hit.refs,...edit});
        hit.comment=edit.after;
        if(edit.refs)record.refs=hit.refs=edit.refs;
        if(edit.kind==='forecast-count'||edit.kind==='trial-marginals'||edit.kind==='equivalent-schedule')
          record.reason=hit.rationale=edit.reason;
        if(!edit.after){
          accepted.delete(id);
          Object.assign(record,{status:'drop',reason:edit.reason});
          for(const other of records.values())if(other.status==='merge'&&other.targetId===id){
            other.status='unverified';
            other.reason='The target was removed. Check this question independently.';
            other.previousTargetId=id;
            delete other.targetId;
          }
          continue;
        }
      }
    }
    candidates.push({id,record,hit});
  }
  for(const method of candidates.filter(c=>c.record.source==='method-check')){
    const b=method.hit;
    if(b.rule||method.record.criterionId)continue;
    const matches=[];
    for(const owner of candidates){
      const a=owner.hit;
      if(owner.record.source==='method-check'||a.anchor!==b.anchor||a.category!==b.category)continue;
      const source=clean(manuscript[a.anchor]);
      const edit=residualOverlap(a.comment,b.comment,source)||errorOverlap(a.comment,b.comment,source);
      if(!edit)continue;
      const witness=edit.kind==='residual-weight-overlap'?weight:/\brelative[- ]error\b/i;
      if([a,b].every(h=>witness.test(clean(h.quote))))matches.push({owner,edit});
    }
    if(matches.length!==1)continue;
    const [{owner,edit}]=matches;
    const a=owner.hit,refs=[...new Set([a.anchor,...a.refs,...b.refs])];
    if(refs.some(ref=>!blocks.has(ref)||typeof manuscript[ref]!=='string'))continue;
    const severity=b.severity==='SHOULD_RAISE'?b.severity:a.severity;
    edits.push({id:owner.id,kind:edit.kind,before:a.comment,after:edit.comment,reason:edit.reason,
      refs,mergedId:method.id,mergedComment:b.comment});
    Object.assign(a,{comment:edit.comment,rationale:edit.rationale,refs,severity});
    Object.assign(owner.record,{reason:a.rationale,refs,severity,category:a.category});
    Object.assign(method.record,{status:'merge',targetId:owner.id,reason:edit.reason});
    for(const row of records.values())if(row.status==='merge'&&row.targetId===method.id)row.targetId=owner.id;
    accepted.delete(method.id);
  }
}

module.exports={applyOverlapScope};
