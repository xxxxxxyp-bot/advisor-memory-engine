'use strict';
const {reviewFigures}=require('./figure_review');
const {reviewPurposes}=require('./review_purpose');
const {discover,verify,attach,checkOverview,textMap}=require('./review_inquiry');

// Require standalone chapter labels on independent pages. A running head,
// an ordinary numbered section or one mention in prose cannot split a paper.
function chapterGroups(pages){
  const groups=[];
  for(const p of pages){
    const bodies=p.textBlocks.map(b=>b.text?.trim()).filter(Boolean);
    const first=bodies.findIndex(s=>!/^\d+$/.test(s));
    const name=bodies[first]||'';
    const match=/^(?:chapter\s+(\d+)|第([零〇一二三四五六七八九十百\d]+)章)$/iu.exec(name);
    if(match){
      if(groups.some(g=>g.name===name))return [];
      groups.push({name,pages:[],start:p.pageNumber,overview:/^(introduction|绪论|引言)$/iu.test(bodies[first+1]||'')});
    }
    if(!groups.length)return [];
    groups.at(-1).pages.push(p);
    groups.at(-1).end=p.pageNumber;
  }
  return groups.length>1?groups:[];
}
const summary=g=>({name:g.name,start:g.start,end:g.end,overview:g.overview});
function combined(units,chapters){
  if(units.length===1)return units[0];
  const all=units.map(r=>r.coverage),records=new Map(),accepted=new Map();
  const coverage={chapters,textPages:0,totalPages:0,unreadPages:[],visualReview:false,
    checks:[],mentorStances:all[0].mentorStances,decisions:[],scopeEdits:[],incompleteRequests:0,
    vision:{model:all[0].vision?.model,pages:[],plots:[],distributions:[],links:[],warnings:[]}};
  const writing=all.map(c=>c.writingReview).filter(Boolean);
  for(const [i,unit] of units.entries()){
    const c=unit.coverage;
    const ids=new Map([...unit.records.keys()].map((id,j)=>[id,j+records.size]));
    const remap=(v,key)=>{if(Number.isInteger(v[key])&&ids.has(v[key]))v[key]=ids.get(v[key])};
    for(const [id,row] of unit.records){
      row.id=ids.get(id);row.chapter=chapters[i].name;
      remap(row,'targetId');records.set(row.id,row);
    }
    for(const [id,hit] of unit.accepted)accepted.set(ids.get(id),hit);
    coverage.textPages+=c.textPages;
    coverage.totalPages+=c.totalPages;
    coverage.incompleteRequests+=c.incompleteRequests||0;
    coverage.visualReview||=c.visualReview;
    if(c.scienceWarning)coverage.scienceWarning=c.scienceWarning;
    for(const key of ['unreadPages','checks','scopeEdits'])coverage[key].push(...(c[key]||[]));
    for(const key of ['plots','pages','links','distributions','warnings']){
      for(const v of c.vision?.[key]||[]){
        if(v&&typeof v==='object')remap(v,'decisionId');
        coverage.vision[key].push(v);
      }
    }
    for(const v of c.writingReview?.decisions||[])remap(v,'decisionId');
    // Keep chapter-local checks auditable, including the original ID space.
    chapters[i].recordIds=Object.fromEntries(ids);
    chapters[i].audit=Object.fromEntries(Object.entries(c).filter(([key])=>!['vision','decisions','checks','writingReview'].includes(key)));
  }
  if(writing.length)coverage.writingReview={status:writing.every(a=>a.status==='complete')?'complete':'partial',
    stages:writing.flatMap(a=>a.stages||[]),decisions:writing.flatMap(a=>a.decisions||[]),
    separated:writing.every(a=>a.separated),writingGuard:writing.every(a=>a.writingGuard),
    chapterAudits:all.map(c=>c.writingReview)};
  return {coverage,accepted,records};
}
async function reviewDocument({pages,cards,callLlm,layout,stances,getImage,reviewUnit}){
  const enabled=callLlm?.purposeReview!==false;
  const dual=enabled&&callLlm?.model&&callLlm.peerModel&&callLlm.model!==callLlm.peerModel;
  const groups=enabled?chapterGroups(pages):[];
  const parts=groups.length?groups:[{pages}];
  const chapters=groups.map(summary);
  const manuscript=textMap(pages);
  const blocks=new Map(pages.flatMap(p=>p.textBlocks.map((block,i)=>['p'+p.pageNumber+'#'+i,{page:p.pageNumber,block}])));
  // Each model receives only the current unit's manuscript during local
  // review. Page IDs remain global, including images, crops and citations.
  let regions;
  const review=async g=>{
    if(!groups.length)return reviewUnit(pages,cards,callLlm,layout,stances,getImage);
    const inside=n=>n>=g.start&&n<=g.end;
    const local={chapter:summary(g)};
    if(layout.pageText)local.pageText=Object.fromEntries(Object.entries(layout.pageText).filter(([n])=>inside(+n)));
    const images=getImage?(n)=>{if(!inside(n))throw Error('Outside chapter');return getImage(n)}:undefined;
    if(images&&getImage.regions)images.regions=async()=>(await(regions??=getImage.regions())).filter(r=>inside(r.page));
    return reviewUnit(g.pages,cards,callLlm,local,stances,images);
  };
  const inquiry=dual&&layout.pageText;
  // Separate from scientific discovery. Only the last evidence pass can see later sections.
  const draft=require('./draft_argument');
  const opening=draft.begin(callLlm,manuscript,pages);
  const safeguard=inquiry&&callLlm.revisionValue!==false;
  const discovery=safeguard?require('./science_recovery').begin(callLlm,manuscript,chapters):null;
  const research=inquiry?parts.filter(g=>!g.overview&&g.pages.every(p=>p.textBlocks.some(b=>b.text?.trim())))
    .flatMap(g=>['mechanism','alternative'].map(role=>discover({callLlm,manuscript:textMap(g.pages),role,
      chapters:groups.length?[summary(g)]:undefined}))):[];
  const structural=inquiry&&groups.length?discover({callLlm,manuscript,role:'structure',chapters}):null;
  const visuals=inquiry&&getImage?reviewFigures({pages,manuscript,callLlm,getImage})
    .catch(()=>({audit:{status:'failed'},candidates:[]})):null;
  // Bound simultaneous long chapter pipelines independently of page count.
  const units=[];
  for(let i=0;i<parts.length;i+=3)units.push(...await Promise.all(parts.slice(i,i+3).map(review)));
  const {coverage,records,accepted}=combined(units,chapters);
  if(inquiry){
    const audit=coverage.inquiry={sources:[],decisions:[]};
    const checks=await Promise.all(research),structure=await structural,figures=await visuals;
    const proposals=checks.flatMap(o=>o.candidates);
    const other=[...structure?.candidates||[],...figures?.candidates||[]];
    audit.sources=checks.map(o=>o.audit);
    if(structure)audit.sources.push(structure.audit);
    if(figures)coverage.figureReview=figures.audit;
    const existing=[...accepted.values()];
    const [science,composition,overview]=await Promise.all([
      verify({callLlm,peer:true,manuscript,candidates:proposals,existing}),
      verify({callLlm,peer:false,manuscript,candidates:other,existing,stage:'composition-verify'}),
      checkOverview({callLlm,manuscript,accepted,records,chapters})
    ]);
    audit.overview=overview;
    for(const [candidates,decisions] of [[proposals,science],[other,composition]]){
      attach({candidates,decisions,blocks,accepted,records});
      audit.decisions.push(...decisions);
    }
    audit.status=audit.sources.some(o=>o.status!=='complete')||audit.decisions.some(o=>o.status==='unverified')||
      overview.some(o=>o.status==='unverified')?'partial':'complete';
  }
  coverage.decisions=[...records.values()];
  const hits=[...accepted.values()];
  if(enabled)reviewPurposes({hits,coverage,manuscript,accepted});
  const missing=coverage.decisions.filter(r=>r.status==='unverified').map(r=>r.id);
  if(missing.length||coverage.unverifiedCandidates)coverage.unverifiedCandidates=missing;
  if(inquiry)await require('./inquiry_recheck').recheckDocument({pages,callLlm,manuscript,hits,coverage,getImage});
  if(safeguard){
    const ctx={pages,callLlm,manuscript,hits,coverage,getImage};
    await require('./science_recovery').recover(ctx,discovery,blocks);
    await require('./revision_value').assessEdits(ctx);
  }
  // Science recovery and value judgments must never see proposed structural edits.
  await draft.finish(opening,{callLlm,coverage,hits,blocks});
  return {hits,coverage};
}
module.exports={reviewDocument,chapterGroups};
