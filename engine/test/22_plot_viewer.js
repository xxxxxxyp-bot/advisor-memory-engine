'use strict';
const assert=require('node:assert/strict');
const viewer=import('../../viewer/pdf-review.js');

function render(fn,...args){
  const old=global.document;
  global.document={createElement:tag=>({
    tag,children:[],append(...nodes){this.children.push(...nodes);},setAttribute(k,v){this[k]=v;}
  })};
  try{return fn(...args);}
  finally{if(old===undefined)delete global.document;else global.document=old;}
}
const flatten=node=>[node,...node.children.flatMap(flatten)];
const content=node=>flatten(node).map(n=>n.textContent).join(' ');

function plot(){
  const series=[{color:'blue',shape:'circle',points:[[1,0],[10,3],[100,4]]}];
  const reading={model:'primary',xScale:'log',yScale:'linear',axesVerified:true,
    printedRmse:3.5,printedMax:6,summaryVerified:true,markerCount:3,markerMax:4,separationVerified:true,
    reading:'Three marks only.',series};
  return {label:'Fig. 3(a)',page:5,clip:[60,160,540,400],width:2400,height:1200,dual:true,decisionId:0,
    geometry:{ticks:{x:[{label:'10^0'},{label:'10^1'},{label:'10^2'}]},series},
    calibration:{x:{scale:'log'},y:{scale:'linear'},curves:series,
      aligned:[{text:'Table A',observed:[3,4]}],
      summary:{rmse:2.88675,max:4,at:100,unit:'°',count:3,printedRmse:3.5,printedMax:6,separated:true,tolerance:.052}},
    reads:[reading,{...reading,model:'peer',reading:'<b>Check tick labels</b>',axesVerified:false,separationVerified:false}],
    detail:'DO NOT RENDER RAW [[1,0]]'};
}

describe('Plot and peer audit viewer',()=>{
  it('separates vector measurements, disagreement between complete crop readings and the final decision',async()=>{
    const {visualPanel,visualReviewSummary}=await viewer;
    const p=plot(),coverage={vision:{plots:[p]},decisions:[{id:0,status:'unverified'}]};
    const before=structuredClone(coverage);
    const visits=[];
    const tree=render(visualPanel,{reviewCoverage:coverage},(...args)=>visits.push(args));
    const nodes=flatten(tree),text=content(tree);
    assert.match(visualReviewSummary(coverage),/1 calibrated · 1 read by both models/);
    for(const term of ['Both models read','Measured from PDF vectors','10^2','X · log','Y · linear',
      'RMSE','Max |error|','2.88675°','3.5°','6°','Check maximum','subset or aggregates','(100, 4)',
      'Table match by value set','Table A','Primary reading','Peer reading','Axis scales and ticks · mismatch',
      'Marker count and direction of gap · mismatch','Printed statistics · match','Full review — unverified'])
      assert.ok(text.includes(term),term);
    assert.ok(nodes.some(n=>n.textContent==='<b>Check tick labels</b>'));
    assert.doesNotMatch(text,/DO NOT RENDER|\[object Object\]|undefined/);
    const link=nodes.find(n=>n.tag==='button');
    assert.equal(link['aria-label'],'View Fig. 3(a) on PDF page 5');
    link.onclick();
    assert.deepEqual(visits,[[5,p.clip]]);
    assert.deepEqual(coverage,before);
  });

  it('attaches a matched distribution to the target crop only and keeps the sample caveat out of annotation text',async()=>{
    const {visualPanel}=await viewer;
    const target=plot(),source={...target,label:'Fig. 2'},otherPage={...target,page:6};
    const link={page:target.page,sourceLabel:source.label,targetLabel:target.label,unit:'mm',
      series:[{color:'blue',count:8,points:[[1,25],[2,50],[3,100]]}]};
    const reviewCoverage={vision:{plots:[source,target,otherPage],distributions:[link]}};
    const audits=flatten(render(visualPanel,{reviewCoverage})).filter(n=>n.className==='plot-audit');
    for(const i of [0,2])assert.doesNotMatch(content(audits[i]),/Threshold check/);
    const text=content(audits[1]);
    for(const term of ['Fig. 2 → Fig. 3(a)','8 source markers','3 plotted matches','≤ 2 mm → 50%',
      'Agreement of visible points does not establish'])assert.ok(text.includes(term),term);
    const note={text:'Check this claim.',visualEvidence:[{page:5,label:target.label,detail:'Marked plot.'}]};
    assert.doesNotMatch(content(render(visualPanel,note)),/Threshold check/);
    assert.equal(note.text,'Check this claim.');
  });

  it('maps the PDF clip to the sheet independent of raster resolution and skips malformed regions',async()=>{
    const {plotBox}=await viewer;
    const page={width:600,height:800};
    assert.deepEqual(plotBox(plot().clip,page),{x:.1,y:.2,w:.8,h:.3});
    for(const invalid of [undefined,[],[0,0,1000,2],[1,0,1,2],[1,1,2,0],[0,NaN,4,3]])
      assert.equal(plotBox(invalid,page),undefined);
  });

  it('labels uncalibrated vectors and distinguishes missing, failed and repeated model reads',async()=>{
    const {visualPanel,visualReviewSummary}=await viewer;
    for(const [peer,expected] of [[undefined,'No reading recorded'],[{model:'alternate',error:'timeout'},'Failed · timeout'],
      [{model:'primary',reading:'Second attempt'},'Second attempt']]){
      const p=plot();
      delete p.calibration;
      p.reads=[{model:'primary',reading:'One visible line'},peer].filter(Boolean);
      const reviewCoverage={vision:{plots:[p]}};
      assert.match(visualReviewSummary(reviewCoverage),/0 calibrated · 0 read by both models/);
      const text=content(render(visualPanel,{reviewCoverage}));
      for(const term of ['Paired reading incomplete','PDF page points','Axis scales and ticks · not checked',expected])assert.ok(text.includes(term));
      assert.doesNotMatch(text,/Both models read|Check maximum/);
    }
  });

  it('shows the restoration history and distinguishes verified dismissal, merge and outstanding requests',async()=>{
    const {peerPanel}=await viewer;
    const peerReview={model:'peer',verified:true,status:'missing',ref:'p5#1',answer:'The value is not given.',quote:'All samples.'};
    const proof={ref:'p4#2',request:'Define the denominator.',previousStatus:'drop',previousReason:'No trigger.',
      quote:'Relative error.',reason:'Definition missing.'};
    const decisions=[
      {id:0,pendingRestore:true,status:'keep',peerReview,restoreEvidence:proof},
      {id:1,pendingRestore:true,status:'drop',issue:'Units?',peerReview:{...peerReview,status:'answered',answer:'Units in table.'}},
      {id:2,pendingRestore:true,status:'unverified',issue:'State the settings.'},
      {id:3,pendingRestore:true,status:'merge',issue:'Same question.',peerReview},
      {id:4,status:'keep',issue:'Unrelated comment.'}
    ];
    const links=[];
    const tree=render(peerPanel,{decisions,peerReview:{model:'peer',requests:[0,1,2,3],verified:[0,1,3]}},
      (_,refs)=>links.push(refs));
    assert.deepEqual(links[0],['p4#2','p5#1']);
    const text=content(tree);
    for(const term of ['1 restored','1 pending','3/4 verified','Restored for review','Define the denominator.',
      'No trigger.','Relative error.','Definition missing.','The value is not given.','Dismissed','Units in table.',
      'Restoration pending','No independent answer','Merged with another finding'])assert.ok(text.includes(term),term);
    assert.doesNotMatch(text,/Unrelated comment|undefined/);
  });

  it('keeps failed or unavailable peer verification visible without fabricating a second opinion',async()=>{
    const {peerPanel}=await viewer;
    assert.equal(peerPanel({decisions:[]}),null);
    const decisions=[{id:0,pendingRestore:true,status:'unverified',issue:'Sampling rule?'}];
    for(const peerReview of [undefined,{requests:[0],verified:[],error:'Peer unavailable'}]){
      const text=content(render(peerPanel,{decisions,peerReview}));
      assert.match(text,/0 restored/);
      assert.match(text,/Restoration pending/);
      assert.match(text,/No independent answer/);
      if(peerReview)assert.match(text,/Failed.*Peer unavailable/);
    }
  });
});
