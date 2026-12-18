'use strict';
const assert=require('node:assert/strict');
const {pendingHits,reviewWithMemory}=require('../src/mentor_review');
const {fixture}=require('./66_mentor_table');
const pages=[['Introduction','Sensing improves stability.','Related Work','Earlier designs vary.'],
  ['Methods','The units were split','by object before training.']].map((values,i)=>({
  pageNumber:i+1,textBlocks:values.map(text=>({text}))}));
const hit={anchor:'p2#1',page:2,quote:'The units were split',comment:'Specify the split unit.',category:'science'};
const rule={id:'split',kind:'preference',task:'science',trigger:'Evaluation',attention:'Data isolation',
  pass:'The paper specifies held-out units.',exception:'No test data',raw:'HISTORICAL RECORD'};
const row={id:'r0',memoryId:'split',status:'pass',anchor:'p2#1',quote:'The units were split by object before training.',
  reason:'The unit was an object.'};
const reply=(...decisions)=>JSON.stringify({decisions});
const run=(options={})=>reviewWithMemory({pages,hits:[hit],items:[rule],callLlm:async()=>reply(row),...options});

describe('Edition 14 只复核已有批注',()=>{
  it('不提供生成入口，不调用无对象或无权限的模型，不接受写入或删除指令',async()=>{
    let calls=0;
    const callLlm=async()=>{calls++;return reply(row)};
    for(const args of [{items:[]},{hits:[]},{hits:[{...hit,anchor:'p7#2'}]}])
      assert.deepEqual((await run({...args,callLlm})).decisions,[]);
    assert.equal(calls,0);
    for(const data of ['garbage',reply({...row,status:'suggestion'}),reply(row,row),
      reply({...row,comment:'new experiment'}),reply({...row,status:'approve'}),reply({...row,memoryId:'foreign'}),
      reply({...row,quote:'The units were split by scene.'}),reply({...row,anchor:'p2#2',quote:'.'})]){
      const {decisions,hits}=await run({callLlm:async()=>data});
      assert.deepEqual(hits,[hit]);
      assert.equal(decisions[0].status,'unknown');
    }
  });

  it('允许跨相邻文本块作证，只把对应原始批注交给模型，另一条独立问题仍保留',async()=>{
    const other={...hit,comment:'Report the size of this set.'};
    let payload;
    const batch=[{...hit,raw:'PRIVATE NOTE'},other];
    const out=await run({hits:batch,callLlm:async({prompt})=>{
      payload??=JSON.parse(prompt.split('\n').at(-1));
      return reply({...row,answers:[{part:0,state:'covered',scope:'same',refs:['p2#1','p2#2']}]},{...row,id:'outsider'});
    }});
    assert.doesNotMatch(JSON.stringify(payload),/PRIVATE NOTE|HISTORICAL RECORD/);
    assert.deepEqual(payload.comments.map(x=>x.id),['r0','r1']);
    assert.equal(out.hits,batch);
    assert.equal(out.decisions.length,1);
    assert.deepEqual(out.decisions[0].refs,['p2#1','p2#2']);
    assert.equal(out.decisions[0].hitIndex,0);
    assert.equal(out.decisions[0].status,'pass');
  });

  it('禁止将同稿特定纠偏转移到其它批注',async()=>{
    const follow={...rule,kind:'followup'};
    const out=await run({hits:[hit,{...hit,comment:'Other'}],items:[follow,{...rule,id:'different'}],
      local:[{memoryIds:[]},{memoryIds:['split'],correctionIds:['split']}]});
    assert.deepEqual(out.decisions.map(d=>[d.hitIndex,d.status]),[[1,'reference']]);
  });

  it('首读只用该批注所在阶段及之前的原文，写作问题不借用后文放行',async()=>{
    let prompt;
    const out=await run({hits:[{...hit,anchor:'p1#1',quote:'Sensing improves stability.',category:'writing'}],
      items:[{...rule,task:'writing'}],callLlm:async req=>{prompt=req.prompt;return reply(row)}});
    assert.doesNotMatch(prompt,/Earlier designs|before training/);
    assert.equal(out.decisions[0].status,'unknown');
  });

  it('跨块旧批注仅限原始待审内容。已审、人工、被改写及历史个性化正文不外发',async()=>{
    const a={source:'ai',page:2,status:'pending',id:'a',text:hit.comment,originalAiText:hit.comment,
      excerpt:row.quote,evidenceRefs:['p2#1','p2#2']};
    const hits=pendingHits({pages,annotations:[a,{...a,id:'b',status:'accepted'},{...a,id:'c',source:'manual'},
      {...a,id:'d',text:'edited'},{...a,id:'e',text:'OLD',originalAiText:'OLD',memoryOnly:true}]});
    assert.deepEqual(hits.map(h=>h.annotationId),['a','e']);
    assert.deepEqual(hits[0].refs,['p2#1','p2#2']);
    let prompt;
    await run({hits,callLlm:async req=>{prompt=req.prompt;return reply(row)}});
    assert.doesNotMatch(prompt,/OLD|edited/);
    assert.equal(JSON.parse(prompt.split('\n').at(-1)).comments.length,1);
  });

  it('图像、关键阻塞或表格证据需要独立核对，不能由一段正文放行',async()=>{
    for(const patch of [{visualEvidence:true},{peerWarning:true},{visualConflict:true},{severity:'MUST_BLOCK'},
      {comment:'Check the denominator in Table 1.'}]){
      assert.equal((await run({hits:[{...hit,...patch}]})).decisions[0].status,'unknown');
    }
  });

  it('视觉模型独立读表一次，数值矛盾优先，历史批注仅能在本地使用核对结果',async()=>{
    const {pages,tables,comments}=fixture();
    const h={...hit,page:7,anchor:'p7#0',quote:pages[0].textBlocks[0].text,comment:comments[1].comment};
    const sent=[];
    const callLlm=async req=>{
      sent.push(req);
      if(req.stage==='mentor-table')return JSON.stringify(tables[0]);
      return reply({...row,status:'support',anchor:h.anchor,quote:h.quote});
    };
    callLlm.model='text';callLlm.peerModel='vision';
    const opts={pages,callLlm,getImage:async page=>({page})};
    const local={...h,localOnly:true};
    const a=await run({...opts,hits:[local]});
    assert.equal(sent.length,0);
    assert.equal(a.decisions[0].status,'unknown');
    const out=await run({...opts,hits:[h,local]});
    assert.equal(sent.length,2);
    assert.equal(sent[1].peer,true);
    assert.doesNotMatch(sent[1].prompt,/31%|split|HISTORICAL/);
    assert.deepEqual(out.decisions.map(x=>x.status),['contradicted','contradicted']);
    assert.deepEqual(out.hits,[h,local]);
  });

  it('纯图例字号归组无需请求，关键数值及图文冲突不参与归组',async()=>{
    const visual={...hit,category:'visual',comment:'Increase the font size of the legend.'};
    let called=false;
    const out=await run({hits:[visual,{...visual,visualConflict:true},{...visual,severity:'MUST_BLOCK'}],
      items:[{...rule,attention:'Check label readability.'}],callLlm:async()=>{called=true;}});
    assert.equal(called,false);
    assert.deepEqual(out.decisions.map(d=>d.hitIndex),[0]);
    assert.equal(out.hits.length,3);
  });

  it('可选复核失败保留批注，迟到或重试期间撤销需中止提交',async()=>{
    const result=await run({callLlm:async()=>{throw Error('SECRET')}});
    assert.deepEqual(result.hits,[hit]);
    assert.doesNotMatch(JSON.stringify(result),/SECRET/);
    const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
    let authorized=true,sent=0;
    const llm={async *stream(){sent++;authorized=false;yield {type:'finish',reason:{kind:'stop'}};}};
    const callLlm=makeIngestLlmCaller({get:key=>key==='llm'?llm:null},
      {model:'fixture',provider:'test',reasoningEffort:'off',taskTimeoutMs:1000},{manuscriptReview:true});
    await assert.rejects(run({callLlm,check(){if(!authorized)throw Error('revoked')}}),/revoked/);
    assert.equal(sent,1);
  });
});
