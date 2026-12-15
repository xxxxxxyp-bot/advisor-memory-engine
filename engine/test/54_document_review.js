'use strict';
const assert=require('node:assert/strict');
const {chapterGroups,reviewDocument}=require('../src/document_review');
const {discover,verify,attach,checkOverview,textMap}=require('../src/review_inquiry');
const page=(pageNumber,...lines)=>({pageNumber,textBlocks:lines.map(text=>({text}))});
const pages=[page(1,'1','Chapter 1','Introduction','Experiments are summarized here.'),
  page(2,'2\nChapter 1. Introduction','The signals come from a sensor.'),
  page(3,'10','Chapter 2','Mechanics','The displacement is filtered.'),
  page(4,'11\nChapter 2. Mechanics','The elastic model is static.')];
const manuscript=textMap(pages),anchor='p4#1';
const proposal={anchor,refs:['p3#3'],issue:'Applicability after filtering',action:'Explain the applicable rate range.',impact:'This clarifies the model domain.'};
function caller(fn){return Object.assign(fn,{model:'first',peerModel:'second',purposeReview:true})}
const msgText=r=>JSON.stringify(r);
const data=m=>JSON.parse(m.prompt.split('\n').at(-1));

describe('Edition 13 manuscript-wide inquiry',()=>{
  it('recognizes separate chapters and excludes prose, running heads and repeated labels',()=>{
    assert.deepEqual(chapterGroups(pages).map(g=>[g.start,g.end,g.overview]),[[1,2,true],[3,4,false]]);
    assert.deepEqual(chapterGroups(pages.slice(0,2)),[]);
    assert.deepEqual(chapterGroups([page(1,'See Chapter 1'),pages[2]]),[]);
    assert.deepEqual(chapterGroups([pages[0],page(2,'Chapter 1')]),[]);
    assert.equal(chapterGroups([page(1,'第一章','绪论'),page(2,'第二章','材料')]).length,2);
  });
  it('requires full-text independent evidence, unique IDs and a valid source for new questions',async()=>{
    const {candidates,audit}=await discover({callLlm:caller(async m=>{
      assert.equal(m.peer,false);assert.equal(m.stage,'inquiry-mechanism');
      return msgText([proposal,{...proposal,refs:['p77#4']},{...proposal,issue:''}]);
    }),role:'mechanism',manuscript});
    assert.equal(audit.invalid,2);
    assert.deepEqual(candidates.map(c=>c.quote),[manuscript[anchor]]);
    const good={id:'0',status:'keep',reason:'This restriction is still unclear.',refs:[anchor]};
    for(const rows of [[good],[good,{...good,id:0}],[{...good,refs:['p1#1']}],[{...good,refs:['p7#0']}],[{...good,status:'uncertain'}]]){
      const decisions=await verify({callLlm:caller(async m=>{
        assert.ok(m.peer);assert.deepEqual(data(m).manuscript,manuscript);
        return msgText(rows);
      }),peer:true,manuscript,candidates,existing:[]});
      const accepted=new Map(),records=new Map();
      const blocks=new Map(Object.entries(manuscript).map(([k,text])=>[k,{page:4,block:{text}}]));
      attach({candidates,decisions,blocks,records,accepted});
      assert.equal(accepted.size,rows.length===1&&rows[0]===good?1:0);
      if(accepted.size)assert.equal(accepted.get(0).quote,manuscript[anchor]);
      else assert.equal(records.get(0).status,'unverified');
    }
  });
  it('does not suppress a roadmap question based on malformed or unrelated documents',async()=>{
    const chapters=chapterGroups(pages);
    for(const ref of ['p9#0',anchor]){
      const records=new Map([[0,{status:'keep'}]]);
      const accepted=new Map([[0,{page:1,anchor:'p1#3',comment:'Report the signal model.'}],[1,{page:1,writingRuleId:'W03'}]]);
      const audit=await checkOverview({manuscript,chapters,accepted,records,callLlm:caller(async m=>{
        assert.equal(data(m).candidates.length,1);
        return msgText([{id:0,status:'answered',reason:'Described later.',ref}]);
      })});
      assert.equal(accepted.has(0),ref!==anchor);
      assert.ok(accepted.has(1));assert.equal(audit[0].status,ref===anchor?'answered':'unverified');
    }
  });
  it('keeps local chapter reading scoped and uses global page and decision IDs for peer checks',async()=>{
    const calls=[];
    const callLlm=caller(async m=>{
      calls.push(m.stage);
      if(m.stage==='inquiry-mechanism'){
        assert.deepEqual(Object.keys(data(m).manuscript),Object.keys(textMap(pages.slice(2))));
        return msgText([proposal]);
      }
      if(m.stage==='inquiry-verify'){
        assert.deepEqual(data(m).manuscript,manuscript);
        return msgText([{id:0,status:'keep',reason:'Not stated',refs:[anchor]}]);
      }
      if(m.stage==='overview-verify')return msgText([{id:0,status:'defer',reason:'This is an overview.',ref:'p1#3'}]);
      return '[]';
    });
    let regionReads=0;
    const getImage=Object.assign(async page=>({page}),{regions:async()=>{regionReads++;return [{page:1},{page:3}]}});
    const reviewUnit=async(part,cards,run,local,stances,images)=>{
      const start=part[0].pageNumber;
      assert.deepEqual(Object.keys(local.pageText),part.map(p=>String(p.pageNumber)));
      assert.deepEqual(await images.regions(),[{page:start}]);
      assert.equal((await images(start)).page,start);
      assert.throws(()=>images(start===1?3:1));
      const key='p'+start+'#3';
      return {records:new Map([[0,{id:0,anchor:key,status:'keep'}],[1,{id:1,anchor:key,status:'unverified'}]]),
        accepted:new Map([[0,{page:start,block:part[0].textBlocks[3],quote:manuscript[key],refs:[key],anchor:key,comment:'Specify a detail.'}]]),
        coverage:{checks:[],totalPages:2,textPages:2,unreadPages:[],writingReview:{status:'complete',decisions:[],stages:[]}}};
    };
    const {coverage,hits}=await reviewDocument({pages,cards:[],callLlm,layout:{pageText:{1:'A',2:'B',3:'C',4:'D'}},stances:[],getImage,reviewUnit});
    assert.equal(regionReads,1);
    assert.equal(coverage.totalPages,4);
    assert.deepEqual(coverage.decisions.map(r=>r.id),[0,1,2,3,4]);
    assert.deepEqual(coverage.unverifiedCandidates,[1,3]);
    assert.deepEqual(hits.map(h=>h.page),[3,4]);
    assert.ok(calls.includes('inquiry-structure')&&calls.includes('inquiry-alternative'));
    assert.equal(coverage.inquiry.decisions[0].decisionId,4);
  });
  it('does not generate fallback criticisms on provider failure or disabled review',async()=>{
    const callLlm=caller(async()=>{throw Error('private details')});
    const result=await discover({manuscript,role:'alternative',callLlm});
    assert.equal(result.audit.status,'failed');assert.deepEqual(result.candidates,[]);
    assert.doesNotMatch(JSON.stringify(result),/private details/);
    callLlm.purposeReview=false;
    const {coverage}=await reviewDocument({pages,callLlm,layout:{pageText:{}},reviewUnit:async part=>{
      assert.equal(part,pages);return {records:new Map(),accepted:new Map(),coverage:{}};
    }});
    assert.ok(!coverage.inquiry);
  });
  it('preserves the Edition 13 setting in a DSH model snapshot',async()=>{
    const {resolveConfig}=await import('../../dsh/config.mjs');
    const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
    for(const value of [undefined,false,true]){
      const call=makeIngestLlmCaller({get:()=>null},resolveConfig({purposeReview:value}),{manuscriptReview:true}).forReview();
      assert.equal(call.purposeReview,value!==false);
    }
  });
});
