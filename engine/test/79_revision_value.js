'use strict';
const assert=require('node:assert/strict');
const {requirement,assessEdits,visualVerdict,answerProof}=require('../src/revision_value');
const {begin,recover}=require('../src/science_recovery');
const manuscript={'p1#0':'We estimate state and command motion.','p2#0':'State is estimated using pressure.',
  'p3#0':'Commands are computed from feedback.','p3#1':'Each trial uses the measured feedback pressure.'};
const source={page:1,refs:['p1#0','p2#0'],anchor:'p1#0',category:'science',comment:'Report the pressure calibration precision.'};
const figure={...source,category:'visual',purpose:'figure-layout',comment:'Move the inset to another plot.'};
const critical={...source,comment:'Correct the threshold in Table 4 to 2 N.'};
const proof={id:0,status:'necessary',kind:'quantity',page:2,observed:'The curves share a mark',misreading:'The two curves use the same units',benefit:'Distinguish two measurement scales.'};
const images=async page=>({page,mimeType:'image/png',data:'private-image'});
const judge=async(hits,callLlm,getImage=images)=>{
  const coverage={};await assessEdits({hits,callLlm,coverage,manuscript,getImage});
  return coverage.revisionValue;
};
describe('Edition 14 修改收益与科学问题复核',()=>{
  it('区分解释标准、实际改值、图表重排和实证来源',()=>{
    assert.equal(requirement(source),'protected');
    assert.equal(requirement(critical),'source');
    assert.equal(requirement(figure),'optional');
    assert.equal(requirement({...figure,comment:'Separate the benchmark against prior work.'}),'image');
    assert.equal(requirement({...figure,purpose:'figure-duplication',comment:'Remove the panel entirely.'}),'provenance');
    assert.equal(requirement({...figure,visualConflict:true}),'protected');
  });
  it('必须是同一对象、有效图页和具体误读，有修改收益才保留图表重排',async()=>{
    const hits=[{...figure}];
    const audit=await judge(hits,async req=>{
      assert.equal(req.stage,'revision-image');assert.equal(req.peer,true);
      assert.deepEqual(req.images.map(x=>x.page),[1,2]);return JSON.stringify(proof);
    });
    assert.equal(audit.held,0);assert.equal(hits.length,1);
    for(const v of [{page:4},{id:1},{benefit:''},{kind:'presentation'},{misreading:'None'}])
      assert.equal(visualVerdict(JSON.stringify({...proof,...v}),0,[1,2]),undefined);
    assert.equal(visualVerdict(JSON.stringify([proof,proof]),0,[1,2]),undefined);
  });
  it('可选重排与已证伪的直接改值单列备查，保留完整原建议和核查依据',async()=>{
    const hits=[figure,critical].map(a=>({...a}));
    const audit=await judge(hits,async req=>{
      const {id}=JSON.parse(req.prompt.split('\n').at(-1));
      return JSON.stringify({...proof,id,status:id?'contradicted':'optional'});
    });
    assert.equal(hits.length,0);assert.equal(audit.held,2);
    assert.equal(audit.decisions[1].comment,critical.comment);
    assert.equal(audit.decisions[0].proof.observed,proof.observed);
    assert.ok(!JSON.stringify(audit).includes('private-image'));
  });
  it('图像与模型异常不消灭有争议、核心、首读或独立科学问题',async()=>{
    const hits=[{...source},{...figure,comment:'Check the units.'},{...figure,visualConflict:true},
      {...source,discoveryTrack:'independent'},{...source,severity:'MUST_BLOCK'},{...source,writingRuleId:'W05'},critical];
    const result=await judge(hits,async()=>{throw Error('offline')},async()=>({page:0}));
    assert.equal(result.status,'partial');assert.equal(hits.length,6);
    assert.equal(result.decisions[6].basis,'unverified');
  });
  it('回答必须能在本条引用中逐字定位，重复或杜撰回复不能消除科学问题',async()=>{
    const item={...source,refs:['p3#1'],comment:'Specify whether measured feedback pressure was used.'};
    const row={id:0,status:'answered',benefit:'The methods identify the signal.',ref:'p3#1',quote:manuscript['p3#1']};
    assert.equal(answerProof(item,row,manuscript),true);
    for(const r of [{quote:'invented answer'},{ref:'p2#0'},{status:'uncertain'},{quote:'uses'}])
      assert.equal(answerProof(item,{...row,...r},manuscript),false);
    const hits=[item];
    await judge(hits,async()=>JSON.stringify([row,row]));assert.equal(hits.length,1);
    const audit=await judge(hits,async()=>JSON.stringify([row]));
    assert.equal(hits.length,0);assert.equal(audit.decisions[0].quote,row.quote);
  });
  it('独立通道先盲读，引用两端后再由另一模型核验。伪造端点、缺乏替代项或重复要求均不追加',async()=>{
    const q={kind:'interface',anchor:'p1#0',refs:['p2#0','p3#0'],issue:'Unclear interface',
      action:'Does the state inform motion or are the two operations separate?',impact:'Explain the signal path.'};
    const hits=[{...source}],coverage={decisions:[]},calls=[];
    const paper={'p1#0':'Introduction','p2#0':manuscript['p2#0'],'p3#0':manuscript['p3#0'],'p4#0':'Methods','p4#1':'BLINDED'};
    const callLlm=async({prompt,stage,peer})=>{
      calls.push(stage);
      if(stage==='science-recovery'){
        assert.ok(peer&&prompt.includes(source.comment));
        return JSON.stringify([{id:0,status:'keep',refs:['p2#0'],reason:'Question remains open.'}]);
      }
      assert.ok(!peer&&!prompt.includes(source.comment));
      if(stage==='independent-reader')assert.ok(!prompt.includes('BLINDED'));
      return JSON.stringify(stage==='independent-reader'?[q,{...q,action:'Use feedback.'},{...q,refs:['p6#0']}]:[]);
    };
    const blocks=new Map(Object.entries(paper).map(([k,text])=>[k,{page:1,block:{text}}]));
    await recover({callLlm,manuscript:paper,hits,coverage},begin(callLlm,paper,[]),blocks);
    assert.equal(hits.length,2);assert.equal(hits[1].category,'writing');
    assert.equal(coverage.discoveryReview.sources[1].invalid,2);
    assert.deepEqual(calls,['independent-causal','independent-reader','science-recovery']);
    await recover({callLlm,manuscript:paper,hits,coverage},begin(callLlm,paper,[]),blocks);
    assert.equal(hits.length,2);
  });
});

describe('Edition 14 前置概念与跨章证据',()=>{
  it('跨章倒置要求早期使用、同章后置定义、另一章的对照三处位置，关闭写作时不读取开篇',async()=>{
    const source={'p1#0':'First design','p4#0':'A second design','p6#0':'Calibration'};
    const chapters=[{start:1,end:3},{start:4,end:6}];
    const c={anchor:'p4#0',issue:'Early use',action:'Preview calibration here.',impact:'Interpret the example.'};
    const ask=async({stage,prompt})=>{
      if(stage==='independent-contracts'){
        assert.notEqual(prompt.includes('First design'),prompt.includes('A second design'));
      }
      return JSON.stringify(stage==='independent-sequence'?[
        {...c,refs:['p1#0']},{...c,refs:['p6#0']},{...c,refs:['p1#0','p6#0']}]:[]);
    };
    const result=(await begin(ask,source,chapters)).filter(r=>r.audit.role==='sequence');
    assert.equal(result.length,2);
    assert.equal(result[0].work.length,0);
    assert.equal(result[1].audit.invalid,2);
    assert.equal(result[1].work.length,1);
    assert.equal(result[1].work[0].purpose,'structure');
    ask.writingReview=false;
    const science=await begin(ask,source,chapters);
    assert.deepEqual(science.map(r=>r.audit.role),['causal','contracts','contracts']);
  });
  it('独立发现的数值替换仍要查看原图，判据补查不直接赋予改值权限',async()=>{
    const hits=[{...critical,discoveryTrack:'independent'}];
    const result=await judge(hits,async()=>JSON.stringify({...proof,status:'contradicted'}));
    assert.equal(result.held,1);assert.equal(hits.length,0);
  });
});

describe('Edition 14 分图论证复核',()=>{
  it('将保留理由和每组证据传给原图复核，字段不全时保留可见警告',async()=>{
    const {recheckFigures}=require('../src/figure_recheck');
    const observations=Object.entries(manuscript).map(([anchor,quote])=>({anchor,quote,label:'Plot',page:Number(anchor[1])}));
    const roles=[
      {grouping:['pipeline'],check:{separate:'two steps',keep:'same process'}},
      {grouping:[{claim:'response',evidence:'accelerometer'}],check:'same population'},
      {grouping:[{claim:'no evidence'}],check:'unbound'},
      {grouping:[{panel:'A',claim:'rate'}],check:{separate_reason:'time',keep_reason:'same unit'}}
    ].map((r,i)=>({...r,anchor:observations[i].anchor}));
    const prompts=[];
    const callLlm=async({stage,prompt,images})=>{
      if(stage==='figure-role-audit')return JSON.stringify(roles);
      prompts.push(prompt);
      return JSON.stringify(observations.filter(o=>o.page===images[0].page).map(({anchor})=>
        ({anchor,purpose:'figure-layout',status:'pass',evidence:'separate legends'})));
    };
    const {audit,candidates}=await recheckFigures({callLlm,manuscript,pages:[1,2,3].map(pageNumber=>({pageNumber})),
      coverage:{figureReview:{observations}},getImage:async page=>({page})});
    assert.deepEqual(candidates,[]);
    assert.deepEqual(audit.warnings,['Missing role audit for p3#0.']);
    assert.equal(audit.observations.length,4);
    assert.ok(prompts.some(p=>p.includes('Keep: same process')));
    assert.ok(prompts.some(p=>p.includes('accelerometer — response')));
    assert.ok(prompts.every(p=>!p.includes('no evidence')));
  });
});
