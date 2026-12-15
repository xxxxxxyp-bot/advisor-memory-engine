'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {Store}=require('../src/store');
const {decide}=require('../src/review');
const {writingRule,writingMemory}=require('../src/writing_memory');
const {reviewCards}=require('../src/retrieve');
const cli=path.resolve(__dirname,'../tools/propose_writing_pairs.js');
const pair={id:'private-pair-01',ruleId:'W02',before:'  Private draft.\n',advisorComment:'Private concern.',
  after:'Private revision.',advisorReevaluation:'Private approval.',outcome:'resolved',precedingContext:'Private introduction.'};

function fixture(fn){
  const dir=tmpDir('writing-pairs'),file=path.join(dir,'private-input.jsonl'),archive=path.join(dir,'archive');
  function run(rows,flags=[],ok=true){
    fs.writeFileSync(file,rows.map(r=>typeof r==='string'?r:JSON.stringify(r)).join('\n')+'\n');
    const result=spawnSync(process.execPath,[cli,file,...flags],{encoding:'utf8',cwd:dir,
      env:{...process.env,HOME:dir,DSH_HOME:path.join(dir,'no-default')}});
    assert.equal(result.status,ok?0:1,result.stderr);
    assert.doesNotMatch(result.stdout+result.stderr,/private/i);
    if(!ok){assert.equal(result.stdout,'');return result.stderr;}
    assert.equal(result.stderr,'');
    return JSON.parse(result.stdout);
  }
  try{fn({dir,run,archive,apply:['--apply',archive]});}
  finally{fs.rmSync(dir,{recursive:true,force:true});}
}

describe('Offline writing revision intake',()=>{
  it('validates without opening any archive and rejects malformed runs before creating a store',()=>fixture(({dir,run,apply})=>{
    assert.deepEqual(run([pair,pair]),{dryRun:true,validated:2,pending:0,skipped:1});
    for(const flags of [['--apply'],['--apply','   '],['--other',dir]])assert.match(run([pair],flags,false),/Usage/);
    for(const invalid of [{advisorReevaluation:' '},{ruleId:'W09'},{id:''},{outcome:'unknown'},
      {outcome:'pass'},{after:'Private  draft.'},{precedingContext:17},{advisorReevaluation:'未知'},
      {extra:'private'},{advisorReevaluation:undefined}]){
      assert.match(run([pair,'',{...pair,id:'other',...invalid}],apply,false),/line 3/);
    }
    assert.match(run([pair,'{"private":}'],apply,false),/line 2/);
    assert.match(run([pair,{...pair,advisorComment:'Private change.'}],apply,false),/Conflicting.*line 2/);
    assert.deepEqual(fs.readdirSync(dir),['private-input.jsonl']);
  }));

  it('preserves both versions, explicit reevaluations and context while deferring every decision',()=>fixture(({archive,run,apply})=>{
    const resolved={...pair,before:pair.before.repeat(2000)};
    const open={...pair,id:'private-pair-02',ruleId:'W08',outcome:'needs_revision',advisorReevaluation:'Private further changes.'};
    const rows=[resolved,open,resolved];
    assert.deepEqual(run(rows,apply),{dryRun:false,validated:3,pending:2,skipped:1});
    const store=Store.open(archive);
    assert.equal(store.nodeCount(),0);
    assert.equal(store.edgeCount(),0);
    const list=[...store.proposals.values()];
    assert.equal(list.length,2);
    for(const [i,p] of list.entries()){
      const record=rows[i],rule=writingRule(record.ruleId);
      assert.equal(p.status,'pending');
      assert.match(p.source,/^writing-pair\/[0-9a-f]{64}$/);
      assert.equal(p.draftCriterion.writingRuleId,rule.id);
      assert.equal(p.draftCriterion.triggerCondition,rule.trigger);
      assert.equal(p.draftCriterion.passCondition,rule.pass);
      assert.deepEqual(p.episodes.map(e=>e.verdict),i?['BLOCK','BLOCK']:['BLOCK','PASS']);
      assert.ok(p.episodes.every(e=>e.excerptVerified===false));
      assert.deepEqual(p.episodes.map(e=>e.manuscriptExcerpt),[record.before,record.after]);
      assert.deepEqual(p.episodes.map(e=>e.reviewComment),[record.advisorComment,record.advisorReevaluation]);
      assert.deepEqual(p.episodes.map(e=>e.paperMeta.revisionRole),['before','after']);
      assert.equal(p.episodes[0].paperMeta.precedingContext,record.precedingContext);
    }
    assert.equal(writingMemory(reviewCards(store).cards).personal.length,0);
    decide(store,list[0].id,true);
    decide(store,list[1].id,false);
    const log=fs.readFileSync(store.proposalsFile,'utf8');
    assert.doesNotMatch(log,/private-pair-/);
    assert.deepEqual(run(rows,apply),{dryRun:false,validated:3,pending:0,skipped:3});
    assert.equal(fs.readFileSync(store.proposalsFile,'utf8'),log);
    const personal=writingMemory(reviewCards(Store.open(archive)).cards).personal;
    assert.equal(personal.length,1);
    assert.equal(personal[0].ruleId,'W02');
    assert.deepEqual(personal[0].cases.map(c=>c.relation),['TRIGGERS_BLOCK','SATISFIES_PASS']);
    assert.deepEqual(personal[0].cases.map(c=>c.revisionRole),['before','after']);
    assert.equal(personal[0].cases[0].precedingContext,pair.precedingContext);
    assert.equal(personal[0].cases[1].outcome,'resolved');
    assert.equal(personal[0].cases[1].excerptVerified,false);
  }));

  it('checks every source conflict before appending and never resumes unrelated approvals',()=>fixture(({archive,run,apply})=>{
    run([pair],apply);
    const store=Store.open(archive);
    store.saveProposal({id:'interrupted',status:'applying',source:'other',draftCriterion:{content:'Do not approve'}});
    const log=fs.readFileSync(store.proposalsFile,'utf8');
    assert.match(run([{...pair,id:'fresh'},{...pair,outcome:'needs_revision'}],apply,false),/Conflicting.*line 2/);
    assert.equal(fs.readFileSync(store.proposalsFile,'utf8'),log);
    assert.equal(run([{...pair,id:'fresh'}],apply).pending,1);
    const reopened=Store.open(archive);
    assert.equal(reopened.proposals.get('interrupted').status,'applying');
    assert.equal(reopened.nodeCount(),0);
  }));
});
