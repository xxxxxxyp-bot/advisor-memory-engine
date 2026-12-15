'use strict';
// Preserve disagreements separately from supported findings. In particular,
// a source describing two components is not evidence of a data flow.
function mentorDisputes({coverage,hits,manuscript,pages}){
  const blocks=new Map(pages.flatMap(p=>p.textBlocks.map((block,i)=>['p'+p.pageNumber+'#'+i,{page:p.pageNumber,block}])));
  const known=new Set(hits.map(h=>h.comment));
  const disputes=[];
  function add({anchor,quote,refs,comment,rationale,peerWarning,reviewTrack='disputed',...extra}){
    if(!Array.isArray(refs)||known.has(comment)||![comment,rationale,peerWarning,quote].every(s=>typeof s==='string'&&s.trim())||
       !blocks.has(anchor)||!manuscript[anchor]?.includes(quote)||!refs.includes(anchor)||
       refs.some(k=>typeof k!=='string'||!blocks.has(k)||!Object.hasOwn(manuscript,k)))return;
    known.add(comment);
    hits.push({...blocks.get(anchor),anchor,quote,comment,rationale,refs:[...new Set(refs)],...extra,
      reviewTrack,severity:'TIER2_RADAR',peerWarning:(reviewTrack==='unverified'?
        'Incomplete supporting citations. Verify both roles before deciding. ':
        'Reviewer disagreement. Check the opening and the later evidence before deciding. ')+peerWarning});
    disputes.push({anchor,reviewTrack,purpose:extra.purpose,comment});
  }
  for(const d of coverage.writingReview?.interfaceCheck?.decisions||[]){
    if(!d.proposed||!['skip','unverified'].includes(d.status)||!d.reason)continue;
    const r=d.proposed;
    if(!Array.isArray(r.peerRefs))continue;
    add({anchor:d.anchor,quote:r.quote,refs:[d.anchor,r.fromRef,r.toRef,...r.peerRefs],
      reviewTrack:d.status==='skip'?'disputed':'unverified',
      purpose:'interface',category:'writing',writingRuleId:r.ruleId,comment:r.question,rationale:r.impact,peerWarning:d.reason});
  }
  for(const d of coverage.decisions||[]){
    if(d.status!=='unverified'||d.purpose!=='structure'||!d.provisional)continue;
    add({anchor:d.anchor,quote:d.provisional.quote,refs:d.refs,purpose:d.purpose,category:'organization',
      comment:d.provisional.action,rationale:d.provisional.impact,peerWarning:d.reason});
  }
  coverage.disputes=disputes;
}
module.exports={mentorDisputes};
