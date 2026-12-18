'use strict';
const assert=require('node:assert/strict');
const {reviewWithMemory}=require('./phase2-replay');

const quote='Sensing improves stability.';
const pages=[
  ['Introduction',quote,'Related Work','Prior systems only estimate friction.'],
  ['Methods','The controller consumes current measurements.']
].map((texts,i)=>({pageNumber:i+1,textBlocks:texts.map(text=>({text}))}));
const writing={id:'a',task:'writing',kind:'preference',attention:'Check the link to action.',
  trigger:'Claimed stability',pass:'Action chain is clear',exception:'Accuracy only',
  sourceText:'OLD MANUSCRIPT',paperId:'private reference'};
const science={id:'b',task:'science',kind:'followup',attention:'Which feedback is measured?'};
const row={id:'a',status:'suggestion',anchor:'p1#1',quote,reason:'The intermediate action is unclear.',
  purpose:'interface',comment:'Clarify how sensing informs control.'};
const reply=(...decisions)=>JSON.stringify({decisions});
const run=(callLlm,overrides={})=>reviewWithMemory({pages,hits:[],items:[writing],callLlm,check(){},...overrides});

describe('Edition 14 archived phase 2 replay',()=>{
  it('does not call a model without authorized inputs or a reliable reading boundary',async()=>{
    let calls=0;
    const model=async()=>{calls++};
    assert.deepEqual(await run(model,{items:[]}),{hits:[],decisions:[]});
    for(const source of [pages.slice(0,1),[{pageNumber:0,textBlocks:[]},...pages]]){
      const {decisions}=await run(model,{pages:source});
      assert.equal(decisions[0].status,'unknown');
    }
    assert.equal(calls,0);
  });

  it('sends only authorized fields to each task, protecting the first read independently',async()=>{
    const calls=[];
    const {hits,decisions}=await run(async({stage,prompt,images})=>{
      calls.push(stage);
      assert.deepEqual(images,[]);
      assert.doesNotMatch(prompt,/OLD MANUSCRIPT|private reference|baseline/);
      const {manuscript,items}=JSON.parse(prompt.split('\n').at(-1));
      if(stage==='mentor-writing'){
        assert.deepEqual(Object.keys(manuscript),['p1#0','p1#1']);
        assert.doesNotMatch(prompt,/friction|measurements|feedback/);
        assert.equal(items.length,1);
        assert.equal(items[0].pass,writing.pass);
        return reply(row);
      }
      assert.deepEqual(items,[science]);
      assert.doesNotMatch(prompt,/Action chain/);
      return reply({id:'b',anchor:'p2#1',quote:manuscript['p2#1'],reason:'Identifies the input.',status:'pass'});
    },{items:[writing,science],hits:[{comment:'baseline'}]});
    assert.deepEqual(calls,['mentor-writing','mentor-science']);
    assert.deepEqual(decisions.map(d=>d.status),['suggestion','pass']);
    assert.deepEqual(hits[0],{comment:'baseline'});
    assert.equal(hits.length,2);
    assert.equal(hits[1].block,pages[0].textBlocks[1]);
    assert.equal(hits[1].memoryOnly,true);
    assert.equal(hits[1].reviewTrack,'unverified');
    assert.deepEqual(hits[1].memoryIds,['a']);
  });

  it('advances only an untriggered concern to the next opening prefix',async()=>{
    const calls=[];
    const {decisions,hits}=await run(async({prompt})=>{
      const {manuscript}=JSON.parse(prompt.split('\n').at(-1));
      calls.push(Object.keys(manuscript));
      return reply({...row,status:'not_applicable',reason:'The claim is outside scope.'});
    });
    assert.deepEqual(calls,[['p1#0','p1#1'],['p1#0','p1#1','p1#2','p1#3']]);
    assert.equal(decisions[0].status,'not_applicable');
    assert.equal(hits.length,0);
  });

  it('never promotes duplicate IDs, fabricated or inaccessible evidence or malformed replies',async()=>{
    for(const response of [reply(row,row),'garbage',reply({...row,quote:'Adjusted for speed.'}),
      reply({...row,id:'unauthorized'}),reply({...row,anchor:'p2#1',quote:pages[1].textBlocks[1].text}),
      reply({...row,reason:''}),reply({...row,status:'pass',quote:'Unknown.'}),
      reply({...row,comment:'The paper never specifies the input.'}),reply({...row,comment:'全文均未说明。'}),
      reply({...row,status:'unknown'}),reply({...row,status:'approved'})]){
      const {hits,decisions}=await run(async()=>response);
      assert.equal(hits.length,0);
      assert.equal(decisions[0].status,'unknown');
    }
  });

  it('rejects added tests even when the model cites a real passage',async()=>{
    for(const comment of ['请补做闭环对照实验。','Conduct additional trials.','Collect more samples.',
      '请增加一个消融实验。','Add an ablation study.','Please test against another controller.']){
      const {hits,decisions}=await run(async()=>reply({...row,comment}));
      assert.equal(hits.length,0);
      assert.equal(decisions[0].status,'unknown');
    }
  });

  it('allows clarification of existing experiments while avoiding incomplete evidence scopes',async()=>{
    const item={...science,id:'a'};
    const model=async()=>reply({...row,comment:'Report the number of trials per experiment.'});
    const {hits}=await run(model,{items:[item]});
    assert.equal(hits.length,1);
    const masked=await run(model,{items:[item],pages:[...pages,{pageNumber:3,textBlocks:[]}]});
    assert.equal(masked.hits.length,0);
    assert.equal(masked.decisions[0].status,'unknown');
  });

  it('attaches only support to an existing edit and preserves distinct scientific requests',async()=>{
    const original={anchor:row.anchor,quote,comment:'Please clarify how sensing informs control.'};
    const independent={...original,comment:'Compare the two instruments.',severity:'MUST_BLOCK'};
    const {hits,decisions}=await run(async()=>reply(row),{hits:[independent,original]});
    assert.equal(hits.length,2);
    assert.deepEqual(hits[0],independent);
    assert.deepEqual(hits[1],{...original,memoryIds:['a']});
    assert.equal(decisions[0].status,'support');
    assert.equal(original.memoryIds,undefined);
  });

  it('keeps the baseline on an optional provider failure without logging data',async()=>{
    const hits=[{severity:'MUST_BLOCK',comment:'Specify the held-out objects.'}];
    const result=await run(async()=>{throw Error('private provider payload')},{hits});
    assert.deepEqual(result.hits,hits);
    assert.equal(result.decisions[0].status,'unknown');
    assert.doesNotMatch(JSON.stringify(result),/private provider payload/);
  });

  it('rejects revoked permissions before transmission, on late reply, and on provider failure',async()=>{
    let calls=0;
    await assert.rejects(run(async()=>{calls++},{check(){throw Error('revoked')}}),/revoked/);
    assert.equal(calls,0);
    for(const failed of [false,true]){
      let allowed=true;
      await assert.rejects(run(async()=>{
        allowed=false;
        if(failed)throw Error('provider failure');
        return reply(row);
      },{check(){if(!allowed)throw Error('revoked')}}),/revoked/);
    }
  });

  it('checks consent again before a DSH reasoning or empty-response retry',async()=>{
    const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
    for(const failure of ['UNSUPPORTED_REASONING_EFFORT','EMPTY_RESPONSE']){
      for(const revoke of [false,true]){
        let allowed=true;
        const sent=[];
        const llm={async *stream({messages}){
          sent.push({allowed,containsPreference:messages[0].content[0].text.includes(writing.attention)});
          if(sent.length===1){
            if(revoke)allowed=false;
            if(failure==='UNSUPPORTED_REASONING_EFFORT')throw Object.assign(Error(failure),{code:failure});
          }else yield {type:'text-delta',text:reply(row)};
          yield {type:'finish',reason:{kind:'stop'}};
        }};
        const caller=makeIngestLlmCaller({get:key=>key==='llm'?llm:null},
          {model:'fixture',provider:'test',reasoningEffort:'off',taskTimeoutMs:1000},{manuscriptReview:true});
        const result=run(caller,{check(){if(!allowed)throw Error('revoked')}});
        if(revoke)await assert.rejects(result,/revoked/);
        else assert.equal((await result).hits.length,1);
        assert.equal(sent.length,revoke?1:2);
        assert.ok(sent.every(request=>request.allowed&&request.containsPreference));
      }
    }
  });
});
