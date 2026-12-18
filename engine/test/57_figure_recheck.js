'use strict';
const assert=require('node:assert/strict');
const {recheckFigures}=require('../src/figure_recheck');
const anchor='p2#3',quote='Figure 5. Phase portraits.';
const observation={anchor,label:'Figure 5',page:2,region:'center',quote,panels:[]};
const data=()=>({pages:[{pageNumber:2}],manuscript:{[anchor]:quote},
  coverage:{figureReview:{observations:[observation]}},getImage:async page=>({page,data:'hidden-raster'})});
const layout={anchor,purpose:'figure-layout',status:'revise',issue:'Separate objectives.',evidence:'Phase plane vs performance table.',
  action:'Move the performance table to results.',impact:'Keep the phase plane interpretable.'};
const label={anchor,purpose:'figure-readability',status:'revise',issue:'Small legend.',evidence:'Legend lettering is much smaller than the caption.',
  action:'Enlarge the key.',impact:'Identify the trajectories.'};
const role={anchor,grouping:'Separate goals.',check:'Keep common connections in view.'};

describe('Independent scientific grouping review',()=>{
  it('binds the requested purpose to the exact source and accepts structured panel readings',async()=>{
    const out=await recheckFigures({...data(),callLlm:async({peer,prompt})=>{
      if(peer)return JSON.stringify([{anchor,grouping:[{panel:'A',claim:'Setup'},{panel:'B',claim:'Transfer'}],
        check:{separate_reason:'Different comparisons',keep_reason:'Common trial'}}]);
      const {tasks}=JSON.parse(prompt.split('\n').at(-1));
      assert.equal(tasks.length,1);
      assert.equal(tasks[0].purpose,'figure-layout');
      assert.ok(tasks[0].provisional.grouping.includes('Transfer'));
      assert.ok(tasks[0].provisional.check.includes('Common trial'));
      return JSON.stringify([{...layout,purpose:tasks[0].purpose}]);
    }});
    assert.equal(out.audit.status,'complete');
    assert.equal(out.candidates.length,1);
  });
  it('rejects a caption used as a purpose and a conflicting structured role',async()=>{
    const out=await recheckFigures({...data(),callLlm:async({peer})=>JSON.stringify(peer?
      [{...role,grouping:[{panel:'A',claim:null}]}]:[{...layout,purpose:quote}])});
    assert.equal(out.audit.status,'partial');
    assert.equal(out.audit.observations[0].status,'unverified');
    assert.equal(out.candidates.length,0);
  });
  it('retains a list of distinct claims and both sides of the grouping argument',async()=>{
    const out=await recheckFigures({...data(),callLlm:async({peer})=>JSON.stringify(peer?
      [{anchor,grouping:['Claim A','Claim B'],check:{separate:'different',together:'shared'}}]:[layout])});
    assert.equal(out.audit.status,'complete');
    assert.equal(out.audit.observations[0].role.grouping,'Claim A\nClaim B');
    assert.ok(out.audit.observations[0].role.check.includes('shared'));
  });
  it('uses a peer role comparison then the primary image, excluding unsolicited print adjustments',async()=>{
    const calls=[];
    const out=await recheckFigures({...data(),callLlm:async({stage,peer,images,prompt})=>{
      assert.doesNotMatch(prompt,/readability|font size|lettering|resolution/iu);
      assert.match(prompt,/figure-layout/);
      calls.push([stage,peer,images.map(i=>i.page)]);
      return JSON.stringify(peer?[role]:[layout,label]);
    }});
    assert.deepEqual(calls,[['figure-role-audit',true,[]],['figure-print-check',false,[2]]]);
    assert.equal(out.audit.status,'complete');
    assert.deepEqual(out.candidates.map(c=>c.purpose),[layout.purpose]);
    assert.equal(out.candidates[0].quote,quote);
    assert.equal(out.candidates[0].visualEvidence[0].detail,layout.evidence);
    assert(!JSON.stringify(out).includes('hidden-raster'));
  });
  it('suppresses only previously covered purposes, never using the text-only judgment as evidence',async()=>{
    const out=await recheckFigures({...data(),hits:[label],callLlm:async({peer})=>{
      if(peer)throw Error('private paper');
      return JSON.stringify([layout,label]);
    }});
    assert.equal(out.audit.status,'partial');assert(!JSON.stringify(out).includes('private paper'));
    assert.deepEqual(out.candidates.map(c=>c.purpose),[layout.purpose]);
    const failed=await recheckFigures({...data(),callLlm:async({peer})=>{
      if(peer)return JSON.stringify([role]);
      throw Error('unsupported');
    }});
    assert.equal(failed.audit.status,'partial');assert.equal(failed.candidates.length,0);
  });
  it('does not accept an uncertain, duplicate, wrong-page or ungrounded revision',async()=>{
    for(const rows of [[layout,layout],[{...layout,status:'uncertain'}],[{...layout,anchor:'p3#1'}],[{...layout,evidence:null}]]){
      const out=await recheckFigures({...data(),callLlm:async({peer})=>JSON.stringify(peer?[role]:rows)});
      assert.equal(out.candidates.length,0);
    }
  });
  it('makes no calls when scientific grouping was addressed or the source is unavailable',async()=>{
    let calls=0;
    for(const overrides of [{hits:[layout]},{manuscript:{}},{getImage:null}]){
      const out=await recheckFigures({...data(),...overrides,callLlm:async()=>{calls++;return '[]';}});
      assert.equal(out.audit.status,'skipped');
    }
    assert.equal(calls,0);
  });
});
