'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {Store}=require('../src/store');
const {reviewCards}=require('../src/retrieve');
const {createLayers}=require('../src/writing_layers');
const {reviewManuscript}=require('../src/global_review');
const pack='robotics-embodied-ai-global';
const cards=reviewCards(Store.open(path.join(__dirname,'../../packs',pack))).cards;
const pages=[{pageNumber:1,textBlocks:['Paper','Introduction','These changes interact.','Two components exchange signals.',
  'Related work','Queues can be scheduled.','Contributions','We coordinate them.',
  'Methods','Component A estimates the arrival rate for B.'].map(text=>({text}))}];
const lead={ruleId:'W05',detailId:'W05.4',anchor:'p1#2',quote:'Two components exchange signals.',
  issue:'Which step depends on the signal?',expectation:'Give the role of the estimate.'};
const result={id:0,status:'keep',severity:'SHOULD_RAISE',evidence:[{ref:'p1#9',quote:'estimates the arrival rate'}],
  counterReading:'The architecture can be inferred later.',reason:'The reader cannot relate the components yet.',
  comment:'Explain what B obtains from A.',impact:'The direction of the dependency matters.'};
const decode=req=>JSON.parse(req.prompt.split('\n').at(-1));
function reviewer({question=lead,answer=result,peer,log=[],layers=true}={}){
  const call=async req=>{
    log.push(req);
    const body=decode(req);
    if(req.stage==='writing-first-read')return JSON.stringify({understanding:'A dependency.',
      questions:body.section==='opening'?[question]:[]});
    if(['writing-review','writing-grounding'].includes(req.stage))return JSON.stringify([answer]);
    if(req.stage==='writing-counter-read')return JSON.stringify(peer(req));
    return '[]';
  };
  return Object.assign(call,{model:'primary',peerModel:peer?'peer':'',writingLayers:layers,writingSeparation:false});
}
describe('Edition 10 writing memory',()=>{
  it('routes all eligible principles across stages, with complete contrasting examples and no held groups',()=>{
    const m=createLayers([]);
    for(const section of ['opening','related','contribution']){
      const {l0,l2Synthetic}=m.prefix(section);
      assert.ok(l0.every(r=>r.trigger&&r.check&&r.pass&&!r.example));
      assert.equal(l2Synthetic.length,1);
    }
    const routed=m.full(Array.from({length:8},(_,i)=>({id:i,ruleId:'W0'+(i+1)})));
    assert.equal(m.audit.l0.length,32);
    assert.equal(m.audit.l2.length,32);
    assert.equal(m.audit.variants,162);
    assert.deepEqual(m.audit.l1,[]);
    assert.deepEqual(routed.l2Domain,[]);
    for(const group of routed.l2Synthetic){
      assert.ok(group.problem&&group.cosmetic&&group.repair&&group.alternative);
      assert.equal(!!group.verboseGap,!!group.concisePass);
    }
    for(const id of ['W01.3','W04.2','W04.3','W05.3','W06.1','W06.2','W06.5','W07.3'])
      assert.ok(!JSON.stringify(routed).includes(id));
  });
  it('joins legacy and namespaced packs without trusting reused numbers, inactive or replaced declarations',()=>{
    const q=[{id:0,ruleId:'W08',detailId:'W08.3'}];
    const src=cards.find(c=>c.criterion.id==='criterion:17');
    const c=src.criterion;
    const scoped=patch=>createLayers([{...src,criterion:{...c,...patch}}]).full(q);
    const d=scoped({});
    assert.equal(d.l1[0].id,pack+'::'+c.id);
    assert.equal(d.l2Domain[0].cases.length,src.evidence.filter(e=>e.node.nodeType==='episode').length);
    const relations=new Set(d.l2Domain[0].cases.map(x=>x.relation));
    assert.ok(relations.has('SATISFIES_PASS')&&relations.has('TRIGGERS_BLOCK'));
    assert.deepEqual(scoped({id:pack+'::'+c.id,metadata:{packId:pack}}),d);
    for(const bad of [{metadata:{packId:'another'}},{content:'private'},{triggerCondition:'changed'},
      {status:'superseded'},{status:'archived'},{severity:'IGNORE'},{writingRuleId:'W08'}]){
      assert.deepEqual(scoped(bad).l1,[]);
      assert.deepEqual(scoped(bad).l2Domain,[]);
    }
  });
  it('keeps prefix-only citations, routes actual cases, and validates an independent counter-reading',async()=>{
    const log=[];
    const peer=req=>{
      assert.equal(req.peer,true);
      assert.deepEqual(Object.keys(decode(req)).sort(),['manuscript','questions']);
      return [{id:0,evidence:result.evidence,reading:'The method explains this later.'}];
    };
    const {hits,coverage}=await reviewManuscript(pages,cards,reviewer({peer,log}));
    const a=coverage.writingReview,d=a.decisions[0];
    assert.equal(a.status,'complete');
    assert.deepEqual(a.counterReview.verified,[0]);
    assert.equal(d.anchor,'p1#3');
    assert.equal(d.originalAnchor,'p1#2');
    assert.equal(hits[0].quote,lead.quote);
    assert.equal(d.detailId,'W05.4');
    assert.equal(d.counterReading,result.counterReading);
    assert.deepEqual(d.memory.domain,[pack+'::criterion:15']);
    const b=decode(log.find(r=>r.stage==='writing-review'));
    assert.equal(b.peerReadings.length,1);
    assert.equal(b.l1.length,5);
    assert.equal(b.l2Synthetic.length,1);
    assert.equal(b.l2Domain.length,1);
    assert.equal(a.layers.episodes,b.l2Domain[0].cases.length);
    assert.ok(a.layers.episodes>0);
    for(const r of log.filter(r=>r.stage==='writing-first-read')){
      assert.ok(!r.prompt.includes('estimates the arrival rate')&&!r.prompt.includes(b.l2Domain[0].cases[0].excerpt));
      assert.equal(decode(r).l1,undefined);
    }
    for(const r of log.filter(r=>!r.stage?.startsWith('writing-')))
      assert.doesNotMatch(r.prompt,/l2Synthetic|Two components exchange signals\.\",\"issue\":\"Which step/);
  });
  it('does not relocate future, repeated, fictional or modified text, or admit a mismatched detail',async()=>{
    for(const quote of ['estimates the arrival rate','s','Two components exchange schedules.','Imaginary quotation.']){
      const {coverage,hits}=await reviewManuscript(pages,[],reviewer({question:{...lead,anchor:'p1#0',quote}}));
      assert.equal(hits.length,0);
      assert.equal(coverage.writingReview.status,'partial');
    }
    const {coverage}=await reviewManuscript(pages,[],reviewer({question:{...lead,detailId:'W01.2'}}));
    const d=coverage.writingReview.decisions[0];
    assert.equal(d.detailId,undefined);
    assert.ok(d.memory.rules.every(id=>id.startsWith('W05.')));
  });
  it('does not accept foreign evidence, peer instructions, duplicate readings or a peer outage as a verdict',async()=>{
    const fake={id:0,reading:'FOREIGN',evidence:[{ref:'p1#9',quote:'an invented sentence'}]};
    const valid={...fake,evidence:result.evidence};
    for(const peer of [()=>[fake],()=>[valid,valid],()=>{throw Error('FOREIGN');}]){
      const log=[];
      const {coverage,hits}=await reviewManuscript(pages,[],reviewer({peer,log}));
      assert.equal(hits.length,1);
      assert.deepEqual(coverage.writingReview.counterReview.verified,[]);
      assert.doesNotMatch(log.at(-1).prompt,/FOREIGN/);
    }
    const {coverage,hits}=await reviewManuscript(pages,[],reviewer({answer:{...result,evidence:fake.evidence}}));
    assert.equal(hits.length,0);
    assert.equal(coverage.writingReview.decisions[0].status,'unverified');
  });
  it('leaves scientific requests unchanged and supports the Edition 9 path through the DSH snapshot',async()=>{
    const a=[],b=[];
    const q={...lead,anchor:'p1#3'};
    const previous=await reviewManuscript(pages,cards,reviewer({question:q,log:a,layers:false}));
    const current=await reviewManuscript(pages,cards,reviewer({question:q,log:b}));
    const science=log=>log.filter(r=>!r.stage?.startsWith('writing-'));
    assert.deepEqual(science(a),science(b));
    assert.equal(previous.coverage.writingReview.layers,undefined);
    assert.equal(decode(a[0]).l0,undefined);
    assert.ok(current.coverage.writingReview.layers);
    const {resolveConfig}=await import('../../dsh/config.mjs');
    const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
    for(const value of [undefined,false]){
      const f=makeIngestLlmCaller({get:()=>null},resolveConfig({writingLayers:value}),{manuscriptReview:true});
      assert.equal(f.forReview().writingLayers,value!==false);
    }
  });
});

describe('Edition 10 independent introduction reader',()=>{
  it('can raise a missed transition without seeing later evidence, mentor cases or the first reader',async()=>{
    const base=reviewer({layers:true,question:lead});
    const model=Object.assign(async req=>{
      const body=decode(req);
      if(req.stage==='writing-first-read')return JSON.stringify({understanding:'Private first reader hypothesis',questions:[]});
      if(req.stage==='writing-outline'){
        assert.equal(req.peer,true);
        assert.deepEqual(Object.keys(body).sort(),['l0','l2Synthetic','manuscript']);
        assert.ok(!req.prompt.includes('estimates the arrival rate')&&!req.prompt.includes('Private first reader'));
        return JSON.stringify({understanding:{argument:'Method',open_promises:['Concern']},
          questions:[{...lead,ruleId:'W05.4',issue:'missing link'}]});
      }
      if(req.stage==='writing-counter-read')return '[]';
      return base(req);
    },{model:'a',peerModel:'b',writingSeparation:false});
    const {hits,coverage}=await reviewManuscript(pages,[],model);
    assert.equal(hits.length,1);
    const w=coverage.writingReview;
    assert.equal(w.outline.understanding,'Method\nConcern');
    assert.equal(w.decisions[0].stage,'outline');
    assert.equal(w.decisions[0].ruleId,'W05');
    assert.equal(w.decisions[0].detailId,'W05.4');
    assert.equal(w.decisions[0].issue,lead.expectation);
  });
  it('checks the exact page boundary and stores both evidence fragments, refusing any invented bridging text',async()=>{
    const paper=[{pageNumber:1,textBlocks:[...pages[0].textBlocks,{text:'Only the first'},{text:'1'}]},
      {pageNumber:2,textBlocks:[{text:'module adjusts the trigger.'}]}];
    for(const word of ['first','second']){
      const answer={...result,evidence:[{ref:'p2#0',quote:'Only the '+word+' module adjusts the trigger.'}]};
      const {hits,coverage}=await reviewManuscript(paper,[],reviewer({answer}));
      assert.equal(hits.length,word==='first'?1:0);
      if(hits.length)assert.deepEqual(coverage.writingReview.decisions[0].evidence,[
        {ref:'p1#10',quote:'Only the first'},{ref:'p2#0',quote:'module adjusts the trigger.'}]);
    }
  });
});

describe('Student-facing writing checks',()=>{
  it('requires an independent, cited final edit and leaves the scientific findings intact on failure',async()=>{
    for(const mode of ['changed','invented','ambiguous','timeout','resolved']){
      const base=reviewer({peer:()=>[]});
      const call=Object.assign(async req=>{
        if(req.stage!=='writing-grounding')return base(req);
        const d=decode(req);
        assert.equal(d.items.length,1);
        assert.equal(d.l2Synthetic,undefined);
        if(mode==='timeout')throw Error('private material');
        if(mode==='ambiguous')return JSON.stringify([result,result]);
        if(mode==='invented')return JSON.stringify([{...result,evidence:[{ref:'p1#2',quote:'From a fictional example.'}]}]);
        return JSON.stringify([{...result,comment:'Describe how B uses the estimate.',status:mode==='resolved'?'resolved':'keep'}]);
      },base);
      const paper=structuredClone(pages);
      paper[0].textBlocks.push({text:'Funding To be confirmed by the authors.'});
      const {hits,coverage}=await reviewManuscript(paper,[],call);
      assert.ok(hits.some(h=>h.category==='submission'));
      const writing=hits.filter(h=>h.writingRuleId);
      assert.equal(writing.length,mode==='changed'?1:0);
      if(writing.length)assert.equal(writing[0].comment,'Describe how B uses the estimate.');
      assert.equal(coverage.writingReview.editCheck[0].after,mode==='changed'?'keep':mode==='resolved'?'resolved':'unverified');
      assert.doesNotMatch(JSON.stringify(coverage),/private material/);
    }
  });
});

describe('Independent checks cannot veto a writing edit',()=>{
  it('only passes verified objections from the opening to the editor and keeps private examples out',async()=>{
    for(const mode of ['supported','later','personal']){
      const base=reviewer({peer:()=>[]}),calls=[];
      const call=Object.assign(async req=>{
        calls.push(req);
        if(req.stage==='writing-local-check')return JSON.stringify([{id:0,status:'unsupported',reason:'The subject is named.',
          ...(mode==='later'?result.evidence[0]:{ref:'p1#3',quote:'Two components'})}]);
        return base(req);
      },base);
      const mentor={criterion:{id:'m',status:'active',writingRuleId:'W05',severity:'SHOULD_RAISE',content:'Private preference.'}};
      const {hits,coverage}=await reviewManuscript(pages,mode==='personal'?[mentor]:[],call);
      assert.equal(hits.length,1);
      const peer=calls.find(c=>c.stage==='writing-local-check');
      assert.equal(!!peer,mode!=='personal');
      if(peer)assert.equal(decode(peer).opening['p1#9'],undefined);
      const last=decode(calls.find(c=>c.stage==='writing-grounding'));
      assert.equal(last.peerChecks?.length??0,mode==='supported'?1:0);
      assert.equal(last.items[0].comment,undefined);
      assert.equal(coverage.writingReview.decisions[0].status,'keep');
    }
  });
});

describe('Writing verdict format recovery',()=>{
  it('retries invalid severities while preserving independent valid decisions and hiding later evidence from the opening reader',async()=>{
    const base=reviewer({peer:()=>[]});
    const calls={};
    const call=Object.assign(async req=>{
      const d=decode(req);
      const count=calls[req.stage]=(calls[req.stage]||0)+1;
      if(req.stage==='writing-first-read'&&count===1)return JSON.stringify({understanding:'An interface.',
        questions:[lead,{...lead,issue:'What information returns?'}]});
      if(req.stage==='writing-local-check'){
        assert.equal(d.items.length,2);
        assert.ok(d.items.every(i=>!i.evidence.length));
        assert.ok(!req.prompt.includes('estimates the arrival rate'));
      }
      if(req.stage==='writing-review'||req.stage==='writing-grounding'){
        if(req.stage==='writing-grounding'){
          assert.ok(!d.opening['p1#9']&&d.later['p1#9']);
          assert.ok(!d.later['p1#10']);
        }
        return JSON.stringify(count===1?[result,{...result,id:1,severity:'moderate'}]:
          [{...result,id:1,comment:'Clarify how A receives the feedback.'}]);
      }
      return base(req);
    },base);
    const manuscript=structuredClone(pages);
    manuscript[0].textBlocks.push({text:'No unrelated paragraph in the editorial pass.'});
    const {hits}=await reviewManuscript(manuscript,[],call);
    assert.equal(calls['writing-review'],2);
    assert.equal(calls['writing-grounding'],2);
    assert.equal(hits.filter(h=>h.writingRuleId).length,2);
  });
});

describe('Final editorial evidence boundary',()=>{
  it('rejects copied identifiers and Chinese drafts in an English opening, permits a grounded rewrite and neutralizes guesses about cited work',async()=>{
    for(const choice of ['请解释一下。','Add p1#3 for context.','Explain the role of the estimate.']){
      const base=reviewer({peer:()=>[]});
      const call=Object.assign(async req=>{
        if(req.stage==='writing-first-read')return JSON.stringify({understanding:'Two designs.',
          questions:decode(req).section==='related'?[{...lead,ruleId:'W03',detailId:'W03.1',issue:'Invented attribution.'}]:[]});
        if(req.stage!=='writing-grounding')return base(req);
        assert.ok(!req.prompt.includes('Invented attribution.'));
        assert.match(req.prompt,/impact in English/);
        return JSON.stringify([{...result,comment:choice}]);
      },base);
      const {hits}=await reviewManuscript(pages,[],call);
      assert.equal(hits.filter(h=>h.writingRuleId).length,choice.startsWith('Explain')?1:0);
    }
  });
});

describe('Editorial retry disagreements',()=>{
  it('quarantines contradictory verified verdicts and keeps independent corrections',async()=>{
    const base=reviewer({peer:()=>[]});
    let retry=false;
    const call=Object.assign(async req=>{
      if(req.stage==='writing-first-read'&&decode(req).section==='opening')
        return JSON.stringify({understanding:'An interface.',questions:[lead,{...lead,issue:'Where does it go?'}]});
      const other={...result,id:1,comment:'Name the recipient of the estimate.'};
      if(req.stage==='writing-review')return JSON.stringify([result,other]);
      if(req.stage!=='writing-grounding')return base(req);
      if(retry)return JSON.stringify([{...result,status:'resolved',reason:'The text explains it.'},other]);
      retry=true;
      return JSON.stringify([result]);
    },base);
    const {hits,coverage}=await reviewManuscript(pages,[],call);
    const w=coverage.writingReview;
    assert.equal(w.status,'partial');
    assert.equal(w.decisions[0].status,'unverified');
    assert.deepEqual(w.decisions[0].conflict.map(r=>r.status),['keep','resolved']);
    assert.equal(hits.filter(h=>h.writingRuleId).length,1);
    assert.equal(hits.find(h=>h.writingRuleId).comment,'Name the recipient of the estimate.');
  });
});
