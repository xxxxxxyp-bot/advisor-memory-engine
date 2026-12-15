'use strict';
const assert=require('node:assert/strict');
const {inspectPages}=require('../src/visual_review');
const {reviewManuscript}=require('../src/global_review');
const {ReviewWorkspace}=require('../src/review_workspace');
const {Store}=require('../src/store');
const fs=require('node:fs'),path=require('node:path');
const pages=[{pageNumber:1,textBlocks:[{text:'Figure 1. Calibration residuals.',x:.1,y:.22,w:.6,h:.2}]},
  {pageNumber:2,textBlocks:[{text:'Appendix. The test description.'}]}];
const obs={kind:'chart',label:'Figure 1',region:'left',detail:'Visible scatter below the printed maximum.'};
const image=async page=>({data:'pixels'+page,mimeType:'image/png',page});
const issue={type:'new',visualId:'v1-0',anchor:'p1#0',quote:'Calibration residuals',issue:'Possibly different aggregate',
  action:'Explain the plotted population.',impact:'May reflect aggregation.',category:'quantitative'};
function reviewer({lead=issue,verdict='supported',available='unknown',omit=false}={}){
  return async({prompt,images,stage})=>{
    if(stage==='visual-read') {
      assert.equal(images.length,1);
      assert.ok(!prompt.includes('Calibration residuals'));
      return JSON.stringify(images[0].page===1?[obs]:[]);
    }
    if(stage==='visual-recheck'){
      assert.equal(images[0].data,'pixels1');
      return JSON.stringify([{id:1,status:verdict,detail:'Data points confirmed visually.'}]);
    }
    const input=JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
    assert.ok(input.manuscript['p2#0'].includes('Appendix'));
    if(input.observations)return JSON.stringify([lead]);
    if(input.requests){
      assert.equal(input.requests[0].visualEvidence.detail,'Data points confirmed visually.');
      return JSON.stringify([{id:0,status:'missing',answer:'Population unclear.',availability:available,
        gap:'Sample count',impact:'Comparison incomplete.',residual:lead.action,ref:'p1#0',quote:omit?'Invented text':'Calibration residuals'}]);
    }
    return '[]';
  };
}

describe('Multimodal paper review',()=>{
  it('reads the pixels blind, then requires a second look and full-paper answer before pinning a new issue',async()=>{
    const result=await reviewManuscript(pages,[],reviewer(),{},[],image);
    const {vision,visualReview}=result.coverage;
    assert.equal(visualReview,true);
    assert.deepEqual(vision.pages.map(p=>p.status),['reviewed','empty']);
    assert.deepEqual(vision.warnings,[]);
    assert.equal(result.hits[0].visualEvidence[0].page,1);
    assert.equal(result.hits[0].comment,issue.action);
    assert.equal(result.coverage.decisions[0].source,'visual');
    assert.ok(!JSON.stringify(result).includes('pixels1'));
  });
  it('rejects an invented region ID, quote, cross-page claim, contradictory image or already answered request',async()=>{
    const cases=[{lead:{...issue,visualId:'v1-9'}},{lead:{...issue,quote:'Invented'}},
      {lead:{...issue,anchor:'p2#0',quote:'Appendix'}},{verdict:'uncertain'},{verdict:'answered'},{available:'known'}];
    for(const c of cases)assert.equal((await reviewManuscript(pages,[],reviewer(c),{},[],image)).hits.length,0);
  });
  it('preserves all observations when a page includes a labeled algorithm alongside a figure',async()=>{
    let calls=0;
    const result=await inspectPages(pages.slice(0,1),async()=>{
      calls++;
      return JSON.stringify([obs,{kind:'algorithm',label:'Algorithm 1',region:'bottom',detail:'Pseudocode.'}]);
    },image);
    assert.equal(calls,1);
    assert.deepEqual(result.pages[0].observations.map(o=>o.kind),['chart','algorithm']);
  });
  it('leaves an auditable gap for failed pages and does not store image or provider error payloads',async()=>{
    const vision=await inspectPages(pages,async({images})=>{
      if(images[0].page===2)throw Object.assign(Error('private PDF bytes'),{code:'VISUAL_REVIEW_TIMEOUT'});
      return JSON.stringify([obs]);
    },image);
    assert.equal(vision.pages[1].status,'failed');
    assert.equal(vision.pages[1].error,'timeout');
    assert.ok(!JSON.stringify(vision).includes('private'));
    assert.equal(vision.pages[0].observations[0].id,'v1-0');
  });
  it('retries invalid JSON with the same image and marks a text-only route as not visually reviewed',async()=>{
    let calls=0;
    const vision=await inspectPages(pages.slice(0,1),async({images})=>{
      assert.equal(images[0].data,'pixels1');return (++calls===1?'bad':'[]');
    },image);
    assert.equal(calls,2);assert.equal(vision.pages[0].status,'empty');
    const result=await reviewManuscript(pages,[],async({images})=>{
      if(images.length)throw Object.assign(Error('no'),{code:'UNSUPPORTED_CONTENT'});
      return '[]';
    },{},[],image);
    assert.equal(result.coverage.visualReview,false);
    assert.equal(result.coverage.vision.pages[0].error,'unsupported');
  });
  it('keeps independently computed findings and flags possible visual answers for human verification',async()=>{
    const page={pageNumber:1,textBlocks:[{text:'Funding To be confirmed by the authors.'}]};
    const {hits,coverage}=await reviewManuscript([page],[],async({stage,prompt})=>{
      if(stage==='visual-read')return JSON.stringify([obs]);
      if(stage==='visual-recheck')return '[{"id":1,"status":"answered","detail":"Possible disclosure in a figure."}]';
      if(prompt.startsWith('Compare the page'))return '[{"type":"link","existingId":0,"visualId":"v1-0","reason":"Funding","relation":"answers"}]';
      return '[]';
    },{},[],image);
    assert.equal(hits[0].category,'submission');
    assert.equal(hits[0].visualConflict,true);
    assert.ok(coverage.vision.warnings.length);
  });
  it('keeps the workspace review text-only on opt-out and persists actual page evidence on opt-in',async()=>{
    const dir=tmpDir('visual-ws');
    try{
      const ws=ReviewWorkspace.open(dir),store=Store.open(dir);
      ws.ensureSeeded();
      const {execFileSync}=require('node:child_process');
      const env=require('../src/python_env');
      const pdf=execFileSync(env.findWorkingPython().executable,['-c',`import pymupdf as pdf,sys
d=pdf.open()
p=d.new_page()
p.insert_text((60,80),"Figure 1. Calibration residuals.")
p.draw_circle((130,130),8,color=(1,0,0))
sys.stdout.buffer.write(d.tobytes())`],{env:env.extendedEnv()});
      const paper=await ws.importPdf({buffer:pdf});
      const disabled=async({images})=>{assert.ok(!images.length);return '[]';};
      disabled.visualReview=false;
      const pure=await ws.runAutoReview(paper.id,{store,callLlm:disabled});
      assert.equal(pure.reviewCoverage.visualReview,false);
      const callLlm=async({images,stage,prompt})=>{
        if(stage==='visual-read') {
          const bytes=Buffer.from(images[0].data,'base64');
          assert.equal(bytes.toString('ascii',1,4),'PNG');
          return JSON.stringify([obs]);
        }
        if(stage==='visual-recheck')return '[{"id":1,"status":"supported","detail":"Scatter."}]';
        if(prompt.startsWith('Compare the page'))return JSON.stringify([issue]);
        if(prompt.startsWith('Answer each'))return JSON.stringify([{id:0,status:'missing',answer:'Unknown',availability:'unknown',
          gap:'Missing',impact:'Ambiguous',residual:issue.action,ref:'p1#0',quote:issue.quote}]);
        return '[]';
      };
      callLlm.model='mock-vision';
      const result=await ws.runAutoReview(paper.id,{force:true,store,callLlm});
      assert.equal(result.reviewCoverage.vision.model,'mock-vision');
      assert.equal(ws.get(paper.id).annotations[0].visualEvidence[0].page,1);
      assert.ok(!fs.readFileSync(path.join(dir,'workspace','papers.json'),'utf8').includes('iVBOR'));
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
  });
});

describe('Visual and text integration edge cases',()=>{
  it('recovers a unique caption on the observed page without quoting visual estimates as text',async()=>{
    const lead={...issue,anchor:'Fig. 1 Calibration residuals',quote:'An estimated maximum from the plot'};
    const result=await reviewManuscript(pages,[],reviewer({lead}),{},[],image);
    assert.equal(result.coverage.vision.links[0].captionRecovered,'p1#0');
    assert.equal(result.hits[0].quote,pages[0].textBlocks[0].text);
    const duplicate=structuredClone(pages);
    duplicate[0].textBlocks.push({text:'Fig. 1 also shows another distribution.'});
    for(const [source,anchor] of [[duplicate,lead.anchor],[pages,'Fig. 11 Calibration'],[pages,'Table 1']]) {
      const rejected=await reviewManuscript(source,[],reviewer({lead:{...lead,anchor}}),{},[],image);
      assert.equal(rejected.hits.length,0);
    }
  });
  it('resolves an answered partial before requiring a residual, validates actual missing answers',async()=>{
    const {auditWholeComments}=require('../src/global_review');
    const review=answer=>auditWholeComments(async()=>[answer],{'p1#0':'The sample size is 25.'},[{id:0}]);
    const answer={id:0,ref:'p1#0',quote:'sample size is 25',status:'partial',availability:'known',answer:'25',residual:'',impact:''};
    assert.equal((await review(answer)).get(0).status,'answered');
    const missing={...answer,status:'missing',availability:'missing'};
    await assert.rejects(review(missing),/Incomplete whole-comment/);
    const response=await review({...missing,gap:'No split',impact:'Reproduction',residual:'Explain the split.'});
    assert.equal(response.get(0).availability,'unknown');
    assert.equal(response.get(0).verified,true);
  });
  it('does not promote approximate plot discrepancies even if a second model reading agrees',async()=>{
    const lead={...issue,issue:'The trace appears to reach 85%, inconsistent with the table.'};
    const {hits,coverage}=await reviewManuscript(pages,[],reviewer({lead}),{},[],image);
    assert.equal(hits.length,0);
    assert.equal(coverage.decisions[0].status,'unverified');
    assert.match(coverage.decisions[0].reason,/axis scale/);
  });
  it('records an interrupted stream without accepting its output',async()=>{
    const vision=await inspectPages(pages,async()=>{throw Object.assign(Error('private'),{code:'VISUAL_STREAM_INCOMPLETE'});},image);
    assert.equal(vision.pages[0].error,'incomplete response');
    assert.equal(vision.pages[0].status,'failed');
  });
});
