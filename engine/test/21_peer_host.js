'use strict';
const assert = require('node:assert/strict');
const deepseek = 'deepseek-v4.1-flash-1017';
const qwen = 'qwen3.8-flash';
const request = {peer:true, stage:'verify', prompt:'Unpublished manuscript'};
const image = {mimeType:'image/png', data:'iVBORw0KGgo=', page:4};

async function caller(settings, llm, {attachments, manuscriptReview=true, primary=deepseek}={}) {
  const {makeIngestLlmCaller} = await import('../../dsh/host.mjs');
  const {resolveConfig} = await import('../../dsh/config.mjs');
  const agentDefaultModel = {currentSelection:()=>({model:primary, provider:'local', sessionHint:'primary only'})};
  const ctx = {get:name=>({llm, attachments, agentDefaultModel})[name]};
  return makeIngestLlmCaller(ctx, resolveConfig(settings), {manuscriptReview});
}

async function* complete(options) {
  yield {type:'text-delta', text:options.model};
  yield {type:'finish', reason:{kind:'stop'}};
}

describe('DSH independent manuscript verifier', () => {
  it('auto-pairs in both directions on the same provider without sharing primary selection metadata', async () => {
    for (const [primary, peer] of [[deepseek,qwen],[qwen,deepseek]]) {
      const llm = {stream:complete, async prepareCall(config) {
        assert.deepEqual(config,{model:peer, provider:'local', reasoningEffort:'off'});
        return {config, stream:complete};
      }};
      const call = await caller({},llm,{primary});
      assert.equal(call.model,primary);
      assert.equal(call.peerModel,peer);
      assert.equal(await call({prompt:'read'}),primary);
      assert.equal(await call(request),peer);
    }
  });

  it('does not auto-pair unknown models, disabled settings, the same model or historical import', async () => {
    for (const [config,options] of [
      [{model:'other'},{}], [{peerModel:''},{}], [{peerModel:deepseek,peerProvider:'other'},{}],
      [{peerModel:'custom'},{manuscriptReview:false}]
    ]) {
      const call = await caller(config,{},options);
      assert.equal(call.peerModel,'');
      await assert.rejects(call(request),{code:'PEER_MODEL_DISABLED'});
    }
  });

  it('uses an explicitly selected provider and model for page review, including the reasoning retry', async () => {
    const attempts = [];
    let admissions = 0;
    const attachments = {async admitPromptContent(parts) {
      admissions++;
      assert.equal(parts.at(-1).data,image.data);
      return [...parts.slice(0,-1),{type:'image',attachment:{attachmentId:'page4'}}];
    }};
    const llm = {async prepareCall(config) {
      attempts.push(config);
      return {config, inputModalities:['image','text'], async *stream(options) {
        assert.equal(options.messages[0].content.at(-1).attachment.attachmentId,'page4');
        if (options.reasoningEffort)
          throw Object.assign(Error('unsupported'),{code:'UNSUPPORTED_REASONING_EFFORT'});
        yield* complete(options);
      }};
    }};
    const call = await caller({peerProvider:'explicit',peerModel:'inspector'},llm,{attachments});
    assert.equal(call.peerModel,'inspector');
    assert.equal(await call({...request,images:[image]}),'inspector');
    assert.deepEqual(attempts,[
      {provider:'explicit',model:'inspector',reasoningEffort:'off'},
      {provider:'explicit',model:'inspector'}
    ]);
    assert.equal(admissions,1);
  });

  it('refuses unregistered, unverified and redirected peers before disclosing any paper data', async () => {
    let sent = 0;
    const stream = async function* () {sent++;};
    const attachments = {async admitPromptContent(){sent++;}};
    for (const prepareCall of [
      undefined,
      async () => { throw Object.assign(Error('provider secret'),{code:'UNKNOWN_MODEL'}); },
      async config => ({config:{...config,provider:'unexpected'},inputModalities:['image'],stream}),
      async config => ({config:{...config,model:deepseek},inputModalities:['image'],stream})
    ]) {
      const call = await caller({}, {prepareCall,stream}, {attachments});
      for (const images of [[],[image]]) await assert.rejects(call({...request,images}), error => {
        assert.equal(error.code,'PEER_MODEL_UNAVAILABLE');
        assert.doesNotMatch(error.message,/provider secret|Unpublished/);
        assert.equal(error.cause,undefined);
        return true;
      });
    }
    assert.equal(sent,0);
  });

  it('blocks unsupported images and interrupted text responses even when partial JSON is valid', async () => {
    const llm = {async prepareCall(config) {
      return {config, inputModalities:['text'], async *stream() {yield {type:'text-delta',text:'[]'};}};
    }};
    const call = await caller({},llm);
    await assert.rejects(call({...request,images:[image]}),{code:'UNSUPPORTED_CONTENT'});
    await assert.rejects(call(request),{code:'PEER_STREAM_INCOMPLETE'});
  });

  it('aborts stalled peer preparation and keeps primary calls independent', async () => {
    let signal;
    const llm = {stream:complete, prepareCall(config,s) {signal = s; return new Promise(()=>{});}};
    const call = await caller({taskTimeoutMs:25,visualReview:false},llm);
    await assert.rejects(call(request),{code:'PEER_REVIEW_TIMEOUT'});
    assert.ok(signal.aborted);
    assert.equal(await call({prompt:'read'}),deepseek);
  });
});
