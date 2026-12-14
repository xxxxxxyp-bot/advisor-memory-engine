'use strict';
const {answerRefs}=require('./review_evidence');
const {explicitAnswer,classify}=require('./review_requests');

// Resolve an elided quote only within the same verified source block.
// Each fragment has to occur once in order and the resulting continuous
// quotation must include the independently chosen source sentence.
function expandQuote(answer,ref,proof,manuscript,sourceQuote){
  if(answer.verified||answer.originalRef!==ref||typeof answer.quote!=='string')return;
  const parts=answer.quote.split(/\.{3}|…/u).map(t=>t.trim()).filter(Boolean);
  if(parts.length<2||parts.some(t=>!/[\p{L}\d]/u.test(t)))return;
  const text=manuscript[ref];
  if(!text)return;
  let start,end=0;
  for(const part of parts){
    const exact=sourceQuote(text,part);
    if(!exact || text.indexOf(exact)!==text.lastIndexOf(exact))return;
    const i=text.indexOf(exact);
    if(i<end)return;
    start??=i;
    end=i+exact.length;
  }
  const quote=text.slice(start,end);
  if(!quote.includes(proof))return;
  Object.assign(answer,{ref,quote,verified:true,elidedQuote:answer.quote});
}
const round=n=>Number(n.toFixed(2));
function plotQuestions({vision,manuscript,blocks,records}) {
  const result=[];
  for(const plot of vision?.plots||[]) {
    const s=plot.calibration?.summary;
    if(!s?.separated)continue;
    const locate=text=>{
      const refs=Object.keys(manuscript).filter(k=>blocks.get(k).page===plot.page && manuscript[k]===text);
      return refs.length===1?refs[0]:null;
    };
    const anchor=locate(plot.caption),stat=locate(s.label);
    const label=plot.label, unit=s.unit;
    const detail='The '+s.count+' visible markers in '+label+' give an estimated maximum absolute error of '+
      round(s.max)+unit+' near x = '+round(s.at)+' and RMSE of '+round(s.rmse)+unit+
      '. The printed summary gives '+s.printedMax+unit+' and '+s.printedRmse+unit+', respectively. '+
      'Plotted values may be aggregates, a subset, or coincident points. The graphic alone cannot establish a calculation error.';
    const request='Clarify whether the markers in '+label+' represent individual measurements, a subset, or aggregates, and which observations were used for the reported RMSE and maximum absolute error.';
    const id=records.size;
    const record={id,anchor,refs:[anchor,stat].filter(Boolean),source:'visual',issue:detail,
      status:'unverified',reason:'Check both image readings, original caption and printed statistics.'};
    records.set(id,record);
    plot.decisionId=id;
    if(!anchor||!stat||!plot.dual||!plot.reads.every(r=>r.summaryVerified && r.axesVerified && r.separationVerified))continue;
    const evidence={page:plot.page,label,kind:'chart',detail,region:'Vector plot within '+label,
      models:plot.reads.map(r=>r.model)};
    result.push({record,request,evidence,quote:plot.caption});
  }
  return result;
}

// Each recovery needs an independently located author answer in the complete
// manuscript. Keep failures visible without promoting an unsupported request.
async function crossCheck({vision,callLlm,askPeer,manuscript,unreadPages,records,accepted,blocks,
    sourceQuote,auditWholeComments,failure,coverage}) {
  const work=plotQuestions({vision,manuscript,records,blocks});
  if(!callLlm.peerModel||callLlm.peerModel===callLlm.model||unreadPages.length)return;
  for(const record of records.values()) {
    if(!record.pendingRestore || record.status!=='unverified')continue;
    const proof=record.restoreEvidence;
    if(proof && blocks.has(proof.ref) && sourceQuote(manuscript[proof.ref],proof.quote))
      work.push({record,request:proof.request,quote:proof.quote,anchor:proof.ref});
  }
  if(!work.length)return;
  const requests=work.map(({record,request,evidence,anchor})=>({
    id:record.id,issue:record.issue,request,visualEvidence:evidence,
    passages:Object.fromEntries([...new Set([...(record.refs||[]),anchor||record.anchor])].filter(k=>blocks.has(k)).map(k=>[k,manuscript[k]]))
  }));
  const prior=[...accepted.values()].map(h=>({refs:h.refs,comment:h.comment}));
  const review=coverage.peerReview={model:callLlm.peerModel,requests:requests.map(r=>r.id),verified:[]};
  let answers;
  try {
    answers=await auditWholeComments(askPeer,manuscript,requests,{existing:prior,
      instruction:'Independently search every section for the specific answer to each request. Keep distinct reproducibility issues even without a matching rubric. Dismiss exact duplicates of existing. For graphic evidence, the quoted estimates are approximate visible marks only. Look for an explicit sampling or aggregation explanation. A printed statistic alone does not establish which measurements underlie the marks. Never infer a data error or require a new experiment. Cite a short contiguous quote in a single relevant block, not a multi-cell table. Use the original manuscript language.'});
  } catch(e) {
    review.error=failure(e);
    if(vision)vision.warnings.push('Peer manuscript check: '+review.error);
    return;
  }
  for(const {record,request,evidence,quote,anchor=record.anchor} of work) {
    const a=answers.get(record.id);
    if(!a)continue;
    if(!evidence)expandQuote(a,anchor,quote,manuscript,sourceQuote);
    record.peerReview={model:review.model,request,...a};
    if(!a.verified)continue;
    review.verified.push(record.id);
    const refs=[...new Set([anchor,...(record.refs||[]),...answerRefs(a)].filter(r=>blocks.has(r)))];
    if(!['missing','partial'].includes(a.status)||explicitAnswer(a.residual,manuscript,refs)) {
      record.status='drop';record.reason=a.answer;continue;
    }
    const grade=classify({category:evidence?'quantitative':a.category||record.category||'reproducibility',severity:a.severity});
    // The requested clarification is bounded by the measured evidence.
    // Do not import a free-form claim of numerical error from a model.
    const english=/[a-z]{3}/i.test(manuscript[anchor]);
    const comment=evidence&&english?request:a.residual.trim();
    const rationale=evidence?evidence.detail:a.impact;
    Object.assign(record,{anchor,refs,...grade,status:'keep',reason:rationale});
    delete record.criterionId;
    accepted.set(record.id,{...blocks.get(anchor),anchor,quote,refs,comment,rationale,...grade,
      ...(evidence?{visualEvidence:[evidence]}:{})});
  }
}
module.exports={crossCheck,plotQuestions,expandQuote};
