'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {Readable} = require('node:stream');
const {ReviewWorkspace} = require('../src/review_workspace');

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const image = {mimeType:'image/png', data:png, page:8};

// Capture the actual callable used by the Desktop route without creating a real DSH attachment.
async function withHost(config, services, verify) {
  const {apply} = await import('../../dsh/host.mjs');
  const dir = tmpDir('visual-host');
  const routes = new Map();
  const disposers = [];
  const ctx = {
    agents:{list:()=>[]}, on(){}, inject:(_,callback)=>callback(ctx),
    effect(install) { const dispose = install(); if (dispose) disposers.push(dispose); },
    tools:{register(){}}, webServer:{register(route){routes.set(route.path,route);}},
    get(name) {
      if (name === 'agentDefaultModel') return {currentSelection:()=>({provider:'local',model:'default'})};
      return services[name];
    }
  };
  const previous = ReviewWorkspace.prototype.runAutoReview;
  try {
    let caller;
    ReviewWorkspace.prototype.runAutoReview = async (_, {callLlm}) => {caller = callLlm; return {};};
    apply(ctx, {dataDir:dir, ...config});
    const req = Object.assign(Readable.from(['{"id":"test"}']),{
      method:'POST', headers:{'content-type':'application/json'}
    });
    await routes.get('/advisor-memory/paper/auto-review').handler(req,{setHeader(){},end(){}});
    assert.equal(typeof caller,'function');
    await verify(caller);
  } finally {
    ReviewWorkspace.prototype.runAutoReview = previous;
    for (const dispose of disposers) await dispose();
    fs.rmSync(dir,{recursive:true,force:true});
  }
}

describe('DSH visual manuscript review', () => {
  it('binds model capability and image dispatch, preserves PDF page order on a reasoning retry', async () => {
    const attempts = [], messages = [];
    let admissions = 0;
    const attachments = {async admitPromptContent(parts) {
      admissions++;
      return parts.map(part => {
        if (part.type === 'text') return part;
        assert.equal(part.data,png);
        assert.equal(part.mediaType,'image/png');
        return {type:'image',attachment:{attachmentId:part.name}};
      });
    }};
    const llm = {async prepareCall(config, signal) {
      attempts.push(config);
      return {config,inputModalities:['text','image'],async *stream(options) {
        assert.equal(options.signal,signal);
        messages.push(options.messages[0].content);
        if (config.reasoningEffort) {
          yield {type:'finish',reason:{kind:'error',failure:{code:'UNSUPPORTED_REASONING_EFFORT'}}};
          return;
        }
        yield {type:'text-delta',text:'[]'};
        yield {type:'finish',reason:{kind:'stop'}};
      }};
    }};
    await withHost({model:'vision'}, {llm,attachments}, async call => {
      assert.equal(call.visualReview,true);
      assert.equal(call.model,'vision');
      assert.equal(await call({prompt:'Inspect plots',images:[image,{...image,page:2,data:Buffer.from(png,'base64')}]}),'[]');
    });
    assert.equal(admissions,1);
    assert.deepEqual(attempts.map(a=>a.reasoningEffort),['off',undefined]);
    assert.deepEqual(messages[0],messages[1]);
    assert.deepEqual(messages[0].map(b=>b.text || b.attachment.attachmentId),['Inspect plots','PDF page 8','page-8','PDF page 2','page-2']);
  });

  it('respects explicit text-only configuration and never drops images to manufacture a result', async () => {
    let texts = 0;
    const llm = {async *stream() { texts++; yield {type:'text-delta',text:'[]'}; }};
    await withHost({visualReview:false},{llm},async call => {
      assert.equal(call.visualReview,false);
      assert.equal(call.model,'default');
      assert.equal(await call({prompt:'Review text'}),'[]');
      await assert.rejects(call({prompt:'Review page',images:[image]}),/视觉审阅已关闭/);
    });
    assert.equal(texts,1);
  });

  it('rejects a text-only or unknown route before sending any page bytes', async () => {
    let stored = 0;
    const llm = {async prepareCall(){return {inputModalities:['text']};}};
    const attachments = {async admitPromptContent(){stored++;}};
    await withHost({}, {llm,attachments}, async call => {
      await assert.rejects(call({prompt:'Review',images:[image]}),/第 8 页.*UNSUPPORTED_CONTENT/);
      delete llm.prepareCall;
      await assert.rejects(call({prompt:'Review',images:[image]}),{code:'VISUAL_CAPABILITY_UNKNOWN'});
    });
    assert.equal(stored,0);
  });

  it('never accepts stripped attachments or a partial stream followed by image offloading', async () => {
    const llm = {async prepareCall(config) {
      return {config,inputModalities:['image'],async *stream() {
        yield {type:'text-delta',text:'[]'};
        yield {type:'finish',reason:{kind:'error',failure:{code:'IMAGE_OFFLOAD_REQUIRED'}}};
      }};
    }};
    const attachments = {async admitPromptContent(){return [{type:'text',text:'placeholder'}];}};
    await withHost({}, {llm,attachments}, async call => {
      await assert.rejects(call({prompt:'Review',images:[image]}),{code:'VISUAL_ATTACHMENTS_INCOMPLETE'});
      attachments.admitPromptContent = async () => [{type:'image',attachment:{attachmentId:'abc'}}];
      await assert.rejects(call({prompt:'Review',images:[image]}),{code:'IMAGE_OFFLOAD_REQUIRED'});
    });
  });

  it('rejects truncated image streams even if the partial output parses as JSON', async () => {
    const llm = {async prepareCall(config) {
      return {config,inputModalities:['image'],async *stream() {yield {type:'text-delta',text:'[]'};}};
    }};
    const attachments = {async admitPromptContent(){return [{type:'image',attachment:{attachmentId:'abc'}}];}};
    await withHost({}, {llm,attachments}, async call => {
      await assert.rejects(call({prompt:'Review',images:[image]}),{code:'VISUAL_STREAM_INCOMPLETE'});
    });
  });

  it('covers model preparation and attachment admission with the visual deadline', async () => {
    let signal;
    const llm = {async prepareCall(config, s) {signal = s; return {config,inputModalities:['image']};}};
    const attachments = {admitPromptContent:()=>new Promise(()=>{})};
    await withHost({taskTimeoutMs:25}, {llm,attachments}, async call => {
      await assert.rejects(call({prompt:'Review',images:[image]}),/第 8 页.*VISUAL_REVIEW_TIMEOUT/);
      assert.ok(signal.aborted);
    });
  });
});
