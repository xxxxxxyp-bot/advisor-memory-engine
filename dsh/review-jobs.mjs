import focus from '../engine/src/review_focus.js';
import {randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';

// Per-paper runs live only in the owning Cordis scope. Never retain prompts,
// images, raw errors or responses. Parallel calls inherit their own stage.
const context = new AsyncLocalStorage();
export function currentReview(){return context.getStore();}
export function tokenTotal(u) {
  const valid=n=>Number.isSafeInteger(n)&&n>=0;
  const total=u?.totalTokens??u?.total_tokens;
  if(valid(total))return total;
  // DSH inputTokens excludes cache hits and cache writes. OpenAI prompt_tokens
  // already includes them. Reasoning is included in the output.
  const fields=u?.inputTokens!==undefined ?
    [u.inputTokens,u.outputTokens,u.cacheReadTokens??0,u.cacheWriteTokens??0] :
    [u?.prompt_tokens??u?.promptTokens,u?.completion_tokens??u?.completionTokens];
  return fields.every(valid)?fields.reduce((a,b)=>a+b,0):null;
}
function group(stage=''){
  if(/^writing-(first-read|outline|reader)/.test(stage))return 'reading';
  if(/^writing-/.test(stage))return 'writing';
  if(/^(visual|plot|figure|recheck-figures)/.test(stage))return 'figures';
  if(/^mentor-/.test(stage))return 'memory';
  if(/^revision-/.test(stage))return 'benefit';
  if(/^(independent-|inquiry-(mechanism|alternative|structure)|science-|discovery)/.test(stage))return 'science';
  if(/^peer-/.test(stage))return 'peer';
  return 'evidence';
}
function safeFailure(e){
  const s=String(e?.code||e?.message);
  if(s==='PEER_MODEL_UNAVAILABLE')return 'peer';
  if(s==='PEER_IMAGE_UNAVAILABLE')return 'peerImage';
  if(/timeout|timed out/i.test(s))return 'timeout';
  if(/length|max-tokens/i.test(s))return 'length';
  if(/changed|revision|finalized|already reviewed/i.test(s))return 'changed';
  if(/incomplete|empty_response|invalid json/i.test(s))return 'incomplete';
  return 'request';
}
class ReviewJob {
  controller=new AbortController();
  signal=this.controller.signal;
  active=new Map();
  data={jobId:randomUUID(),state:'running',startedAt:Date.now(),phase:'prepare',
    calls:0,finished:0,failed:0,tokens:0,metered:0,retries:0,stages:{}};
  constructor(id){this.data.id=id;}
  phase(name){this.signal.throwIfAborted();this.data.phase=name;}
  track(caller){
    if(!caller)return caller;
    const call=async request=>{
      this.signal.throwIfAborted();
      const stage=group(request.stage);
      this.phase(stage);
      return context.run({job:this,stage},()=>caller(request));
    };
    // Keep non-enumerable model getters and the original capability flags.
    Object.setPrototypeOf(call,caller);
    call.onRetry=(reason)=>this.retry(reason);
    return call;
  }
  retry(reason){
    this.signal.throwIfAborted();
    this.data.retries++;
    this.data.lastRetry={reason,at:Date.now()};
  }
  attempt(stage){
    this.signal.throwIfAborted();
    const d=this.data;
    const row=d.stages[stage]??={calls:0,finished:0,failed:0};
    const id=++d.calls;
    row.calls++;
    this.active.set(id,stage);
    let usage=null;
    return {
      report:u=>{usage=tokenTotal(u)??usage;},
      finish:ok=>{
        if(!this.active.delete(id)||d.state!=='running')return;
        d.finished++;row.finished++;
        if(!ok){d.failed++;row.failed++;}
        if(usage!==null){d.metered++;d.tokens+=usage;}
      }
    };
  }
  snapshot(){
    const d=this.data;
    return {...d,elapsedMs:Math.max(0,(d.endedAt??Date.now())-d.startedAt),
      active:[...new Set(this.active.values())]};
  }
  end(state,error){
    if(this.data.state!=='running')return;
    this.data.state=state;
    this.data.endedAt=Date.now();
    if(error)this.data.error=safeFailure(error);
    this.active.clear();
    this.controller.abort(Error('Review stopped'));
  }
}

export function reviewJobs(ws,options) {
  const jobs=new Map();
  function start(a){
    if(typeof a.id!=='string'||!a.id)throw Error('Paper required');
    if(jobs.get(a.id)?.data.state==='running')throw Error('Review already running');
    const reviewFocus=focus.validateFocus(a.reviewFocus===undefined?0:a.reviewFocus);
    const job=new ReviewJob(a.id);
    job.data.reviewFocus=reviewFocus;
    jobs.set(a.id,job);
    const done=Promise.resolve().then(()=>ws.runAutoReview(a.id,{...options,job,reviewFocus,
      force:Boolean(a.force),baseUpdatedAt:a.baseUpdatedAt})).then(p=>{
      job.signal.throwIfAborted();
      job.data.updatedAt=p.updatedAt;
      job.end('completed');
      return p;
    }).catch(e=>{job.end('failed',e);throw e;});
    // A disconnected viewer can reattach. The legacy endpoint awaits done.
    done.catch(()=>{});
    return {job,done};
  }
  function get(id,jobId){
    const job=jobs.get(id);
    if(!job||jobId!==job.data.jobId)throw Error('Review no longer available. Reload this paper.');
    return job;
  }
  return {
    start,
    status:(id,jobId)=>get(id,jobId).snapshot(),
    latest:id=>jobs.get(id)?.snapshot(),
    cancel(id,jobId){
      const job=get(id,jobId);
      job.end('cancelled');
      return job.snapshot();
    },
    close(){for(const job of jobs.values())job.end('cancelled');jobs.clear();}
  };
}
