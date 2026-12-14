'use strict';
const assert=require('node:assert/strict');
const viewer=import('../../viewer/pdf-review.js');

// Exercise disclosure controls without requiring a browser or any image I/O.
function render(visualPanel,data,openPage,connect){
  const previous=global.document;
  global.document={createElement:tag=>({
    tag,children:[],
    append(...nodes){this.children.push(...nodes);},
    setAttribute(name,value){this[name]=value;}
  })};
  try{return visualPanel(data,openPage,connect);}
  finally{if(previous===undefined)delete global.document;else global.document=previous;}
}
function descendants(node){
  return [node,...node.children.flatMap(descendants)];
}

describe('Visual review in the PDF viewer',()=>{
  const observation={kind:'chart',label:'Fig. 8a',region:'upper left',detail:'The matrix appears to have four labels.'};
  const coverage={
    visualReview:true,totalPages:4,
    vision:{model:'image model',pages:[
      {page:1,status:'reviewed',observations:[observation]},
      {page:2,status:'empty',observations:[]},
      {page:3,status:'failed',observations:[],error:'Image unavailable'}
    ]}
  };

  it('flags same-page repeated excerpts without removing independent requests',async()=>{
    const {sharedExcerpts}=await viewer;
    const row={source:'ai',page:3,id:'a',excerpt:'Results in detail.'};
    assert.deepEqual([...sharedExcerpts([row,{...row,id:'b',excerpt:'Results  in detail'},
      {...row,id:'c',page:4},{...row,id:'d',status:'rejected'}])],['a','b']);
  });
  it('keeps Edition 5 text reviews and legacy annotations free of visual panels',async()=>{
    const {visualReviewSummary,visualPanel}=await viewer;
    for(const reviewCoverage of [{totalPages:14},{visualReview:false}]){
      assert.match(visualReviewSummary(reviewCoverage),/not visually reviewed/);
      assert.equal(visualPanel({reviewCoverage}),null);
    }
    assert.equal(visualPanel({visualEvidence:[]}),null);
    assert.equal(visualPanel({text:'Text only'}),null);
  });

  it('distinguishes processed, empty, failed and unprocessed pages even on text fallback',async()=>{
    const {visualReviewSummary}=await viewer;
    const summary=visualReviewSummary(coverage);
    assert.match(summary,/Visual review/);
    assert.match(summary,/2\/4/);
    for(const status of ['1 without observations','1 failed','1 unprocessed'])assert.ok(summary.includes(status));
    assert.doesNotMatch(summary,/not visually reviewed/);
    const fallback=visualReviewSummary({visualReview:false,totalPages:1,vision:{pages:[coverage.vision.pages[2]]}});
    assert.match(fallback,/Text-only/);
    assert.match(fallback,/0\/1/);
    assert.match(fallback,/1 failed/);
  });

  it('renders model, region, status and page links in a collapsible review, with a verification warning',async()=>{
    const {visualPanel}=await viewer;
    const visits=[];
    let redraws=0;
    const panel=render(visualPanel,{reviewCoverage:coverage},n=>visits.push(n),()=>redraws++);
    assert.equal(panel.tag,'details');
    assert.equal(panel.children[0].tag,'summary');
    panel.ontoggle();
    assert.equal(redraws,1);
    const nodes=descendants(panel);
    const text=nodes.map(n=>n.textContent).join(' ');
    for(const value of [coverage.vision.model,...Object.values(observation),'no observations','Failed','Image unavailable','Verify them against the original PDF'])assert.ok(text.includes(value),value);
    const buttons=nodes.filter(n=>n.tag==='button');
    assert.equal(buttons.length,3);
    assert.equal(buttons[1]['aria-label'],'View PDF page 2');
    for(const button of buttons)button.onclick();
    assert.deepEqual(visits,[1,2,3]);
  });

  it('distinguishes a second image reading from the final evidence decision',async()=>{
    const {visualPanel}=await viewer;
    const reviewCoverage=structuredClone(coverage);
    reviewCoverage.vision.pages[0].observations[0].id='v1-0';
    reviewCoverage.vision.links=[{visualId:'v1-0',status:'supported',issue:'Plot estimate',reason:'Approximate',decisionId:0}];
    reviewCoverage.decisions=[{id:0,status:'unverified'}];
    const nodes=descendants(render(visualPanel,{reviewCoverage}));
    const text=nodes.map(n=>n.textContent).join(' ');
    assert.match(text,/Image recheck — supported · Full review — unverified/);
    assert.match(text,/Plot estimate/);
    assert.match(text,/Approximate/);
  });
  it('groups only linked observations by source page and keeps model text separate from comments',async()=>{
    const {visualPanel}=await viewer;
    const visualEvidence=[
      {...observation,page:8},
      {page:8,kind:'table',label:'Table 1',detail:'<b>Five classes</b>'},
      {page:3,kind:'equation',label:'Eq. 3',detail:'Fpeak'}
    ];
    const annotation={text:'Please clarify the class count.',visualEvidence};
    const before=structuredClone(annotation);
    const visits=[];
    const panel=render(visualPanel,annotation,n=>visits.push(n));
    assert.match(panel.className,/vision-linked/);
    assert.match(panel.children[0].textContent,/model observations \(3\)/);
    const nodes=descendants(panel);
    for(const b of nodes.filter(n=>n.tag==='button'))b.onclick();
    assert.deepEqual(visits,[8,3]);
    assert.ok(nodes.some(n=>n.textContent==='<b>Five classes</b>'));
    assert.ok(nodes.some(n=>n.textContent.includes('original PDF')));
    assert.deepEqual(annotation,before);
  });

  it('keeps model warnings visible when the image pass produces no page results',async()=>{
    const {visualPanel}=await viewer;
    const warnings=['No image-capable provider.','Text fallback.'];
    const panel=render(visualPanel,{reviewCoverage:{visualReview:false,vision:{warnings,pages:[]}}});
    assert.ok(descendants(panel.children[0]).some(n=>n.textContent.includes('2 warnings')));
    assert.deepEqual(panel.children.filter(n=>n.className==='vision-warning').map(n=>n.textContent),warnings);
  });

  it('flags visual conflicts before expansion, even when a linked observation is unavailable',async()=>{
    const {visualPanel}=await viewer;
    const withSource=render(visualPanel,{visualConflict:true,visualEvidence:[{...observation,page:1}]});
    assert.equal(withSource.children[0].tag,'summary');
    assert.equal(withSource.children[0].className,'vision-conflict');
    assert.match(withSource.children[0].textContent,/original PDF before accepting/);
    const alone=render(visualPanel,{visualConflict:true});
    assert.equal(alone.className,'vision-conflict');
    assert.match(alone.textContent,/Visual conflict/);
    assert.equal(visualPanel({visualConflict:false}),null);
  });
});
