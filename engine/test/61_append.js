'use strict';
const fs = require('node:fs');
const path = require('node:path');
const check = require('node:assert/strict');
const { MemoryEngine } = require('../src/engine');
const { ReviewWorkspace } = require('../src/review_workspace');
const { installPack } = require('../src/packs');
const { reviewCards } = require('../src/retrieve');
const { createLayers } = require('../src/writing_layers');
const { buildDeltaPrompt, parseDeltaProposals } = require('../src/pdf_ingest');
const { parseReviewProposals, reviewProposalPrompt } = require('../src/extract');

const target = 'criterion:8';
const block = { verdict:'BLOCK', manuscriptExcerpt:'The predictor improves grasping.', reviewComment:'说明怎样改变动作。' };
const pass = { verdict:'LGTM', manuscriptExcerpt:'The controller uses the predicted force.', reviewComment:'接口明确。' };
const append = (evidenceEpisode, extra) => ({ action:'append', targetCriterionId:target, evidenceEpisode, ...extra });
const rule = { id:target, nodeType:'criterion', content:'交代控制接口', severity:'SHOULD_RAISE',
  triggerCondition:'声称改善闭环控制', passCondition:'解释反馈路径', writingRuleId:'W04' };

async function fixture(fn, pack) {
  const dir = tmpDir('append');
  try {
    if (pack) for (const file of ['nodes.jsonl','edges.jsonl'])
      fs.copyFileSync(path.join(__dirname,'../../packs',pack,file), path.join(dir,file));
    const engine = await MemoryEngine.open({dir});
    if (!pack) engine.store.putNode(rule);
    await fn(engine, dir);
  } finally { fs.rmSync(dir, {recursive:true,force:true}); }
}

async function reviewedPaper(dir,store,options={}) {
  const ws = ReviewWorkspace.open(dir,{seed:true,...options});
  const paper = ws.ensureSeeded().find(p => p.status === 'todo');
  const edits = [
    ['The predictor improves grasp stability.', 'Explain how the prediction changes the action.'],
    ['Evaluation uses recorded trajectories.', 'Report terminal error for the feedback controller.']
  ];
  for (const [i,page] of paper.pages.entries()) page.textBlocks[0].text = edits[i][0];
  ws.write([paper]);
  const callLlm = async ({prompt}) => {
    const payload = JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
    if (prompt.startsWith('Edit the supplied')) return JSON.stringify(payload.drafts.map(d => ({
      id:d.id, edits:d.sentences.filter(s=>s.role==='action').map(({index,text})=>({index,text,refs:[d.anchor]}))
    })));
    if (prompt.startsWith('Answer each')) return JSON.stringify(payload.requests.map(r => {
      const [ref,quote] = Object.entries(r.passages)[0];
      return {id:r.id,status:'missing',availability:'unknown',answer:'Unreported',gap:r.request,
        impact:'The control benefit remains unclear.',ref,quote,residual:r.request,criterionId:target};
    }));
    return JSON.stringify(edits.map(([quote,action],id) => {
      const anchor = 'p'+(id+1)+'#0';
      return prompt.startsWith('Adjudicate') ?
        {id,status:'keep',reason:'Incomplete evidence',counter:null,anchor,quote,refs:[anchor],
          gap:id?'Missing task error.':'Missing action mapping.',consequence:'Control benefit needs evidence.',action} :
        {anchor,issue:action,criterionId:target};
    }));
  };
  const {annotations} = await ws.runAutoReview(paper.id,{store,callLlm});
  check.equal(annotations.length,2);
  check.ok(annotations.every(a => a.criterionId===target && a.targetKey && a.status==='pending'));
  const reviewed = ws.saveAnnotations(paper.id,annotations.map((a,i)=>({
    ...a,status:'accepted',text:i ? a.text : '导师改写：说明估计结果如何影响夹持动作。'
  })));
  return {ws,paper:reviewed};
}

describe('Edition 14 独立追加案例', () => {
  it('项目内补例单独审批，引用本地原批注，不改公共包或授权模型', () =>
    fixture(async (engine,dir) => {
      const options={mentorId:'mentor',projectId:'A',publicPack:'robotics-embodied-ai-global'};
      const {ws,paper}=await reviewedPaper(dir,engine.store,options);
      const snapshot=reviewCards(ws.publicStore);
      ws.finalizeReview(paper.id,{engine});
      const [a,b]=ws.listCases();
      check.deepEqual([a.status,b.status],['pending','pending']);
      check.equal(a.decision.final,paper.annotations[0].text);
      const moved=ReviewWorkspace.open(dir,{...options,publicPack:'vision-multimodal'});
      check.throws(()=>moved.decideCase(a.id,'TRIGGERS_BLOCK'),/stale target/);
      ws.decideCase(a.id,'TRIGGERS_BLOCK');
      ws.decideCase(b.id,'SATISFIES_PASS');
      ws.decideCase(b.id,'SATISFIES_PASS');
      check.throws(()=>ws.decideCase(b.id,'reject'),/Conflicting/);
      const fresh=ReviewWorkspace.open(dir,options);
      check.deepEqual(fresh.listCases().map(r=>[r.targetCriterionId,r.status,r.relation]),
        [[target,'approved','TRIGGERS_BLOCK'],[target,'approved','SATISFIES_PASS']]);
      check.deepEqual(moved.listCases().map(r=>r.status),['historical','historical']);
      check.deepEqual(ReviewWorkspace.open(dir,{...options,projectId:'B'}).listCases(),[]);
      check.deepEqual(reviewCards(fresh.publicStore),snapshot);
      check.deepEqual(engine.listProposals(),[]);
      const next=fresh.importText({title:'New draft',pages:[['Another predictor']]});
      check.deepEqual(fresh.reviewMemory(next.id,{forModel:true,model:'mock'}),[]);
    }));

  it('旧工作台只有短编号且未结稿的批注保留原文，归属待核', () =>
    fixture(async (engine,dir) => {
      const {ws,paper}=await reviewedPaper(dir,engine.store);
      ws.update(paper.id,p=>p.annotations.forEach(a=>delete a.targetKey));
      const done=ws.finalizeReview(paper.id,{engine});
      check.deepEqual(done.unclassifiedExamples,paper.annotations.map(a=>a.id));
      check.deepEqual(done.annotations.map(a=>a.text),paper.annotations.map(a=>a.text));
      check.deepEqual(engine.listProposals(),[]);
    },'robotics-embodied-ai-global'));
  it('同稿两条批注经工作台结稿、逐项审批和重开后仍挂在同一条原判据上', () =>
    fixture(async (engine,dir) => {
      const before = reviewCards(engine.store);
      const {ws,paper} = await reviewedPaper(dir,engine.store);
      check.equal(ws.finalizeReview(paper.id,{engine}).status,'finalized');
      ws.finalizeReview(paper.id,{engine});
      const proposals = engine.listProposals();
      check.deepEqual(proposals.map(p=>[p.action,p.status,p.targetCriterionId]),
        [['append','pending',target],['append','pending',target]]);
      check.deepEqual(proposals.map(p=>p.source),paper.annotations.map(a=>'workspace/'+paper.id+'/'+a.id));
      check.deepEqual(reviewCards(engine.store),before);
      for (const p of proposals) check.equal(engine.approveProposal(p.id).criterionId,target);
      const reopened = await MemoryEngine.open({dir});
      check.equal(ReviewWorkspace.open(dir,{seed:true}).get(paper.id).status,'finalized');
      check.deepEqual(reopened.listProposals().map(p=>p.status),['approved','approved']);
      const after = reviewCards(reopened.store);
      check.deepEqual(after.cards.map(c=>c.criterion),before.cards.map(c=>c.criterion));
      check.deepEqual(createLayers(after.cards).full([]).l1,createLayers(before.cards).full([]).l1);
      const evidence = graph => graph.cards.find(c=>c.criterion.id===target).evidence;
      check.deepEqual(evidence(after).slice(0,-2),evidence(before));
      check.deepEqual(evidence(after).slice(-2).map(e=>[e.relation,e.node.reviewComment,e.node.manuscriptExcerpt,e.node.excerptVerified]),
        paper.annotations.map(a=>['TRIGGERS_BLOCK',a.text,a.excerpt,true]));
      check.ok(!reopened.store.edgesOf(target).some(e=>e.relation==='SUPERSEDES'));
    },'robotics-embodied-ai-global'));

  it('批注生成后、结稿前切换公共包时不能把批注绑定到同号判据', () =>
    fixture(async (engine,dir) => {
      const {ws,paper} = await reviewedPaper(dir,engine.store);
      await installPack({store:engine.store,packId:'vision-multimodal',force:true});
      const before = reviewCards(engine.store);
      check.ok(before.cards.some(c=>c.criterion.id===target));
      check.throws(()=>ws.finalizeReview(paper.id,{engine}),/stale target/);
      check.equal(ws.get(paper.id).status,'waiting_for_check');
      check.deepEqual(engine.listProposals(),[]);
      check.deepEqual(reviewCards(engine.store),before);
    },'robotics-embodied-ai-global'));

  it('公开包的两个独立补例均可批准，原判据、写作映射和既有证据完整保留', () =>
    fixture(async (engine, dir) => {
      const snapshot = store => {
        const {cards} = reviewCards(store);
        const card = cards.find(c => c.criterion.id === target);
        return {count:cards.length, mapped:createLayers(cards).full([]).l1, ...card};
      };
      const before = snapshot(engine.store);
      check.ok(before.mapped.some(m => m.id === 'robotics-embodied-ai-global::' + target));
      check.ok(before.evidence.length);
      const a = engine.proposeEvolution(append(block));
      const b = engine.proposeEvolution(append(pass, {draftCriterion:{
        content:'本稿评语不可覆盖声明', severity:'MUST_BLOCK', groundedIn:[{nodeType:'stance', content:'不能新增'}]
      }}));
      check.equal(b.draftCriterion.content, before.criterion.content);
      check.deepEqual(snapshot(engine.store), before);
      for (const p of [b, a, a]) check.equal(engine.approveProposal(p.id).criterionId, target);
      const {store} = await MemoryEngine.open({dir});
      const after = snapshot(store);
      check.deepEqual(after.criterion, before.criterion);
      check.deepEqual(after.mapped, before.mapped);
      check.equal(after.count, before.count);
      check.deepEqual(after.evidence.slice(0,before.evidence.length), before.evidence);
      check.deepEqual(after.evidence.slice(before.evidence.length).map(e=>e.relation), ['SATISFIES_PASS','TRIGGERS_BLOCK']);
      check.equal(store.edgesOf(target).some(e => e.relation === 'SUPERSEDES'), false);
      check.equal(store.getNode(a.id + ':criterion'), null);
    }, 'robotics-embodied-ai-global'));

  it('不接受空案例、空文本或无效目标，拒绝后没有新节点', () => fixture(async engine => {
    for (const payload of [
      append([]), append(undefined), append({...block, manuscriptExcerpt:' '}), append({...pass, reviewComment:''}),
      append(block,{targetCriterionId:undefined}), append(block,{targetCriterionId:'missing'})
    ]) check.throws(() => engine.proposeEvolution(payload));
    check.equal(engine.listProposals().length, 0);
    const p = engine.proposeEvolution(append(pass));
    engine.rejectProposal(p.id);
    check.throws(() => engine.approveProposal(p.id), /already decided/);
    check.equal(engine.store.nodeCount(), 1);
    check.equal(engine.store.edgeCount(), 0);
  }));

  it('中断时不召回部分补例，重启重放一次并保留写作标准与豁免', () => fixture(async (engine,dir) => {
    const proposal = engine.proposeEvolution(append([block,{...pass,exception:true}]));
    const original = engine.store.saveProposal.bind(engine.store);
    engine.store.saveProposal = row => {
      if (row.status === 'approved') throw Error('simulated interruption');
      return original(row);
    };
    check.throws(() => engine.approveProposal(proposal.id), /interruption/);
    check.equal(engine.store.edgeCount(), 2);
    check.deepEqual(reviewCards(engine.store).cards[0].evidence, []);
    check.throws(() => engine.rejectProposal(proposal.id), /in progress/);
    const restored = await MemoryEngine.open({dir});
    check.equal(restored.approveProposal(proposal.id).status, 'approved');
    check.equal(restored.store.nodeCount(), 3);
    check.equal(restored.store.edgeCount(), 2);
    const [card] = reviewCards(restored.store).cards;
    check.deepEqual(card.criterion, {...rule, status:'active'});
    check.deepEqual(card.evidence.map(e => e.relation), ['TRIGGERS_BLOCK','IGNORED_WHEN']);
  }));

  it('显式改版保留 SUPERSEDES，过期提案和同号异包目标均不能误绑', () => fixture(async engine => {
    const revise = () => engine.proposeEvolution({action:'revise',targetCriterionId:target,
      draftCriterion:{...rule,content:'导师明确修改后的标准'}});
    const stale = engine.proposeEvolution(append(block));
    engine.store.updateNode(target, {metadata:{packId:'different'}});
    check.throws(() => engine.approveProposal(stale.id), /stale target/);
    const one = revise(), two = revise(), pending = engine.proposeEvolution(append(block));
    engine.approveProposal(engine.proposeEvolution(append(pass)).id);
    const result = engine.approveProposal(one.id);
    check.ok(engine.store.findEdge(result.criterionId, target, 'SUPERSEDES'));
    check.equal(engine.store.getNode(target).status, 'superseded');
    for (const p of [two, pending]) check.throws(() => engine.approveProposal(p.id), /stale target/);
    check.throws(() => engine.proposeEvolution(append(block)), /inactive target/);
  }));

  it('旧工作台待审误改版按补例处理，保留旧草稿，已经开始的改版仍按原决定恢复', () => fixture(async (engine,dir) => {
    const qualified = 'pack::' + target;
    engine.store.putNode({...rule,id:qualified});
    const old = {action:'revise',source:'workspace/doc/annotation',targetCriterionId:qualified,
      createdAt:1, status:'pending',draftCriterion:{...rule,content:block.reviewComment},episodes:[block]};
    engine.store.saveProposal({...old,id:'case'});
    engine.store.saveProposal({...old,id:'empty',episodes:[]});
    check.equal(engine.listProposals()[0].action,'append');
    check.equal(engine.store.proposals.get('case').action,'revise');
    check.equal(engine.approveProposal('case').legacyDraftCriterion.content,block.reviewComment);
    check.equal(engine.store.getNode(qualified).content,rule.content);
    check.throws(() => engine.approveProposal('empty'),/evidenceEpisode/);
    engine.rejectProposal('empty');
    engine.store.saveProposal({...old,id:'started',status:'applying'});
    const reopened = await MemoryEngine.open({dir});
    check.ok(reopened.store.findEdge('started:criterion',qualified,'SUPERSEDES'));
    check.equal(reopened.store.proposals.get('started').status,'approved');
  }));

  it('旧短编号来源不明保留待核，异步提取期间换包也不能把案例挂到同号规则', () => fixture(async engine => {
    engine.store.saveProposal({id:'legacy',action:'revise',status:'pending',targetCriterionId:target,
      source:'workspace/doc/annotation',createdAt:1,episodes:[block],draftCriterion:{content:block.reviewComment}});
    check.equal(engine.listProposals()[0].targetUnverified,true);
    check.throws(() => engine.approveProposal('legacy'),/Unverified legacy target/);
    check.equal(engine.store.proposals.get('legacy').status,'pending');
    engine.provider = {chat:async () => {
      engine.store.updateNode(target,{metadata:{packId:'replacement'}});
      return JSON.stringify([append(pass)]);
    }};
    await check.rejects(engine.observeReview([{text:pass.manuscriptExcerpt}],'chat'), /stale target/);
    check.equal(engine.listProposals().length,1);
    check.equal(engine.store.edgeCount(),0);
  }));

  it('PDF 和对话针对旧判据的案例与豁免不产生改版，保留长摘录与核实状态', () => fixture(async engine => {
    const review = reviewCards(engine.store);
    const long = {...block, manuscriptExcerpt:block.manuscriptExcerpt.repeat(100), reviewComment:block.reviewComment.repeat(300)};
    const bundle = {page_texts_index:{p1:long.manuscriptExcerpt},paired_reviews:[{
      lead_excerpt_context:long.manuscriptExcerpt,review_text:long.reviewComment
    }]};
    const prompt = buildDeltaPrompt(bundle, [], review);
    check.ok(prompt.includes(long.manuscriptExcerpt) && prompt.includes(long.reviewComment));
    const items = [append(long), append({...pass,exception:true},{action:'exempt'})];
    const pdf = parseDeltaProposals([...items, append(block,{targetCriterionId:'missing',draftCriterion:rule})],bundle,review);
    check.equal(pdf.length,2);
    check.match(reviewProposalPrompt,/append/);
    const chat = parseReviewProposals(JSON.stringify(items), [{text:long.manuscriptExcerpt}]);
    for (const drafts of [chat,pdf]) {
      check.deepEqual(drafts.map(d=>d.action), ['append','append']);
      check.deepEqual(drafts.map(d=>d.evidenceEpisode[0].excerptVerified), [true,false]);
      for (const draft of drafts) check.equal(engine.approveProposal(engine.proposeEvolution(draft).id).criterionId, target);
    }
    check.deepEqual(reviewCards(engine.store).cards[0].evidence.map(e=>e.relation),
      ['TRIGGERS_BLOCK','IGNORED_WHEN','TRIGGERS_BLOCK','IGNORED_WHEN']);
  }));

  it('Cordis 工具允许不提供 draftCriterion 的补例并保留审批门槛', () => fixture(async (_,dir) => {
    const {apply} = await import('../../dsh/host.mjs');
    const tools = {}, cleanups = [];
    const ctx = {agents:{list:()=>[]},on:()=>{},inject:(_,fn)=>fn(ctx),effect:fn=>{
      const dispose = fn(); if (dispose) cleanups.push(dispose);
    },webServer:{register:()=>{}},tools:{register:tool=>{tools[tool.name]=tool;}}};
    apply(ctx,{dataDir:dir});
    try {
      const {advisor_propose:submit,advisor_decide_proposal:decide,advisor_recall:recall} = tools;
      check.ok(!submit.parameters.required.includes('draftCriterion'));
      check.throws(() => submit.execute(append(pass,{action:'adopt',draftCriterion:rule})), /append/);
      const p = submit.execute(append(pass));
      check.equal((await recall.execute({query:''})).cards[0].evidence.length,0);
      check.equal(decide.execute({id:p.id,approve:true}).criterionId,target);
      check.equal((await recall.execute({query:''})).cards[0].evidence[0].node.verdict,'PASS');
    } finally { for (const dispose of cleanups) await dispose(); }
  }));
});
