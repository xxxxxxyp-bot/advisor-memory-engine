'use strict';
const assert=require('node:assert/strict');
function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}
const viewer=import('../../viewer/pdf-review.js');
const suggestion=(id,status='pending')=>({
  id,source:'ai',status,page:1,x:.2,y:.3,text:'Draft '+id,originalAiText:'Draft '+id
});
const paper=(...annotations)=>({id:'paper',updatedAt:3,status:'waiting_for_check',annotations});
const fields=({id,baseUpdatedAt,annotations})=>({id,updatedAt:baseUpdatedAt+1,annotations});

describe('Advisor decisions in the PDF workspace',()=>{
  it('shows only approved pins and waits for every decision before export or finalization',async()=>{
    const {reviewSession}=await viewer;
    const p=paper(suggestion('accepted','accepted'),suggestion('rejected','rejected'),suggestion('draft'));
    const log=[],s=reviewSession(p,async(path,body)=>{
      log.push([path,body.baseUpdatedAt]);
      return fields(body);
    });
    assert.deepEqual(p.annotations.map(s.visible),[true,false,false]);
    assert.equal(s.state().pending,1);
    await s.run('export');
    await s.run('finalize');
    assert.deepEqual(log,[]);
    p.annotations[2].status='accepted';
    assert.equal(s.visible(p.annotations[2]),false);
    assert.equal(s.state().canExport,false);
    await s.save();
    assert.equal(s.visible(p.annotations[2]),true);
    assert.equal(s.state().canFinish,true);
    await s.run('export');
    assert.deepEqual(log,[['paper/annotations',3],['paper/export',4]]);
  });

  it('does not treat rejection, blank drafts or unknown statuses as approval',async()=>{
    const {reviewSession}=await viewer;
    for(const a of [suggestion(1,'saved'),suggestion(1,'approved'),
      {...suggestion(1,'accepted'),source:'manual'},
      {...suggestion(1,'accepted'),text:'  '},
      {...suggestion(1,'pending'),source:'manual'}]){
      const s=reviewSession(paper(a));
      assert.equal(s.visible(a),false);
      assert.equal(s.state().canFinish,false);
      assert.equal(s.state().canExport,false);
    }
    const rejected=paper(suggestion('a','rejected'));
    assert.equal(reviewSession(rejected).state().canFinish,true);
    rejected.status='finalized';
    assert.equal(reviewSession(rejected).state().canExport,false);
    const manual={...suggestion('m','saved'),source:'manual'};
    assert.equal(reviewSession(paper(manual)).visible(manual),true);
  });

  it('removes a pin when edited and serializes changes against the last acknowledged revision',async()=>{
    const {reviewSession}=await viewer;
    const a=suggestion(1,'accepted'),p=paper(a);
    const first=deferred(),log=[];
    const s=reviewSession(p,async(path,body)=>{
      log.push(body);
      if(log.length===1)await first.promise;
      return fields(body);
    });
    a.status='pending';a.text='New draft';
    const save=s.save();
    assert.equal(s.visible(a),false);
    a.text='Intermediate draft';
    s.save();
    a.text='Final draft';
    s.save();
    a.status='accepted';
    s.save();
    await s.run('auto-review',true);
    await s.run('export');
    await s.run('finalize');
    assert.equal(s.visible(a),false);
    assert.equal(log.length,1);
    first.resolve();
    await save;
    assert.deepEqual(log.map(body=>[body.baseUpdatedAt,body.annotations[0].text,body.annotations[0].status]),
      [[3,'New draft','pending'],[4,'Final draft','pending'],[5,'Final draft','accepted']]);
    assert.equal(s.state().canExport,true);
    assert.equal(s.visible(a),true);
    a.status='pending';a.text=a.originalAiText;
    await s.save();
    assert.equal(s.visible(a),false);
    assert.equal(s.state().canExport,false);
  });

  it('keeps a failed approval out of preview and prevents export until a successful save',async()=>{
    const {reviewSession}=await viewer;
    const a=suggestion(1),p=paper(a);
    let calls=0;
    const s=reviewSession(p,async(path,body)=>{
      calls++;
      if(calls===1)throw Error('Review changed');
      return fields(body);
    });
    a.status='accepted';
    await s.save();
    assert.match(s.state().error,/Review changed/);
    assert.equal(s.visible(a),false);
    await s.run('export');
    await s.run('finalize');
    await s.run('auto-review',true);
    assert.equal(calls,1);
    assert.equal(p.updatedAt,3);
    await s.save();
    assert.equal(s.visible(a),true);
    assert.equal(s.state().error,'');
  });

  it('does not accept a stale save response with a different decision',async()=>{
    const {reviewSession}=await viewer;
    const a=suggestion(1),p=paper(a);
    const s=reviewSession(p,async(path,body)=>({...fields(body),annotations:[suggestion(1)]}));
    a.status='accepted';
    await s.save();
    assert.ok(s.state().error);
    assert.equal(s.visible(a),false);
    assert.equal(s.state().canExport,false);
  });

  it('requires a newer revision even when the reply echoes the local approval',async()=>{
    const {reviewSession}=await viewer;
    const a=suggestion('a'),p=paper(a);
    const s=reviewSession(p,async(path,body)=>({...fields(body),updatedAt:body.baseUpdatedAt}));
    a.status='accepted';
    await s.save();
    assert.match(s.state().error,/Reload/);
    assert.equal(s.visible(a),false);
    assert.equal(s.state().canExport,false);
    assert.equal(s.state().canFinish,false);
  });

  it('freezes writes while running, resets review gates after rerun, and ignores late UI results',async()=>{
    const {reviewSession}=await viewer;
    const p=paper(suggestion(1,'accepted'));
    const pending=deferred(),log=[];
    const s=reviewSession(p,async(path,body)=>{
      log.push([path,body.baseUpdatedAt,body.force]);
      return pending.promise;
    });
    const run=s.run('auto-review',true);
    await s.save();
    await s.run('export');
    await s.run('auto-review',true);
    assert.deepEqual(log,[['paper/auto-review',3,true]]);
    const fresh=paper(suggestion(1,'accepted'),suggestion(2));
    fresh.updatedAt=4;
    pending.resolve(fresh);
    await run;
    assert.deepEqual(fresh.annotations.map(s.visible),[true,false]);
    assert.equal(s.state().pending,1);
    assert.equal(s.state().canExport,false);
    const late=s.run('auto-review',true);
    s.dispose();
    assert.equal(await late,undefined);
    assert.equal(s.state().canReview,false);
  });
});
