'use strict';
const assert=require('node:assert/strict');
describe('Protocol review viewer',()=>{
  it('renders source facts, unresolved fields, both reader responses and edits as plain text with evidence links',async()=>{
    const {protocolPanel}=await import('../../viewer/pdf-review.js');
    const before=global.document;
    global.document={createElement:()=>({children:[],append(...nodes){this.children.push(...nodes);}})};
    try{
      assert.equal(protocolPanel({}),null);
      const refs=[];
      const tree=protocolPanel({controllerFacts:[{ref:'b',controller:'robot',value:6,unit:'mm',role:'command',quote:'<i>robot</i>'}],
        scopeEdits:[{before:'Original',after:'Revised',refs:['b'],reason:'Reason'}],
        protocolReview:{leads:{k:{question:'Test?',refs:['a']}},readers:[{model:'peer',checks:{k:{ref:'c',reason:'Gap',status:'missing'}}},
          {model:'primary',error:'timeout',checks:{}}],unresolved:['k']}},
        (_,ids)=>refs.push(...ids));
      const collect=n=>[n.textContent,...n.children.flatMap(collect)];
      for(const term of ['6 mm','command','<i>robot</i>','Original','Revised','Check manually','Gap','timeout'])
        assert.ok(collect(tree).join(' ').includes(term),term);
      assert.deepEqual(new Set(refs),new Set(['a','b','c']));
    }finally{if(before===undefined)delete global.document;else global.document=before;}
  });
});
