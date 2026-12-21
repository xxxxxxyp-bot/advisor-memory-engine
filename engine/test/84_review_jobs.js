'use strict';
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {ReviewWorkspace}=require('../src/review_workspace');
const fs=require('node:fs');

describe('Live review jobs',()=>{
  it('uses DSH disjoint cache fields and authoritative totals, never guesses usage',async()=>{
    const {tokenTotal}=await import('../../dsh/review-jobs.mjs');
    assert.equal(tokenTotal({inputTokens:3,cacheReadTokens:10,cacheWriteTokens:2,outputTokens:6,reasoningTokens:4}),21);
    assert.equal(tokenTotal({inputTokens:3,outputTokens:6,totalTokens:20}),20);
    assert.equal(tokenTotal({prompt_tokens:5,completion_tokens:2}),7);
    assert.equal(tokenTotal({inputTokens:0}),null);
    assert.equal(tokenTotal({total_tokens:-1}),null);
    assert.equal(tokenTotal(undefined),null);
  });
  it('counts parallel streams, reasoning fallback and empty retry exactly once per attempt',async()=>{
    const {reviewJobs}=await import('../../dsh/review-jobs.mjs');
    const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
    let empty=true;
    const llm={async *stream(o){
      if(o.reasoningEffort)throw Object.assign(Error('secret'),{code:'UNSUPPORTED_REASONING_EFFORT'});
      if(empty){empty=false;yield {type:'finish',reason:{kind:'stop'}};return;}
      yield {type:'usage',usage:{inputTokens:11,cacheReadTokens:3,outputTokens:6}};
      yield {type:'text-delta',text:'[]'};
      yield {type:'finish',reason:{kind:'stop'},usage:{totalTokens:20}};
    }};
    const caller=makeIngestLlmCaller({get:()=>llm},{model:'m',provider:'p',peerModel:'',reasoningEffort:'high',taskTimeoutMs:1000},{manuscriptReview:true});
    const jobs=reviewJobs({async runAutoReview(id,{job}){
      const call=job.track(caller.forReview());
      await Promise.all(['writing-reader','independent-reader'].map(stage=>call({stage,prompt:'secret draft'})));
      return {updatedAt:2};
    }},{});
    const {job,done}=jobs.start({id:'a'});
    await done;
    const result=job.snapshot();
    assert.equal(result.state,'completed');
    assert.deepEqual([result.calls,result.finished,result.failed,result.retries,result.metered,result.tokens],[5,5,3,3,2,40]);
    assert.equal(result.stages.reading.calls+result.stages.science.calls,5);
    assert.ok(!JSON.stringify(result).includes('secret'));
    assert.equal(jobs.cancel('a',result.jobId).state,'completed');
  });
  it('cancels real workspace requests, blocks stale cancellation and keeps prior notes intact',async()=>{
    const {viewerRoutes}=await import('../../dsh/viewer-routes.mjs');
    const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
    const dir=tmpDir('cancel'),ws=ReviewWorkspace.open(dir,{seed:true});
    const paper=ws.ensureSeeded().find(p=>p.status==='waiting_for_check');
    const before=fs.readFileSync(ws.file);
    const signals=[];
    let wake;
    const started=new Promise(resolve=>{wake=resolve;});
    const llm={async *stream({signal}){
      signals.push(signal);wake();
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      yield {type:'text-delta',text:'[]'};
    }};
    const callLlm=makeIngestLlmCaller({get:()=>llm},{provider:'test',model:'model',peerModel:'',taskTimeoutMs:30000,writingReview:false},{manuscriptReview:true});
    const routes=viewerRoutes({dir,allNodes:()=>[],proposals:new Map()},{},undefined,{ws,callLlm});
    async function call(endpoint,body,code=200,site='same-origin'){
      const url='/advisor-memory/'+endpoint;
      const req=Object.assign(Readable.from(body?[JSON.stringify(body)]:[]),{url,method:body?'POST':'GET',headers:{'content-type':'application/json','sec-fetch-site':site}});
      const res={statusCode:200,setHeader(){},end(raw){this.body=JSON.parse(raw);}};
      await routes.find(r=>r.path===url.split('?')[0]).handler(req,res);
      assert.equal(res.statusCode,code);
      return res.body;
    }
    const id=paper.id,args={id,baseUpdatedAt:paper.updatedAt,force:true};
    try{
      const {jobId}=await call('paper/review-start',args);
      await started;
      const status=await call('paper/review-status?id='+id+'&jobId='+jobId);
      assert.ok(status.calls>0&&status.active.length);
      assert.equal((await call('papers?id='+id)).reviewJob.jobId,jobId);
      await call('paper/review-start',args,400);
      await call('paper/review-cancel',{id,jobId},403,'cross-site');
      assert.equal((await call('paper/review-cancel',{id,jobId})).state,'cancelled');
      assert.ok(signals.every(s=>s.aborted));
      const next=await call('paper/review-start',args);
      await call('paper/review-cancel',{id,jobId},400);
      assert.notEqual(next.jobId,jobId);
      await call('paper/review-cancel',{id,jobId:next.jobId});
      await new Promise(r=>setImmediate(r));
      assert.deepEqual(fs.readFileSync(ws.file),before);
    }finally{routes.dispose();}
  });
  it('renders real partial usage, retries and elapsed time without invented progress',async()=>{
    const {jobSummary}=await import('../../viewer/pdf-review.js');
    const s=jobSummary({elapsedMs:3678000,state:'running',active:['science','figures'],calls:4,finished:3,failed:1,tokens:2405,metered:2,retries:1,lastRetry:{reason:'length'}});
    assert.match(s.title,/Scientific questions.*Figures/);
    assert.match(s.stats,/01:01:18.*4 model calls.*2,405 tokens.*2\/4 reported/);
    assert.match(s.hint,/truncated/);
    assert.match(jobSummary({state:'cancelled',calls:1,elapsedMs:0,finished:1,metered:0}).stats,/unavailable/);
  });
});

describe('Review isolation',()=>{
  it('returns a safe error without exposing a manuscript or model output and clears jobs on disposal',async()=>{
    const {reviewJobs}=await import('../../dsh/review-jobs.mjs');
    const jobs=reviewJobs({async runAutoReview(){throw Error('private manuscript');}},{});
    const {job,done}=jobs.start({id:'a'});
    await assert.rejects(done);
    assert.equal(job.snapshot().state,'failed');
    assert.equal(job.snapshot().error,'request');
    assert.ok(!JSON.stringify(job.snapshot()).includes('private'));
    jobs.close();
    assert.equal(jobs.latest('a'),undefined);
  });
  it('does not mix simultaneous reviews and stops a non-cooperating adapter',async()=>{
    const {reviewJobs}=await import('../../dsh/review-jobs.mjs');
    const {makeIngestLlmCaller}=await import('../../dsh/host.mjs');
    const llm={async *stream({messages}){
      if(messages[0].content[0].text==='a')await new Promise(()=>{});
      yield {type:'usage',data:{inputTokens:14,outputTokens:8}};
      yield {type:'text-delta',text:'[]'};
      yield {type:'finish',reason:{kind:'stop'}};
    }};
    const caller=makeIngestLlmCaller({get:()=>llm},{model:'m',provider:'p',peerModel:''},{manuscriptReview:true});
    const jobs=reviewJobs({async runAutoReview(id,{job}){
      await job.track(caller.forReview())({prompt:id});
      job.signal.throwIfAborted();
      return {updatedAt:4};
    }},{});
    const a=jobs.start({id:'a'}),b=jobs.start({id:'b'});
    await b.done;
    assert.equal(b.job.snapshot().tokens,22);
    assert.equal(a.job.snapshot().tokens,0);
    assert.equal(a.job.snapshot().state,'running');
    jobs.cancel('a',a.job.data.jobId);
    await assert.rejects(a.done);
    assert.equal(b.job.snapshot().state,'completed');
  });
  it('removes archived manuscripts from the queue without deleting annotations',async()=>{
    const {viewerRoutes}=await import('../../dsh/viewer-routes.mjs');
    const dir=tmpDir('archive'),ws=ReviewWorkspace.open(dir,{seed:true});
    const paper=ws.ensureSeeded().find(p=>p.status==='waiting_for_check');
    const archived=ws.update(paper.id,p=>{p.archivedAt=1234;});
    const routes=viewerRoutes({dir},{},undefined,{ws});
    let list;
    await routes.find(r=>r.path.endsWith('/papers')).handler({method:'GET',headers:{},url:'/advisor-memory/papers'},
      {setHeader(){},end(data){list=JSON.parse(data);}});
    assert.ok(list.length&&!list.some(p=>p.id===paper.id));
    assert.deepEqual(ws.get(paper.id).annotations,paper.annotations);
    await assert.rejects(ws.runAutoReview(paper.id,{force:true,baseUpdatedAt:archived.updatedAt}),/archived/);
    routes.dispose();
  });
});
