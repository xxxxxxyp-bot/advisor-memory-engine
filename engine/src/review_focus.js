'use strict';

// A reading brief belongs to one review, never to the mentor's memory.
function validateFocus(value){
  if(!Number.isInteger(value)||value < -2||value > 2)throw Error('Expected a review focus from -2 to 2');
  return value;
}
function withFocus(caller,focus){
  if(!focus||!caller)return caller;
  const draft=focus<0;
  const emphasis=Math.abs(focus)===2?'Give first priority to':'Pay extra attention to';
  const subject=draft?
    'how the draft builds its argument. Follow the introduction from the problem through prior work, gap and contribution. At the first unsupported transition, identify the inference the reader needs and a minimal bridge. Check whether the proposed method actually follows from the motivation. Avoid cosmetic rewrites.':
    'the scientific case for publication. Trace each central claim to the method, comparison and evidence that could support it. Check alternative explanations, data independence, measurement and limits of generalization. Do not demand experiments without a concrete unresolved threat.';
  const brief=emphasis+' '+subject+' Stay within this task and its visible text. Preserve major scientific objections and the required output schema. Do not invent issues or fill a quota.\n';
  function call(req){
    // Keep truth tests, peer adjudication and pass conditions independent.
    if(/^(discovery|writing-first-read|writing-outline|independent-reader|independent-sequence)$/.test(req.stage))
      return caller({...req,prompt:brief+req.prompt});
    return caller(req);
  }
  call.focused=true;
  call.draftReview=focus===-2;
  return Object.setPrototypeOf(call,caller);
}
function weight(item,note,focus){
  if(!focus||item.must||item.reasons.some(r=>['check-dispute','check-release','mentor-settled'].includes(r)))return;
  if(focus===-2&&note.draftRepeat&&note.category==='writing'){
    item.value=0;
    return;
  }
  if(focus===-2&&note.category==='writing'&&/^draft-(motivation|argument|organization|contributions)$/.test(note.purpose)){
    item.topic=note.purpose;
    item.value=Math.max(item.value,87);
    return;
  }
  const draft=item.lane==='argument'||note.writingRuleId||['writing','organization'].includes(note.category)||
    ['interface','structure','sequence'].includes(note.purpose);
  const science=['method','validity'].includes(item.lane)||['science','quantitative','reproducibility'].includes(note.category)||
    note.purpose==='interface';
  if(focus<0?draft:science)item.value+=Math.abs(focus)*15;
}
module.exports={validateFocus,withFocus,weight};
