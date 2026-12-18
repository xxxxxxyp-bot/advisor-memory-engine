'use strict';
// Local reading of a clean-manuscript index. The model's wording is never
// treated as evidence. Only valid source addresses enter this projection.
const {expandContexts}=require('./mentor_context');
const {verifySpans}=require('./mentor_spans');
const {adjudicate}=require('./mentor_proof');
const {inferPurposes}=require('./mentor_purpose');
const {textMap}=require('./review_inquiry');
const {createHash}=require('node:crypto');
const sourceHash=visible=>createHash('sha256').update(JSON.stringify(visible)).digest('hex');

const normalize=t=>t.normalize('NFKC').replace(/(\p{L})-\s+(?=\p{Ll})/gu,'$1').replace(/\s+/gu,' ').toLowerCase();
const stop=new Set(('the and for was but has are not one two per may can our form time about after also among another before both control corresponding data during each experiment experimental figure first following have from given include including into method more other over paper provided report report result same sensor show shown signal state system table test than that their these this those through trial under used using what when where whether which while with would').split(' '));
function tokens(s){
  return new Set((normalize(s).match(/[a-z]{3,}|\p{Script=Han}{2,}/gu)||[])
    .map(t=>t.replace(/s$/u,'')).filter(t=>!stop.has(t)));
}
const overlap=(a,b)=>[...a].filter(v=>b.has(v)).length;
const addresses=visible=>new Map(Object.keys(visible).map((k,i)=>[k,i]));
function indexFacts(visible,facts){
  const order=addresses(visible);
  const records=[];
  for(const f of facts){
    if(!Array.isArray(f?.refs)||!f.refs.length||f.refs.some(k=>typeof k!=='string'||!order.has(k)))continue;
    const refs=[...new Set(f.refs)].sort((a,b)=>order.get(a)-order.get(b));
    const raw=refs.map(k=>visible[k]).join('\n');
    records.push({refs,raw,words:tokens(raw)});
  }
  return records;
}

// Each predicate is evaluated over ONE continuous source passage. A set
// of lexical cues is a reading aid and cannot resolve a scientific issue.
const conditions={
  choice:[
    /\b(?:chose|chosen|selected|selection|instead|rather than|compared|comparison|alternative|baseline|because|balance|overcome)\b/u,
    /\b(?:because|since|balance|constraint|cost|may misclassify|misclassif\w*|fail\w*|limit\w*|advantage\w*|cannot|does not uniquely|allow\w*|enabl\w*|avoid\w*|free of|compact\w*)\b/u
  ],
  mechanism:[
    /\b(?:due to|caused? by|induc\w*|allow\w*|enabl\w*|because|driven|leads? to|accumulat\w*|result\w* in)\b/u,
    /\b(?:larger|smaller|pronounced|stronger|higher|lower|combin\w*|increas\w*|decreas\w*|reduc\w*|accumulat\w*)\b/u
  ],
  panels:[/\bfig(?:ure)?\.?\s*\d/u,/\([a-z]\).+\([a-z]\)/u,/\b(?:show\w*|represents?|correspond\w*|respectively|illustrat\w*)\b/u],
  consistency:[/\b(?:defines?|outputs?|reference|calculat\w*|denotes?|estimated|given by)\b/u],
  allocation:[/\b(?:all|total|includes?)\b[^.]*\b(?:samples?|trials?|measurements?|observations?)\b[^.]*\b(?:per|each|across)\b/u,
    /\b(?:trials?|measurements?|samples?)\s+(?:per|for each)\s+(?:\w+\s+)?(?:condition|group|case|level)/u,
    /\b(?:trials?|measurements?|samples?)\s+(?:across|under|over)\b/u,
    /\b(?:denominator|experimental unit|unit of analysis)\b/u],
  scope:[/\bqualitative(?:ly)?\b/u,/\b(?:quantitative(?:ly)?|real.world|hardware|physical)\b[^.]*\b(?:test\w*|evaluat\w*|measur\w*|validation|trials?)\b/u,
    /\b(?:hardware|physical|real.world)\b[^.]*\b\d+(?:\/\d+| of \d+|%| (?:trials?|samples?|runs?))/u]
};
function taskFor(hit,purpose){
  const s=normalize(hit.comment);
  if(/\b(?:allocation|distributed|distribution|per condition)\b/u.test(s)&&/\b(?:denominator|experimental unit|trials?)\b/u.test(s))return 'allocation';
  if(purpose==='hardware-scope'||/\bqualitative\w*\b/u.test(s)&&/\bquantitative\w*\b/u.test(s))return 'scope';
  if(['controller-choice','estimator-choice','region-selection'].includes(purpose)||hit.purpose==='alternative')return 'choice';
  if(purpose==='panel-roles')return 'panels';
  if(hit.purpose==='mechanism')return 'mechanism';
}
function family(m) {
  const s=normalize([m.attention,m.pass].join(' '));
  if(/\b(?:alternative|choice|rationale)\b|替代|选型/u.test(s))return 'choice';
  if(/\b(?:mechanism|physical cause)\b|物理机制/u.test(s))return 'mechanism';
  if(/\b(?:panel|figures)\b|面板/u.test(s))return 'panels';
  if(/\b(?:consistency|terminology)\b|一致性/u.test(s))return 'consistency';
  if(/\b(?:denominators?|experimental unit)\b|统计分母/u.test(s))return 'allocation';
  if(/\b(?:hardware|scope|simulation)\b|真机/u.test(s))return 'scope';
}
function gather(visible,records,span,ctx,comment,kind,rust){
  const start=ctx??span;
  const core=tokens(start.quote),question=tokens(comment);
  const anchors=new Set(start.refs);
  // Keep assertions independent. A common block in two records must not
  // collapse all their neighbouring statements into one long quotation.
  const counts=new Map();
  for(const r of records)for(const t of r.words)counts.set(t,(counts.get(t)||0)+1);
  const score=(terms,words)=>[...terms].reduce((s,t)=>s+(words.has(t)?Math.log((records.length+1)/((counts.get(t)||0)+1)):0),0);
  const patterns=[...conditions[kind]];
  if(kind==='choice'&&/\b(?:for comparison|comparative trial|baseline trial)\b/u.test(normalize(start.quote)))
    patterns.push(/\b(?:failed|failure|succeeded|improved|reduced|outperformed|did not)\b/u);
  if(kind==='allocation'&&/\bcross(?:ed)?\b|joint|combination|×|factorial/iu.test(comment))
    patterns.push(/(?:each|every) (?:individual )?(?:combination|cell)|fully crossed|full factorial/u);
  const candidates=[{refs:start.refs,raw:start.quote,words:core,source:true},...records].flatMap(r=>{
    const direct=r.refs.some(k=>anchors.has(k));
    const a=score(core,r.words),b=score(question,r.words);
    if(!direct&&!(a>0&&(b>0||overlap(core,r.words)>=2)))return [];
    const strength=(a+b)/Math.sqrt(1+r.words.size);
    return [{...r,strength,direct}];
  });
  const passagesByKey=new Map();
  for(const c of candidates){
    let last;
    for(const ref of c.refs){
      const [p,n]=ref.split('#');
      if(!last||last.refs.at(-1)!==p+'#'+(Number(n)-1)){
        last={anchor:ref,refs:[],quote:'',strength:c.strength};
        passagesByKey.set(c.refs.join(',')+'/'+ref,last);
      }
      last.refs.push(ref);last.quote+=(last.quote?'\n':'')+visible[ref];
    }
  }
  const sources=[...passagesByKey.values()];
  const contexts=expandContexts(visible,sources,{rust});
  const blocks=sources.map((s,i)=>{
    const fragment=contexts[i]??s;
    const words=tokens(fragment.quote);
    const near=s.refs.some(k=>anchors.has(k));
    const relevance=(score(core,words)+score(question,words))/Math.sqrt(1+words.size);
    return {text:normalize(fragment.quote),refs:fragment.refs,words,near,relevance,
      evidence:{anchor:s.anchor,quote:s.quote,refs:s.refs,...(contexts[i]?{context:contexts[i]}:{})}};
  }).filter(b=>b.near||overlap(core,b.words)>0);
  const chosen=new Map();
  function remember(b){
    chosen.set(b.refs.join(','),b.evidence);
    return b.refs;
  }
  const answers=patterns.map(pattern=>{
    const candidates=blocks.filter(b=>pattern.test(b.text));
    if(kind==='consistency'){
      const first=candidates.find(b=>b.near);
      const pairs=text=>{
        const list=normalize(text).match(/[a-z]{3,}/gu)||[];
        return new Set(list.slice(1).map((t,i)=>list[i]+' '+t));
      };
      const other=first&&candidates.filter(b=>!b.near&&!b.refs.some(ref=>first.refs.includes(ref))&&
        overlap(pairs(start.quote),pairs(b.text))>0).sort((a,b)=>b.relevance-a.relevance)[0];
      return {refs:[...new Set([first,other].filter(Boolean).flatMap(remember))],found:!!other};
    }
    // The best supported passage for each required condition, including ties.
    let best=-1,selected=[];
    for(const b of candidates){
      if(b.relevance>best){best=b.relevance;selected=[b];}
      else if(b.relevance===best)selected.push(b);
    }
    return {refs:[...new Set(selected.flatMap(remember))],found:selected.length>0};
  });
  const order=addresses(visible);
  const job={mode:'pass',requirements:answers.map(()=>kind==='consistency'),answers:answers.map(({refs,found},part)=>
    ({part,state:found?'covered':'missing',scope:'same',refs:refs.map(k=>order.get(k))}))};
  const refs=[...new Set([...anchors,...answers.flatMap(a=>a.refs)])];
  return {job,result:{kind,refs,context:ctx??null,evidence:[...chosen.values()],checks:answers}};
}

function locateEvidence({visible,facts,queries,byAnnotation,rust=true}){
  const spans=verifySpans(visible,queries,{rust});
  const contexts=expandContexts(visible,spans,{rust});
  const records=byAnnotation?null:indexFacts(visible,facts);
  const jobs=[],results=queries.map(()=>null);
  for(const [i,q] of queries.entries()){
    if(!spans[i]||!Object.hasOwn(conditions,q.kind)||typeof q.comment!=='string')continue;
    const scoped=records??indexFacts(visible,byAnnotation.get(q.annotationId)??[]);
    const {job,result}=gather(visible,scoped,spans[i],contexts[i],q.comment,q.kind,rust);
    jobs.push(job);results[i]=result;
  }
  const coverage=adjudicate(jobs,{rust});
  let pos=0;
  for(const r of results)if(r)r.cueCoverage=coverage[pos++];
  return results;
}

// Opt-in local mode. Never use the machine-written index as an authority
// to pass, suppress or rewrite a comment. Writing has its own reading cuts.
function reviewIndex({pages,hits,items,sourceIndex,local=[],rust=true}){
  const visible=textMap(pages);
  if(!Array.isArray(sourceIndex?.facts)||sourceIndex.hash!==sourceHash(visible))
    throw Error('Mismatched manuscript index');
  const facts=sourceIndex.facts;
  const purposes=inferPurposes(hits,{rust});
  const selected=[];
  hits.forEach((h,i)=>{
    if(h.localOnly||h.memoryOnly||h.writingRuleId||['writing','visual'].includes(h.category))return;
    const kind=taskFor(h,purposes[i].purpose);
    if(!kind)return;
    const matching=items.filter(m=>m.task==='science'&&family(m)===kind&&
      (m.kind!=='followup'||local[i]?.memoryIds?.includes(m.id)));
    if(matching.length===1)selected.push({i,kind,m:matching[0]});
  });
  if(!selected.length)return [];
  const rows=locateEvidence({visible,facts,rust,byAnnotation:sourceIndex.byAnnotation,
    queries:selected.map(({i,kind})=>({...hits[i],kind}))});
  return selected.flatMap(({i,m},j)=>!rows[j]?[]:[{hitIndex:i,id:m.id,task:m.task,kind:m.kind,
    status:'reference',sufficiency:'unconfirmed',index:rows[j],purposeMatch:purposes[i]}]);
}
// Protocol definitions and repeated symbols may rank far below a near-exact
// caption match. Retain their addresses independently of lexical rank.
function conditionRefs(visible,kind){
  if(!['allocation','scope','consistency'].includes(kind))return [];
  return Object.keys(visible).filter(k=>{
    const text=normalize(visible[k]);
    return conditions[kind].some(p=>p.test(text));
  });
}
module.exports={sourceHash,indexFacts,locateEvidence,reviewIndex,conditionRefs,taskFor};
