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

describe('Independent print-scale inspection',()=>{
  it('uses a peer role comparison then the primary image, keeping both distinct purposes available',async()=>{
    const calls=[];
    const out=await recheckFigures({...data(),callLlm:async({stage,peer,images})=>{
      calls.push([stage,peer,images.map(i=>i.page)]);
      return JSON.stringify(peer?[role]:[layout,label]);
    }});
    assert.deepEqual(calls,[['figure-role-audit',true,[]],['figure-print-check',false,[2]]]);
    assert.equal(out.audit.status,'complete');
    assert.deepEqual(out.candidates.map(c=>c.purpose),[layout.purpose,label.purpose]);
    assert.equal(out.candidates[1].quote,quote);
    assert.equal(out.candidates[1].visualEvidence[0].detail,label.evidence);
    assert(!JSON.stringify(out).includes('hidden-raster'));
  });
  it('suppresses only previously covered purposes, never using the text-only judgment as evidence',async()=>{
    const out=await recheckFigures({...data(),hits:[layout],callLlm:async({peer})=>{
      if(peer)throw Error('private paper');
      return JSON.stringify([layout,label]);
    }});
    assert.equal(out.audit.status,'partial');assert(!JSON.stringify(out).includes('private paper'));
    assert.deepEqual(out.candidates.map(c=>c.purpose),[label.purpose]);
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
  it('makes no calls when both purposes were addressed or the source is unavailable',async()=>{
    let calls=0;
    for(const overrides of [{hits:[layout,label]},{manuscript:{}},{getImage:null}]){
      const out=await recheckFigures({...data(),...overrides,callLlm:async()=>{calls++;return '[]';}});
      assert.equal(out.audit.status,'skipped');
    }
    assert.equal(calls,0);
  });
});
