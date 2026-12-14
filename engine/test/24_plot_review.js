'use strict';
const assert=require('node:assert/strict');
const {calibrate,fitAxis,valueAt,inspectPlots}=require('../src/plot_review');
const {reviewManuscript}=require('../src/global_review');
const {failure}=require('../src/visual_review');

const ticks=arr=>arr.map((value,i)=>({value,position:i*50+12}));
const geometry={
  ticks:{x:ticks([10,20,30]),y:ticks([2,0,-2])},
  series:[{color:'#445566',shape:'circle',points:[[12,52],[62,67],[112,57]]}]
};
const caption='Fig. 33. Independent optical evaluation.';
const statistic='RMSE 0.33°; max. error 1.25°';
const region={page:1,label:'Fig. 33',caption,geometry,labels:['Error (°)',statistic],
  image:()=>({page:1,mimeType:'image/png',data:'secret pixels'})};
const image=async page=>({page,data:'full page'});
image.regions=async()=>[region];
const syntax={xScale:'linear',yScale:'linear',xTicks:[10,20,30],yTicks:[-2,0,2],
  printedRmse:.33,printedMax:1.25,reading:'Visible scatter',
  series:[{points:[[10,.4],[20,-.2],[30,.2]]}]};
function makeModel({mode='missing',second=syntax}={}){
  const calls=[];
  const fn=async({stage,images,peer,prompt})=>{
    if(stage==='plot-read'){
      calls.push({prompt,peer});
      assert.equal(images[0].data,'secret pixels');
      assert(!prompt.includes('0.33'));
      if(peer&&second===null)throw Object.assign(Error('secret'),{code:'PEER_MODEL_UNAVAILABLE'});
      return JSON.stringify(peer?second:syntax);
    }
    if(stage==='peer-manuscript'){
      assert.equal(peer,true);
      assert.ok(prompt.includes('Last page of the appendix'));
      return JSON.stringify([{id:0,status:mode,availability:mode==='missing'?'unknown':'known',
        ref:'p1#0',quote:statistic,answer:'Summary only',impact:'Interpretation.',gap:'Sampling scope',
        residual:'Explain the sample population.'}]);
    }
    return '[]';
  };
  fn.model='first';fn.peerModel='second';fn.calls=calls;return fn;
}
const pages=[{pageNumber:1,textBlocks:[{text:statistic},{text:caption}]},
  {pageNumber:2,textBlocks:[{text:'Last page of the appendix'}]}];
describe('Calibrated chart cross-check',()=>{
  it('derives log and reversed linear axes from physical tick locations rather than clip edges',()=>{
    const axis=fitAxis(ticks([.01,.1,1]));
    assert.equal(axis.scale,'log');
    assert.ok(Math.abs(valueAt(axis,37)-Math.sqrt(.001))<1e-8);
    assert.equal(valueAt(fitAxis(ticks([2,0,-2])),87),-1);
    assert.equal(fitAxis(ticks([1,2])),null);
    assert.equal(fitAxis(ticks([1,3,2])),null);
    assert.equal(fitAxis(ticks([0,1,4])),null);
    assert.equal(fitAxis(ticks([10,10,10])),null);
    assert.equal(fitAxis(ticks([1000,1001,1002])),null);
  });
  it('compares vector coordinates with table rows only under matching units and complete values',()=>{
    const axis={x:ticks([.01,.1,1]),y:ticks([100,50,0])};
    const item={...region,labels:['Dose (mg)'],geometry:{ticks:axis,series:[
      {points:[[62,38]]},{points:[[62,104]]}
    ]},tableRows:[{x:.1,unit:'mg',values:[8,74]},{x:.1,unit:'ms',values:[8,74]},{x:.1,unit:'mg',values:[8,70]}]};
    const result=calibrate(item);
    assert.equal(result.aligned.length,1);
    assert.deepEqual(result.aligned[0].observed,[74,8]);
    assert.ok(!result.summary);
    assert.equal(calibrate({...item,geometry:{...item.geometry,ticks:{...axis,x:[]}}}),undefined);
  });
  it('requires an independent reading and whole-text author check for an unprompted population question',async()=>{
    const model=makeModel();
    const {hits,coverage}=await reviewManuscript(pages,[],model,{},[],image);
    assert.equal(hits.length,1);
    assert.equal(hits[0].quote,caption);
    assert.match(hits[0].comment,/subset/);
    assert.match(hits[0].rationale,/visible markers/);
    assert.deepEqual(model.calls.map(x=>x.peer),[false,true]);
    assert.equal(model.calls[0].prompt,model.calls[1].prompt);
    assert.equal(coverage.vision.plots[0].dual,true);
    assert.deepEqual(coverage.peerReview.verified,[0]);
    assert(!JSON.stringify(coverage).includes('secret pixels'));
  });
  it('withholds answered, unreadable, conflicting or singly observed cases',async()=>{
    for(const opts of [{mode:'answered'},{second:null},{second:{...syntax,printedMax:.35}},
        {second:{...syntax,xScale:'log'}},{second:{...syntax,series:[{points:[[1,1.24],[2,0],[3,0]]}]}}]){
      const result=await reviewManuscript(pages,[],makeModel(opts),{},[],image);
      assert.equal(result.hits.length,0);
      assert(!JSON.stringify(result.coverage).includes('secret'));
    }
    const unread=await reviewManuscript([...pages,{pageNumber:3,textBlocks:[]}],[],makeModel(),{},[],image);
    assert.equal(unread.hits.length,0);
    const single=makeModel();single.peerModel=single.model;
    assert.equal((await inspectPlots(image,single,failure))[0].dual,false);
  });
  it('allows for the rounding of the printed summary before flagging a difference',()=>{
    const data=calibrate({...region,labels:['Error (°)','RMSE 0.30°; max. error 0.41°']});
    assert.equal(data.summary.separated,false);
    assert.equal(calibrate({...region,labels:['Force (N)',statistic]}).summary,undefined);
  });
  it('holds primary and peer routes fixed during an ongoing review',async()=>{
    const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
    const {resolveConfig}=await import('../../dsh/config.mjs');
    const selection={model:'qwen3.8-flash',provider:'a'};
    const call=makeIngestLlmCaller({get:()=>({currentSelection:()=>selection})},resolveConfig({}),{manuscriptReview:true});
    const current=call.forReview();
    selection.model='other';
    assert.equal(current.model,'qwen3.8-flash');
    assert.equal(current.peerModel,'deepseek-v4.1-flash-1017');
    assert.equal(call.forReview().model,'other');
  });
});

describe('Unresolved cross-batch merges',()=>{
  it('reconsiders self/cyclic merges using the original question IDs instead of aborting or accepting them',async()=>{
    const inputs=[];
    const result=await reviewManuscript([{pageNumber:1,textBlocks:[{text:'An evaluation.'}]}],[],async({prompt})=>{
      const {candidates,retryIds}=JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
      if(!candidates)return JSON.stringify(['Threshold?','Training?','Data?'].map(issue=>({issue,anchor:'p1#0'})));
      if(!retryIds)return JSON.stringify([0,2,1].map((targetId,id)=>({id,status:'merge',reason:'Overlap',targetId})));
      inputs.push(retryIds);
      return JSON.stringify(retryIds.map(id=>({id,status:'drop',reason:'Answered.'})));
    });
    assert.deepEqual(inputs,[[0,1,2]]);
    assert.ok(result.coverage.decisions.every(r=>r.status==='drop' && r.previous.status==='unverified'));
  });
});

describe('Evidence safeguards after independent review',()=>{
  it('can expand ellipses only in order within a single matching source containing the verified sentence',()=>{
    const {expandQuote}=require('../src/review_crosscheck');
    const paper={a:'We used eight sets. More background. Error was 12%.',b:'We used eight sets. More background. Error was 20%.'};
    const exact=(text,quote)=>text.includes(quote)?quote:null;
    for(const [quote,ref,proof,expected] of [
      ['We used eight sets... Error was 12%.','a','Error was 12%.',true],
      ['Error was 12%... We used eight sets','a','Error was 12%.',false],
      ['We used eight sets... Error was 10%.','a','Error was 12%.',false],
      ['We used eight sets... Error was 20%.','b','Error was 12%.',false],
      ['We used eight sets... More background','a','Error was 12%.',false]
    ]){
      const answer={originalRef:ref,quote,verified:false};
      expandQuote(answer,'a',proof,paper,exact);
      assert.equal(answer.verified,expected);
      if(expected)assert.equal(answer.quote,paper.a);
    }
  });
  it('merges the same parameter pair into the local control finding while retaining its source and experiment',()=>{
    const {reconcileFindings}=require('../src/review_editor');
    const records=new Map([[0,{status:'keep',source:'local'}],[1,{status:'keep'}],[2,{status:'keep'}]]);
    const accepted=new Map([[0,{comment:'Specify the gain (Kp) and force (F0).',refs:['a'],anchor:'a',category:'reproducibility'}],
      [1,{comment:'Report Kp and F0 used for the dry tests. State how each was set.',refs:['b','a'],anchor:'b',category:'reproducibility'}],
      [2,{comment:'Report Kp and F0 used for the wet tests.',refs:['c'],anchor:'c',category:'reproducibility'}]]);
    reconcileFindings({records,accepted,manuscript:{a:'Kp and F0.',b:'The dry tests use a new setup.',c:'Additional wet tests.'}});
    assert.equal(accepted.size,2);
    assert.match(accepted.get(0).comment,/dry tests/);
    assert.deepEqual(accepted.get(0).refs,['a','b']);
    assert.equal(records.get(1).targetId,0);
    assert.ok(accepted.has(2));
  });
  it('cannot overwrite local checks or narrow an opinion using unverifiable evidence',async()=>{
    const {challenge}=require('../src/review_challenge');
    for(const ref of ['bad','a']){
      const records=new Map([[0,{source:'local'}],[1,{}]]);
      const accepted=new Map([0,1].map(id=>[id,{comment:'Report variation of the contact force.',refs:['a'],anchor:'a'}]));
      const askPeer=async()=>[0,1].map(id=>({id,type:'narrow',unsafe:'variation',revision:'Report the contact force.',impact:'Necessary.',ref,quote:'Force is measured',reason:'Scope'}));
      await challenge({records,accepted,askPeer,coverage:{},manuscript:{a:'Force is measured'},sourceQuote:(s,q)=>s.includes(q),failure});
      assert.match(accepted.get(0).comment,/variation/);
      assert.equal(accepted.get(1).comment.includes('variation'),ref==='bad');
    }
  });
  it('uses the original request when model-supplied action indices refer to context sentences',async()=>{
    const model=async({prompt})=>{
      if(prompt.startsWith('Read'))return '[{"issue":"Method details","anchor":"p1#0"}]';
      if(prompt.startsWith('Adjudicate'))return JSON.stringify([{id:0,status:'keep',reason:'A gap',anchor:'p1#0',quote:'RMSE',
        refs:['p1#0'],counter:null,gap:'Measurement unclear.',consequence:'No basis.',action:'Explain the sampling pipeline.'}]);
      if(prompt.startsWith('Edit'))return JSON.stringify([{id:0,edits:[{index:0,text:'Invented question.',refs:['p1#0']}]}]);
      if(prompt.startsWith('Answer each')){
        const {requests}=JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
        assert.equal(requests[0].request,'Explain the sampling pipeline.');
        return JSON.stringify([{id:0,status:'answered',availability:'known',ref:'p1#0',quote:'RMSE',answer:'Reported.'}]);
      }
      return '[]';
    };
    const result=await reviewManuscript(pages,[],model);
    assert.equal(result.hits.length,0);
    assert.match(result.coverage.decisions[0].sentenceWarning,/indices/);
  });
});
