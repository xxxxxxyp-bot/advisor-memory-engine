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

function applyOverlapScope({records,accepted,manuscript,blocks,coverage}){
  const edits=coverage.scopeEdits??=[];
  const candidates=[];
  for(const [id,hit] of accepted){
    const record=records.get(id);
    if(record?.status!=='keep'||['local','visual'].includes(record.source)||hit.visualEvidence?.length||
       hit.visualConflict||hit.severity==='MUST_BLOCK'||!hit.quote||!hit.comment||
       !blocks.has(hit.anchor)||!manuscript[hit.anchor]?.includes(hit.quote))continue;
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
