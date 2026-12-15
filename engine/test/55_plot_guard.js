'use strict';
const assert=require('node:assert/strict');
const {calibrate}=require('../src/plot_review');
const {guardPlots}=require('../src/plot_guard');

const ticks=values=>values.map(value=>({position:value,value}));
const reads=()=>['primary','peer'].map(model=>({model,axesVerified:true,summaryVerified:true,separationVerified:true}));
const caption='Fig. 7. Measured deflections.',label='RMSE 2 mm; max. error 7 mm';
function scatter(status){
  const graph={page:1,label:'Fig. 7',caption,decisionId:4,dual:true,reads:reads(),labels:['Error (mm)',label],
    geometry:{source:'vector',ticks:{x:ticks([0,2,4]),y:ticks([-2,0,2])},
      series:[{points:[[1,1],[2,-1],[3,2]],shape:'circle',color:'blue'}]}};
  graph.calibration=calibrate(graph);
  const peerReview={model:'peer',status:'answered',verified:true,request:'Clarify whether the markers in Fig. 7 represent an aggregate or subset used for RMSE.'};
  const decision={id:4,status:'drop',reason:'The numbers are given.',source:'visual',issue:'Population unknown.',
    anchor:'p1#0',refs:['p1#0','p1#1'],peerReview};
  const calls=[];
  const callLlm=Object.assign(async arg=>{
    calls.push(arg);
    return JSON.stringify({captionRef:'p1#0',summaryRef:'p1#1',reason:'Examined the source.',status});
  },{model:'primary',peerModel:'peer'});
  return {hits:[],manuscript:{'p1#0':caption,'p1#1':label,'p2#0':'End of appendix.'},calls,callLlm,
    coverage:{decisions:[decision],vision:{plots:[graph]}},pages:[{pageNumber:1,textBlocks:[{text:caption},{text:label}]}]};
}
const line=(points)=>({color:'blue',shape:'circle',points});
function thresholds(){
  const source={page:2,label:'Fig. 2',caption:'Distribution of displacement across 4 trials per device',
    labels:['Displacement (mm)'],geometry:{source:'vector',ticks:{x:[],y:ticks([0,5,10])},series:[line([[1,1],[2,3],[3,5],[4,8]])]}};
  const plot={page:2,label:'Fig. 8',caption:'Displacement tolerance versus success',dual:true,reads:reads(),
    labels:['Tolerance (mm)','Qualification (%)'],geometry:{source:'vector',ticks:{x:ticks([0,5,10]),y:ticks([0,50,100])},
      series:[line([[0,0],[2,25],[4,50],[10,100]])]},
    tableRows:[{unit:'mm',x:2,values:[25]},{unit:'mm',x:4,values:[50]}]};
  plot.calibration=calibrate(plot);
  const d={id:2,anchor:'p2#0',refs:['p2#0'],status:'keep',reason:'Fig. 8 shows reversed threshold rows with 50% at 2 mm.'};
  const hit={anchor:'p2#0',refs:['p2#0'],comment:'Correct the reversal of the 2 mm and 4 mm threshold rows.'};
  return {coverage:{vision:{plots:[source,plot]},decisions:[d]},hits:[hit]};
}

describe('Calibrated plot checks across review modules',()=>{
  it('reopens only a corroborated question about population and retains the earlier author answer',async()=>{
    const s=scatter('unreported');
    await guardPlots(s);await guardPlots(s);
    assert.equal(s.calls.length,1);
    assert.equal(s.calls[0].peer,true);
    assert.equal(s.calls[0].stage,'plot-proof');
    assert.ok(s.calls[0].prompt.includes('End of appendix.'));
    assert.equal(s.hits.length,1);
    assert.equal(s.hits[0].quote,caption);
    assert.equal(s.hits[0].comment,s.coverage.decisions[0].peerReview.request);
    assert.equal(s.coverage.decisions[0].peerReview.status,'answered');
    assert.equal(s.coverage.decisions[0].status,'keep');
    assert.equal(s.coverage.decisions[0].plotGuard.previousReason,'The numbers are given.');
  });
  it('protects missing, invalid, uncertain and conflicting evidence',async()=>{
    for(const patch of [s=>s.coverage.unreadPages=[3],s=>s.coverage.vision.plots[0].reads[1].axesVerified=false,
      s=>s.coverage.vision.plots[0].calibration.summary.count++,s=>s.manuscript['p1#0']='Changed caption.',
      s=>s.coverage.decisions[0].peerReview.verified=false,s=>s.callLlm.peerModel='primary']){
      const s=scatter('unreported');patch(s);
      await guardPlots(s);assert.equal(s.calls.length,0);assert.equal(s.hits.length,0);
    }
    for(const status of ['explained','uncertain','unknown']){
      const s=scatter(status);await guardPlots(s);
      assert.equal(s.hits.length,0);assert.equal(s.coverage.decisions[0].status,'drop');
    }
  });
  it('drops an impossible row reversal only after rechecking all three measurements',async()=>{
    const s=thresholds();await guardPlots(s);
    assert.equal(s.hits.length,0);
    assert.equal(s.coverage.decisions[0].status,'drop');
    assert.equal(s.coverage.decisions[0].plotGuard.rows.length,2);
    assert.equal(s.coverage.scopeEdits.length,1);
  });
  it('keeps ambiguous mappings and independent requests',async()=>{
    for(const patch of [s=>s.coverage.vision.plots.shift(),s=>s.coverage.vision.plots[1].reads[0].axesVerified=false,
      s=>s.coverage.vision.plots[1].calibration.aligned[0].values=[99],
      s=>s.hits[0].comment+=' Explain the denominator.',
      s=>s.coverage.decisions[0].reason='Fig. 8 reverses the 25% at 2 mm figure.']){
      const s=thresholds();patch(s);await guardPlots(s);assert.equal(s.hits.length,1);
    }
  });
});
