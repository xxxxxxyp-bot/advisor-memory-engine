'use strict';
const assert=require('node:assert/strict');
const {isFormattingOnly}=require('../src/review_scope');
const {reviewManuscript}=require('../src/global_review');
const {reviewFigures}=require('../src/figure_review');
const {recheckFigures}=require('../src/figure_recheck');
const {discover}=require('../src/review_inquiry');
const {collectSignals,buildDeltaPrompt,parseDeltaProposals}=require('../src/pdf_ingest');
const {parseReviewProposals}=require('../src/extract');
const {activeReviewCriteria,reviewCards,renderCards}=require('../src/retrieve');

const anchor='p1#0',quote='Figure 7. Response against frequency.',label='Figure 7';
const manuscript={[anchor]:quote},pages=[{pageNumber:1,textBlocks:[{text:quote}]}];
const image=async page=>({page,mimeType:'image/png',data:'image-bytes'});
const payload=prompt=>JSON.parse(prompt.split('\n').at(-1));
const format={issue:'The legend is too small.',action:'Increase the legend font size.',
  impact:'Read the curve names.',evidence:'Labels smaller than caption.',groups:['A','B']};
const mixed={issue:'The font is tiny and the time axis disagrees with the caption.',
  action:'Reconcile the time units in the caption and axis.',
  impact:'Determine the trial duration.',evidence:'Panel B says seconds, not milliseconds.'};

describe('Edition 14 scientific agent scope',()=>{
  it('uses the requested edit, without treating the cited manuscript as a criticism',()=>{
    for(const request of [
      '字号过小，请调整图例字体。','请用矢量图替换低分辨率图片。','图例与刻度重叠。','排版应统一页边距。',
      'Use 300 DPI or vector graphics.','Axis labels are too small.','Enlarge the tick labels.',
      {purpose:'figure-readability',comment:'Enlarge the key.'},
      'Increase the font size of the variable names, unit labels and sensor names.',
      'Increase the font size to make the variables distinguishable.',
      {reviewComment:'Increase the font size.',manuscriptExcerpt:'Plot of temperature in two units.'},
      {category:'science',action:'Fix line spacing.'}
    ])assert.equal(isFormattingOnly(request),true,JSON.stringify(request));
    for(const request of [
      '字号太小，且图例把对照组标反了。','图注字号偏小，图文数据不一致。','调整排版并注明每个子图中的自变量和单位。',
      '请给出相机的空间分辨率和采样间隔。','该图中模型训练集和评测集有重叠吗？',
      'Report the sensor resolution and sampling rate.','What is the input image resolution during training?',
      'Which labels describe the smaller gains?','A high degree of text overlap masks wrong findings.',
      'Changing font size alters prediction accuracy. Explain the benchmark.',
      'Increase the font size and specify what the error bars represent.',
      'Enlarge the plot and explain the statistical denominator.',
      {purpose:'figure-layout',comment:'Separate panels supporting different claims.'},
      {purpose:'figure-duplication',comment:'Identify which data were reused in both panels.'},
      {purpose:'figure-readability',...mixed},
      'Enlarge the labels and separate the process schematic from independent validation.',
      'Increase the font size and check which variable the axis represents.',
      'Reduce the number of series or enlarge the plot.',
      'Use a larger font and remove the process labels.',
      'Keep a larger font size and simplify the block descriptions.',
      'The axis text is small. Confirm the scale and sign conventions.',
      '图例字号太小，纵轴未标单位。','请按工况分图并放大图例。','标签字号太小且曲线与图例无法对应。'
    ])assert.equal(isFormattingOnly(request),false,JSON.stringify(request));
  });

  it('excludes historical formatting hints, examples and candidates before adjudication',async()=>{
    const cards=[
      {criterion:{id:'print',content:'Fix page margins.'}},
      {criterion:{id:'scale',content:'Check axis units.'},evidence:[
        {relation:'TRIGGERS_BLOCK',node:{nodeType:'episode',manuscriptExcerpt:'Old example.',reviewComment:format.action}},
        {relation:'TRIGGERS_BLOCK',node:{nodeType:'episode',manuscriptExcerpt:'Another example.',reviewComment:mixed.action}}
      ]}
    ];
    const layout={tinyText:[1],denseFigures:[1],dpi:40,duplicateFigures:[1,4],chapterBalance:[2,5],pageText:{1:quote}};
    const inputs=[];
    const result=await reviewManuscript(pages,cards,async({prompt})=>{
      inputs.push(payload(prompt));
      return JSON.stringify([{anchor,issue:format.issue}]);
    },layout,[{content:'Fix line spacing.'},{content:'Trace the experimental evidence.'}]);
    assert.equal(inputs.length,2);
    for(const input of inputs){
      assert.deepEqual(input.layout,{pageText:layout.pageText,chapterBalance:[2,5],duplicateFigures:[1,4]});
      assert.deepEqual(input.rules.map(c=>c.id),['scale']);
      assert.deepEqual(input.mentor,['Trace the experimental evidence.']);
      assert.equal(input.candidates,undefined);
    }
    assert.deepEqual(result.hits,[]);
    assert.deepEqual(result.coverage.discovery,{primary:0,independent:0,local:0});
    assert.equal(cards[1].evidence.length,2);
  });

  it('filters presentation-only edits even under scientific grouping and inquiry responses',async()=>{
    const row={anchor,label,region:'Upper',role:'Compare curves.',detail:'Two labelled panels.',
      panels:['A','B'].map(label=>({label,role:'Comparison.',detail:'Two series.'})),layout:format};
    const first=await reviewFigures({pages,manuscript,getImage:image,callLlm:async()=>JSON.stringify([row])});
    assert.deepEqual(first.candidates,[]);
    assert.equal(first.audit.observations.length,1);
    const next=await recheckFigures({pages,manuscript,getImage:image,coverage:{figureReview:first.audit},
      callLlm:async({peer})=>JSON.stringify(peer?[{anchor,grouping:'Two comparisons',check:'Shared metric.'}]:
        [{...format,anchor,status:'revise',purpose:'figure-layout'}])});
    assert.deepEqual(next.candidates,[]);
    const extra='p2#0',refs=[extra];
    const inquiry=await discover({role:'structure',manuscript:{...manuscript,[extra]:'Calibration.'},
      callLlm:async()=>JSON.stringify([{anchor,refs,...format},{anchor,refs,...mixed}])});
    assert.deepEqual(inquiry.candidates.map(c=>c.action),[mixed.action]);
  });

  it('checks mixed visual concerns against actual pixels and the manuscript before retaining the science',async()=>{
    const stages=[];
    const visual={kind:'chart',label,region:'Upper',detail:'Time axis in seconds.'};
    const reply=async({stage,prompt,images})=>{
      if(stage==='visual-read'){
        assert.match(prompt,/axes, units, legend-to-line/);
        assert.match(prompt,/summary statistics/);
        return JSON.stringify([{...visual,concern:format.issue},{...visual,concern:mixed.issue}]);
      }
      if(stage==='visual-recheck'){
        stages.push({images:images.map(i=>i.page),tasks:payload(prompt)});
        return JSON.stringify([{id:1,status:'supported',detail:'Two series plotted against the same time axis.'}]);
      }
      const data=payload(prompt);
      if(data.observations){
        return JSON.stringify([format,mixed].map((edit,i)=>({type:'new',anchor,quote,visualId:'v1-'+i,...edit})));
      }
      if(data.requests)return JSON.stringify(data.requests.map(r=>({id:r.id,status:'missing',availability:'unknown',
        answer:'Time base not stated.',gap:'Time axis.',impact:mixed.impact,residual:r.request,ref:anchor,quote})));
      return '[]';
    };
    const {coverage,hits}=await reviewManuscript(pages,[],reply,{},[],image);
    assert.deepEqual(coverage.vision.pages[0].observations.map(o=>o.concern),[null,mixed.issue]);
    assert.deepEqual(stages.map(s=>s.images),[[1]]);
    assert.deepEqual(stages[0].tasks.map(t=>t.request),[mixed.action]);
    assert.deepEqual(hits.map(h=>h.comment),[mixed.action]);
    assert.equal(hits[0].visualEvidence[0].id,'v1-1');
  });

  it('keeps the unresolved science from a mixed draft and removes the independent cosmetic edit',async()=>{
    const sent=[];
    const callLlm=async({prompt})=>{
      const data=payload(prompt);
      if(data.candidates){
        assert.deepEqual(data.candidates.map(c=>c.issue),[mixed.issue]);
        assert.deepEqual(data.rules[0].cases.map(c=>c.comment),[mixed.action]);
        return JSON.stringify([{id:0,status:'keep',anchor,quote,refs:[anchor],counter:null,reason:'Check time.',
          gap:mixed.issue,action:format.action+' '+mixed.action,consequence:mixed.impact}]);
      }
      if(data.drafts){
        const edits=data.drafts[0].sentences.filter(s=>s.role==='action').map(({index,text})=>({index,text,refs:[anchor]}));
        return JSON.stringify([{id:0,edits}]);
      }
      if(data.requests){
        sent.push(...data.requests.map(r=>r.request));
        return JSON.stringify(data.requests.map(r=>({id:r.id,status:'missing',availability:'unknown',
          gap:mixed.issue,answer:'Unclear.',residual:r.request,impact:mixed.impact,ref:anchor,quote})));
      }
      return JSON.stringify([format,mixed].map(({issue})=>({issue,anchor,criterionId:'axis'})));
    };
    const cards=[{criterion:{id:'axis',content:'Check axis units.'},evidence:[format,mixed].map(e=>({
      relation:'TRIGGERS_BLOCK',node:{nodeType:'episode',manuscriptExcerpt:'Prior chart.',reviewComment:e.action}
    }))}];
    const {hits}=await reviewManuscript(pages,cards,callLlm);
    assert.deepEqual(sent,[mixed.action]);
    assert.deepEqual(hits.map(h=>h.comment),[mixed.action]);
  });
});

describe('Edition 14 academic memory boundaries',()=>{
  const style={id:'style',nodeType:'criterion',content:'Increase font size.',severity:'MUST_BLOCK',status:'active'};
  const science={...style,id:'timing',content:'Check the units of time.'};
  const prior={id:'style-ground',nodeType:'stance',content:'统一排版。'};
  const method={...prior,id:'method-ground',content:'Resolve inconsistent units.'};
  const legacy={nodeType:'episode',id:'e1',content:'Reported data use conflicting units.',verdict:'BLOCK',
    manuscriptExcerpt:quote,reviewComment:format.action};
  const current={...legacy,id:'e2',content:'Image resolution too low.',verdict:'PASS',reviewComment:mixed.issue};
  const cards=[style,science].map(criterion=>({criterion})),stances=[prior,method];
  const bundle={
    structured_annotations:[{comment:format.action,exact_span:quote},{comment:mixed.issue,exact_span:quote}],
    paired_reviews:[{review_text:'Fix page margins.',lead_excerpt_context:quote}],
    page_texts_index:{p1:quote}
  };
  it('excludes formatting from historical signals and declarations before proposing PDF criteria',()=>{
    const priorRead=[{transcribed_note:'Use a larger legend.'},{transcribed_note:mixed.action}];
    assert.deepEqual(collectSignals(bundle,priorRead).map(s=>s.comment),[mixed.issue,mixed.action]);
    const prompt=buildDeltaPrompt(bundle,priorRead,{cards,stances},[{id:'print',content:'Use 300 DPI.'}]);
    assert.doesNotMatch(prompt,/style-ground|统一排版|Fix page margins|Use 300 DPI|Use a larger legend|Increase font size/);
    assert.ok(prompt.includes(mixed.issue)&&prompt.includes(mixed.action));
  });
  it('guards both proposal adapters against unsolicited formatting drafts and examples',()=>{
    const declarations=[style,science],draftCriterion={...science,groundedIn:stances};
    const drafts=[
      {action:'adopt',draftCriterion:style,evidenceEpisode:current},
      {action:'revise',draftCriterion:science,targetCriterionId:style.id,evidenceEpisode:current},
      {action:'append',targetCriterionId:science.id,evidenceEpisode:legacy},
      {action:'adopt',draftCriterion,evidenceEpisode:[legacy,current]},
      {action:'append',targetCriterionId:science.id,evidenceEpisode:[legacy,current]}
    ];
    for(const result of [
      parseReviewProposals(JSON.stringify(drafts),[{text:quote}],declarations),
      parseDeltaProposals(drafts,bundle,{cards,stances})
    ]){
      assert.deepEqual(result.map(d=>d.action),['adopt','append']);
      assert.deepEqual(result[0].draftCriterion.groundedIn.map(g=>g.content),[method.content]);
      for(const d of result){
        assert.deepEqual(d.evidenceEpisode.map(e=>e.reviewComment),[mixed.issue]);
        assert.equal(d.evidenceEpisode[0].excerptVerified,true);
      }
    }
    assert.equal(draftCriterion.groundedIn.length,2);
  });
  it('filters old criteria, stances and evidence in both retrieval orders without rewriting the archive',()=>{
    const nodes=[style,science,prior,method,legacy,current];
    const edges=[
      {sourceId:'timing',targetId:'style-ground',relation:'GROUNDED_IN'},
      {sourceId:'e1',targetId:'timing',relation:'TRIGGERS_BLOCK'},
      {sourceId:'e2',targetId:'timing',relation:'SATISFIES_PASS'}
    ];
    const store={proposals:new Map(),allNodes:()=>nodes,reviewHeaders:()=>nodes.slice(0,4),
      getNode:id=>nodes.find(n=>n.id===id),edgesOf:id=>edges.filter(e=>[e.sourceId,e.targetId].includes(id))};
    const original=structuredClone(nodes);
    assert.deepEqual(activeReviewCriteria(store),[science]);
    for(const criterionFirst of [false,true]){
      const result=reviewCards(store,'time units',{reviewTopK:1,criterionFirst});
      assert.deepEqual(result.stances,[method]);
      assert.deepEqual(result.cards.map(c=>c.criterion.id),['timing']);
      assert.deepEqual(result.cards[0].missingVerdicts,['BLOCK']);
      assert.deepEqual(result.cards[0].evidence.map(e=>e.node.id),['e2']);
      assert.doesNotMatch(renderCards(result),/Increase (the legend )?font size|统一排版/);
    }
    assert.deepEqual(nodes,original);
  });
});

describe('Figure response math escapes',()=>{
  const detail='Axes $\\phi$ and $\\theta_i$. Coefficient $\\mu_i$.';
  const valid=JSON.stringify([{anchor,label,region:'Left column',role:'Geometry.',
    detail,signature:'First line\nSecond line',panels:[{label:'(a)',detail:'$\\alpha$',role:'Reference.'}],layout:null}]);
  const malformed=valid.replace('\\\\phi','\\phi').replace('\\\\theta','\theta').replace('\\\\mu','\\mu');
  async function replay(...answers){
    let calls=0;
    const result=await reviewFigures({pages,manuscript,getImage:image,callLlm:async()=>answers[calls++]});
    assert.equal(calls,answers.length);
    assert.deepEqual(result.candidates,[]);
    return result.audit;
  }
  it('prefers valid JSON, including successful retries, and leaves escapes untouched',async()=>{
    for(const answers of [[valid],[malformed,valid]]){
      const audit=await replay(...answers);
      assert.equal(audit.status,'complete');
      assert.equal(audit.pages[0].recovered,undefined);
      assert.equal(audit.observations[0].detail,detail);
      assert.equal(audit.observations[0].signature,'First line\nSecond line');
    }
  });
  it('recovers only the final answer after both attempts fail, with the actual caption binding',async()=>{
    const fence=String.fromCharCode(96).repeat(3);
    for(const raw of [malformed,fence+'json\n'+malformed+'\n'+fence]){
      const audit=await replay(malformed.replace(anchor,'p9#1'),raw);
      assert.equal(audit.status,'complete');
      assert.equal(audit.pages[0].recovered,'math-escape');
      assert.equal(audit.observations[0].detail,detail);
      assert.equal(audit.observations[0].panels[0].detail,'$\\alpha$');
      assert.equal(audit.observations[0].quote,quote);
    }
  });
  it('does not rescue truncated JSON, unsupported escapes in prose or foreign source addresses',async()=>{
    for(const raw of [malformed.slice(0,-1),malformed.replace('Geometry.','A \\malformed escape.'),malformed.replace(anchor,'p3#9')]){
      const audit=await replay(malformed,raw);
      assert.equal(audit.status,'partial');
      assert.deepEqual(audit.observations,[]);
    }
  });
});

describe('Review vector isolation',()=>{
  it('does not embed historical formatting preferences in either academic ranking mode',async()=>{
    const {MemoryEngine}=require('../src/engine');
    const nodes=[
      {id:'style',nodeType:'criterion',content:'Adjust line spacing.',status:'active'},
      {id:'e1',nodeType:'episode',content:'Confirm axis units.',reviewComment:format.action},
      {id:'e2',nodeType:'episode',content:quote,reviewComment:mixed.issue},
      {id:'science',nodeType:'criterion',content:'Check axis units.',status:'active'}
    ];
    const ids=[],store={allNodes:()=>nodes,proposals:new Map(),updateNode:id=>ids.push(id)};
    const provider={name:'offline-test',embed:async texts=>texts.map(()=>[1,0])};
    const engine=new MemoryEngine({store,provider});
    await engine.prepareReviewVectors();
    assert.deepEqual(ids,['e2','science']);
    ids.length=0;
    await engine.prepareReviewVectors({criterionFirst:true,reviewTopK:2});
    assert.deepEqual(ids,['science']);
  });
});
