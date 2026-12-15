'use strict';
const assert=require('node:assert/strict');
const {reviewManuscript,auditWholeComments}=require('../src/global_review');
const {explicitAnswer,splitRequests}=require('../src/review_requests');
const makePages=(...texts)=>texts.map((text,i)=>({pageNumber:i+1,textBlocks:[{text}]}));
const data=prompt=>JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
const keep=(id,anchor,quote,action)=>({id,anchor,quote,action,status:'keep',refs:[anchor],counter:null,
  reason:'The procedure is unreported.',gap:'Unknown procedure.',consequence:'The comparison is ambiguous.'});
const answer=(request,patch={})=>({id:request.id,status:'missing',availability:'unknown',answer:'No details given.',
  residual:request.request,gap:'Unknown procedure',impact:'Cannot reproduce the controller.',ref:'p1#0',quote:'The controller',...patch});
const edit=d=>({id:d.id,edits:d.sentences.filter(s=>s.role==='action').map(s=>({index:s.index,text:s.text,refs:[d.anchor]}))});
const record='For the temperature predictor, 3,200 samples came from one record. The RMSE was 0.218 K.';
const cache='All models shared an input cache lasting 0.4 s at a refresh rate of 25 Hz.';
const rubric=['old','current'].map(id=>({criterion:{id,content:'Rubric '+id,severity:id==='old'?'SHOULD_RAISE':'MUST_BLOCK'},
  evidence:[{relation:'SATISFIES_PASS',node:{nodeType:'episode',manuscriptExcerpt:'Historical case',reviewComment:'Sufficient.'}}]}));

describe('Full manuscript regression',()=>{
  it('splits bundled revision requests, suppresses an explicit answer even if the reviewer marks it unknown and keeps only the ablation gap',async()=>{
    const text='State the number of records contributing the 3,200 sample times and clarify whether the 0.218 K RMSE is a within-record statistic.';
    const actions=splitRequests(text).concat('Confirm that the 400 ms cache was shared across methods.','Specify which projection was disabled.');
    assert.equal(actions.length,4);
    const manuscript={'p1#0':'The controller','p4#11':record,'p5#1':cache};
    const list=actions.map((request,id)=>({id,request,passages:manuscript}));
    const result=await auditWholeComments(async()=>list.map(r=>answer(r)),manuscript,list);
    assert.deepEqual([...result.values()].map(a=>a.status),['answered','answered','answered','missing']);
    assert.equal(result.get(0).ref,'p4#11');
    assert.equal(result.get(2).ref,'p5#1');
    assert.equal(result.get(3).residual,actions[3]);
  });
  it('does not transfer a known count between experiments or dismiss a different quantity',()=>{
    const manuscript={'p1#0':record,'p2#0':cache};
    for (const q of ['Report how many records produced the 8,000 samples.','Explain the training split within one record.',
      'Report the measured latency of the 0.4 s cache.','Specify the number of records in training.'])
      assert.equal(explicitAnswer(q,manuscript,[]),undefined);
  });
  it('keeps contradicted passages despite a known answer, with both quotes checked',async()=>{
    const request={id:2,request:'State how many records yielded 3,200 samples.'};
    const paper={'p1#0':record,'p2#0':'The 3,200 samples were pooled across four records.'};
    const reply=answer(request,{quote:'from one record',availability:'known',conflict:{ref:'p2#0',quote:'across four records'}});
    const result=await auditWholeComments(async()=>[reply],paper,[request]);
    assert.equal(result.get(2).status,'missing');
  });
  it('checks each edit, keeps the mentor cases and reassigns rule and severity only on the surviving request',async()=>{
    const result=await reviewManuscript(makePages('The controller was tested.',record),rubric,async({prompt})=>{
      const input=data(prompt);
      assert.deepEqual(input.mentor,['Prefer a supported pass.']);
      if(prompt.startsWith('Read'))return '[{"criterionId":"old","anchor":"p1#0"}]';
      if(prompt.startsWith('Adjudicate'))return JSON.stringify([keep(0,'p1#0','The controller','Report record count and the control law.')]);
      assert.ok(input.rules[0].cases.some(c=>c.comment==='Sufficient.'));
      if(prompt.startsWith('Edit'))return JSON.stringify([{id:0,edits:[
        {index:2,refs:['p2#0'],text:'State how many records yielded 3,200 samples.'},
        {index:2,refs:['p1#0'],text:'Specify the control law.'}
      ]}]);
      assert.equal(input.requests.length,2);
      return JSON.stringify(input.requests.map(r=>answer(r,{criterionId:'current',category:'reproducibility',severity:'MUST_BLOCK',
        blockingReason:'Unknown controller changes the primary result.'})));
    },{},[{content:'Prefer a supported pass.'}]);
    const [hit]=result.hits;
    assert.equal(hit.comment,'Specify the control law.');
    assert.equal(hit.severity,'MUST_BLOCK');
    assert.equal(hit.rule.id,'current');
    assert.equal(hit.rationale,'Cannot reproduce the controller.');
    assert.equal(result.coverage.decisions[0].answerAudit.length,2);
  });
  it('relocates the primary quote and clears a stale criterion after editing',async()=>{
    const result=await reviewManuscript(makePages('The controller was tested.','Appendix'),rubric,async({prompt})=>{
      const input=data(prompt);
      if(input.drafts)return JSON.stringify(input.drafts.map(edit));
      if(input.requests)return JSON.stringify(input.requests.map(r=>answer(r,{criterionId:null,category:'writing',severity:'MUST_BLOCK'})));
      if(input.candidates)return JSON.stringify([keep(0,'p2#0','The controller','Define the abbreviation.')]);
      return '[{"criterionId":"old"}]';
    });
    assert.equal(result.hits[0].rule,undefined);
    assert.equal(result.hits[0].page,1);
    assert.equal(result.hits[0].severity,'TIER2_RADAR');
    assert.equal(result.coverage.decisions[0].movedFrom,'p2#0');
  });
  it('lets a merged child survive a failed parent only after its own full verification',async()=>{
    const result=await reviewManuscript(makePages('The controller was tested.'),[],async({prompt})=>{
      const input=data(prompt);
      if(input.drafts)return JSON.stringify(input.drafts.map(edit));
      if(input.requests)return JSON.stringify(input.requests.map(r=>answer(r)));
      if(input.retryIds){
        assert.deepEqual(input.retryIds,[0,1]);
        return JSON.stringify([keep(1,'p1#0','The controller','Define the controller.')]);
      }
      if(input.invalid)return '[]';
      if(input.candidates)return JSON.stringify([keep(0,'p1#0','Untraceable','State gains.'),
        {id:1,status:'merge',targetId:0,refs:['p1#0'],reason:'Same issue.'}]);
      return '[{"issue":"gains"},{"issue":"controller"}]';
    });
    assert.equal(result.hits.length,1);
    assert.deepEqual(result.coverage.unverifiedCandidates,[0]);
    assert.equal(result.coverage.decisions[1].previous.status,'merge');
    assert.equal(result.coverage.decisions[1].answerAudit[0].verified,true);
  });
  it('resubmits the complete paper on provider length termination without losing candidate IDs',async()=>{
    const calls=[];
    const result=await reviewManuscript(makePages('The controller','Full appendix'),[],async({prompt})=>{
      const {manuscript,candidates}=data(prompt);
      assert.equal(manuscript['p2#0'],'Full appendix');
      if(!candidates)return '[{},{},{}]';
      calls.push(candidates.map(d=>d.id));
      if(candidates.length>1)throw Object.assign(Error('Incomplete'),{code:'max-tokens'});
      return JSON.stringify(candidates.map(({id})=>({id,status:'drop',reason:'Answered.'})));
    });
    assert.deepEqual(calls,[[0,1,2],[0,1],[0],[1],[2]]);
    assert.equal(result.coverage.decisions.length,3);
  });
  it('preserves independent scientific discovery and submission checks when the first reader is silent',async()=>{
    const result=await reviewManuscript(makePages('The controller','Funding To be confirmed by the authors.'),[],async({prompt})=>{
      const input=data(prompt);
      if(prompt.startsWith('Independently'))return '[{"anchor":"p1#0","issue":"controller detail"}]';
      if(input.candidates)return JSON.stringify([keep(0,'p1#0','The controller','Define the controller.')]);
      if(input.drafts)return JSON.stringify(input.drafts.map(edit));
      if(input.requests)return JSON.stringify(input.requests.map(r=>answer(r)));
      return '[]';
    },{pageText:{1:'The controller'}});
    assert.deepEqual(result.hits.map(h=>h.category),['science','submission']);
    assert.equal(result.hits[1].severity,'TIER2_RADAR');
  });
});

describe('Cross-section editorial review',()=>{
  it('does not interpret a known record count as proof that sample windows overlap or are independent',()=>{
    const q='State whether the 3,200 target times are independent or overlapping windows from a single record.';
    assert.equal(explicitAnswer(q,{'p4#11':record},['p4#11']),undefined);
    const conditional='If the conditions were paired, report the paired differences.';
    assert.deepEqual(splitRequests(conditional),[conditional]);
  });
  it('issues a separate method check, retries missing IDs and audits a surviving lead against the full text',async()=>{
    const paper=makePages('Median relative error was 24%.','We used a greater loss weight on rotation.');
    const calls=[];
    const result=await reviewManuscript(paper,[],async({prompt})=>{
      const {opinions,requests,manuscript}=data(prompt);
      if(prompt.startsWith('Check only')) return JSON.stringify(opinions.map(o=>({id:o.id,keep:[0],reason:'Method detail outstanding.'})));
      if(opinions) {
        calls.push(opinions.map(o=>o.id));
        if(opinions.length===2)return '[{"id":1,"status":"drop","answer":"Weights in the appendix."}]';
        return JSON.stringify([{id:0,status:'keep',availability:'unknown',answer:'A percentage is given.',
          ref:'p1#0',quote:'relative error',action:'Define the denominator.',impact:'The reported fraction is ambiguous.',category:'quantitative'}]);
      }
      if(requests){
        assert.equal(manuscript['p2#0'],paper[1].textBlocks[0].text);
        return JSON.stringify(requests.map(r=>answer(r,{ref:'p1#0',quote:'relative error',category:'quantitative'})));
      }
      return '[]';
    },{pageText:{1:paper[0].textBlocks[0].text,2:paper[1].textBlocks[0].text}});
    assert.deepEqual(calls,[[0,1],[0]]);
    assert.equal(result.hits.length,1);
    assert.equal(result.hits[0].category,'quantitative');
    assert.equal(result.hits[0].comment,'Define the denominator.');
    assert.equal(result.coverage.decisions[0].answerAudit[0].verified,true);
  });
  it('does not publish a missing implementation claim on an unreadable page or fabricated evidence',async()=>{
    const page=makePages('Median relative error was 24%.');
    const review=pages=>reviewManuscript(pages,[],async({prompt})=>{
      const {opinions}=data(prompt);
      return opinions?JSON.stringify([{id:0,status:'keep',availability:'unknown',answer:'A percentage is given.',
        ref:'p1#0',quote:'Missing source',action:'Define the denominator.',impact:'The fraction is ambiguous.'}]):'[]';
    },{pageText:{1:'Median relative error was 24%.'}});
    await assert.rejects(review(page),/verifiable/);
    assert.equal((await review([...page,{pageNumber:2,textBlocks:[]}])).hits.length,0);
  });
});

describe('Final scope and grading',()=>{
  it('only removes clauses, refuses a stale rubric without exact evidence and preserves an explicit secondary grade',async()=>{
    const {verifyFinalScope}=require('../src/review_editor');
    const accepted=new Map([[4,{rule:{id:'prior'},severity:'SHOULD_RAISE',category:'science',refs:['p1#0'],
      comment:'Give the calibration procedure. Confirm the camera is for evaluation only.'}]]);
    const records=new Map([[4,{criterionId:'prior'}]]);
    await verifyFinalScope({ask:async(_,input)=>{
      assert.deepEqual(input.opinions[0].clauses.map(c=>c.index),[0,1]);
      return [{id:4,keep:[0],criterionId:'prior',proof:{ref:'p1#0',quote:'invented'},reason:'The camera role is known.',
        action:'Do not append this.',impact:'The estimator cannot be replicated.',severity:'TIER2_RADAR'}];
    },accepted,records,manuscript:{'p1#0':'The reference camera is for evaluation only.'},rules:[],locate:()=>null});
    assert.equal(accepted.get(4).comment,'Give the calibration procedure.');
    assert.equal(accepted.get(4).rule,undefined);
    assert.equal(records.get(4).criterionId,undefined);
    assert.equal(accepted.get(4).severity,'TIER2_RADAR');
  });
});

describe('Descriptive within-record estimates',()=>{
  it('retains window spacing without requesting an effective record count or assuming an inferential result',()=>{
    const {withinRecordScope}=require('../src/review_requests');
    const q='State whether the target times are independent samples or overlapping windows from the single record. State the effective number of independent evaluation units.';
    assert.equal(withinRecordScope(q,record).severity,'TIER2_RADAR');
    assert.match(withinRecordScope(q,record).comment,/spaced/);
    assert.doesNotMatch(withinRecordScope(q,record).comment,/number|independent/);
    assert.equal(withinRecordScope(q,record+' We report population confidence intervals.'),undefined);
    assert.equal(withinRecordScope(q,record.replace('one record','multiple records')),undefined);
  });
});

describe('Exported manuscript evidence',()=>{
  it('keeps both lines of a quote, with separate notes for coincident pins near the bottom',()=>{
    const fs=require('node:fs'), path=require('node:path');
    const {execFileSync}=require('node:child_process');
    const env=require('../src/python_env');
    const python=env.findWorkingPython().executable;
    const dir=tmpDir('evidence-pdf');
    const run=args=>execFileSync(python,args,{cwd:dir,encoding:'utf8',env:env.extendedEnv(),timeout:15000});
    try {
      run(['-c',`import pymupdf as pdf
doc=pdf.open()
page=doc.new_page()
page.insert_text((70,80),"The data were collected\\nfrom one record.")
doc.save('paper.pdf')`]);
      const annotations=['Review A','Review B'].map(text=>({source:'manual',status:'saved',page:1,x:.9,y:.96,text,excerpt:'The data were collected from one record.'}));
      fs.writeFileSync(path.join(dir,'spec.json'),JSON.stringify({annotations}));
      run([path.resolve(__dirname,'../src/workspace_pdf.py'),'--export','paper.pdf','spec.json','out.pdf']);
      const result=JSON.parse(run(['-c',`import pymupdf as pdf, json
doc=pdf.open("out.pdf")
page=doc[0]
print(json.dumps([[a.type[1],a.rect.y0,len(a.vertices or [])] for a in page.annots()]))`]));
      const notes=result.filter(a=>a[0]==='Text');
      assert.equal(notes.length,2);
      assert.notEqual(notes[0][1],notes[1][1]);
      assert.deepEqual(result.filter(a=>a[0]==='Highlight').map(a=>a[2]),[8]);
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
  });
});
