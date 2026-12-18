'use strict';
const assert=require('node:assert/strict');
const {reviewWithMemory}=require('../src/mentor_review');
const {obligations}=require('../src/mentor_proof');
const {sourceHash,indexFacts,locateEvidence}=require('../src/mentor_index');
const {textMap}=require('../src/review_inquiry');
const pages=[['Introduction','The marker is measured.','Methods','Sensors were calibrated.'],
  ['The training set contains eight','animals.','The validation unit was a patient.','Subjects were held out by patient.','The validation unit was a patient.']]
  .map((texts,i)=>({pageNumber:i+1,textBlocks:texts.map(text=>({text}))}));
const hit={anchor:'p2#0',page:2,quote:'The training set contains eight',comment:'Specify the sample count. Report the split unit.',category:'science'};
const items=[{id:'memory',kind:'preference',task:'science',attention:'Data isolation',trigger:'Validation',pass:'Count and unit given',exception:'No empirical study'}];
const answer=(part,...refs)=>({part,refs,scope:'same',state:'covered'});
const one=answer(0,'p2#0','p2#1'),two=answer(1,'p2#3');
const record=(answers=[one,two])=>({id:'r0',memoryId:'memory',reason:'Both details are explicit.',status:'pass',answers});
async function run({first=record(),next=record(),h=hit,...args}={}){
  const log=[];
  const reply=async req=>{
    log.push(req);
    const row=req.stage==='mentor-proof'?next:first;
    if(row instanceof Error)throw row;
    return JSON.stringify({decisions:[row]});
  };
  const result=await reviewWithMemory({pages,hits:[h],items,callLlm:reply,...args});
  assert.deepEqual(result.hits,[h]);
  return {d:result.decisions[0],log};
}

describe('Edition 14 多处证据核验与论文索引',()=>{
  it('每个修改目的需要独立的覆盖说明，复核只读对应原文',async()=>{
    assert.equal(obligations(hit.comment).length,2);
    const {d,log}=await run();
    assert.equal(d.status,'pass');
    assert.equal(d.sufficiency,'complete');
    assert.equal(d.evidence.length,2);
    assert.deepEqual(log.map(r=>r.stage),['mentor-science','mentor-proof']);
    assert.doesNotMatch(log[1].prompt,/Sensors were calibrated|Both details are explicit/);
    assert.ok(log[1].prompt.includes('The training set contains eight'));
    assert.ok(log[1].prompt.includes('Subjects were held out'));
  });
  it('一项未覆盖、证据超域、重复、缺块、相反证据与无效输出都不能放行',async()=>{
    for(const answers of [[one],[one,one],[one,{...two,scope:'other'}],[one,{...two,state:'partial'}],
      [one,{...two,state:'conflict'}],[one,answer(1,'p1#9')],[one,answer(1,'p2#3','p2#3')]]){
      const {d,log}=await run({first:record(answers)});
      assert.equal(d.status,'unknown');assert.equal(log.length,1);
    }
  });
  it('第二读拒绝引用未提供的段落，失败或与第一读不一致保留原批注',async()=>{
    for(const next of [record([one,answer(1,'p1#3')]),new Error('private'),
      {...record(),status:'support'},record([one,{...two,state:'partial'}]),{...record(),memoryId:'other'}]){
      const {d}=await run({next});
      assert.equal(d.status,'unknown');
      assert.doesNotMatch(JSON.stringify(d),/private/);
    }
  });
  it('同一句拆成三块或异处照抄相同内容均不能证明跨处一致',async()=>{
    const h={...hit,comment:'Check consistency across sections.'};
    for(const refs of [['p2#0','p2#1','p2#2'],['p2#2','p2#4']]){
      const {d}=await run({h,first:record([answer(0,...refs)]),next:record([answer(0,...refs)])});
      assert.equal(d.status,'unknown');
    }
  });
  it('跳过句中间一行，补全后仍是同一句，不构成两处证据',async()=>{
    const pages=[{pageNumber:2,textBlocks:['A single study','uses the same data','for training.'].map(text=>({text}))}];
    const h={...hit,quote:'A single study',comment:'Check consistency across sections.'};
    const response=record([answer(0,'p2#0','p2#2')]);
    const {d}=await run({pages,h,first:response,next:response});
    assert.equal(d.status,'unknown');
  });
  it('正文只见前缀但原批注依赖后文时不发送任何内容',async()=>{
    const h={...hit,anchor:'p1#1',quote:'The marker is measured.',category:'writing',refs:['p1#1','p2#1']};
    const {log}=await run({h,items:[{...items[0],task:'writing'}]});
    assert.equal(log.length,0);
  });
  it('索引受本稿指纹限制，外部摘要、无效引用都不作为证据，离线不请求模型',async()=>{
    const visible=textMap(pages);
    const sourceIndex={hash:sourceHash(visible),facts:[{refs:['p2#1'],fact:'PRIVATE FALSE TEXT'},
      {refs:['p2#1','p100#0'],fact:'INVALID'}]};
    assert.equal(indexFacts(visible,sourceIndex.facts).length,1);
    const {log,d}=await run({sourceIndex,h:{...hit,purpose:'alternative'},items:[{...items[0],attention:'Compare an alternative'}]});
    assert.equal(log.length,0);
    assert.equal(d.status,'reference');
    assert.doesNotMatch(JSON.stringify(d),/PRIVATE FALSE|INVALID/);
    await assert.rejects(run({sourceIndex:{...sourceIndex,hash:'stale'}}),/Mismatched/);
  });
  it('边际分配不能回答联合分配，完整关键词也不会直接放行',()=>{
    const visible={'p1#0':'The denominator includes all 40 trials per group.',
      'p1#1':'Five trials per condition were collected for each group.',
      'p1#2':'The group trials across eight conditions were independent.'};
    const facts=[{refs:Object.keys(visible)}];
    const q={kind:'allocation',anchor:'p1#0',quote:visible['p1#0'],comment:'Report the allocation across conditions.'};
    const rs=locateEvidence({facts,visible,queries:[q,{...q,comment:'Report the joint allocation.'}]});
    assert.deepEqual(rs.map(r=>r.cueCoverage),['complete','partial']);
    assert.ok(rs.every(r=>!r.status));
  });
});
