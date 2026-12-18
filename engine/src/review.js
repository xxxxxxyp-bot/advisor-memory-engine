'use strict';
const { createHash, randomUUID } = require('node:crypto');
const {writingRule}=require('./writing_memory');
const {isFormattingOnly}=require('./review_scope');
const severities = ['MUST_BLOCK', 'SHOULD_RAISE', 'TIER2_RADAR', 'IGNORE'];

function required(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw Error('缺少 ' + field);
  return value;
}

function declaration({ content, severity, triggerCondition = '', passCondition = '', writingRuleId }) {
  return { content, severity, triggerCondition, passCondition, ...(writingRuleId ? { writingRuleId } : {}) };
}

// Local criterion numbers can be reused by another pack. Do not pin incidental
// fields (embeddings, timestamps or case counts) that can change independently.
function targetKey(node) {
  return createHash('sha256').update(JSON.stringify([
    node.metadata?.packId ?? null, node.id, declaration(node)
  ])).digest('hex');
}

function validateScope(target,criterion,grounds=[],episodes=[]) {
  if(isFormattingOnly(target)||isFormattingOnly(criterion)||grounds.some(isFormattingOnly)||
    episodes.some(e=>isFormattingOnly(e.reviewComment)))
    throw Error('Use a separate format policy for typesetting changes');
}

function propose(store, input) {
  const { targetCriterionId, source } = input;
  const action = required(input.action, 'action').trim().toLowerCase();
  const append = action === 'append' || (action === 'exempt' && !!targetCriterionId);
  if (append) required(targetCriterionId, 'targetCriterionId');
  if (targetCriterionId && !append && !['revise','supersede','adopt'].includes(action))
    throw Error('invalid target action');
  const target = targetCriterionId && store.getNode(targetCriterionId);
  if (targetCriterionId && target?.nodeType !== 'criterion') throw Error('invalid target');
  if (target && target.status !== 'active') throw Error('inactive target');
  const key = target && targetKey(target);
  if (input.targetKey && input.targetKey !== key) throw Error('stale target');
  // Keep a read-only declaration snapshot for old proposal readers. Never
  // substitute the comment or model-supplied draft for the target declaration.
  const draftCriterion = append ? declaration(target) : input.draftCriterion;
  const { content, severity, triggerCondition = '', passCondition = '' } = draftCriterion || {};
  required(content, 'draftCriterion.content');
  if (typeof triggerCondition !== 'string' || typeof passCondition !== 'string') throw Error('invalid conditions');
  const grounds = (draftCriterion.groundedIn || []).map(g => {
    if (!['stance','concept'].includes(g.nodeType)) throw Error('invalid grounding');
    return {nodeType:g.nodeType, content:required(g.content,'groundedIn.content')};
  });
  if (!severities.includes(severity)) throw Error('invalid severity');
  const priorRule=target?.writingRuleId;
  const writingRuleId=draftCriterion.writingRuleId ?? priorRule;
  if ((writingRuleId && !writingRule(writingRuleId)) || (targetCriterionId && priorRule!==writingRuleId))
    throw Error('invalid writing rule');
  const evidence = input.evidenceEpisode ?? [];
  const episodes = (Array.isArray(evidence) ? evidence : [evidence]).map(e => {
    const verdict = e?.verdict === 'LGTM' ? 'PASS' : e?.verdict;
    if (!['BLOCK','PASS'].includes(verdict)) throw Error('invalid verdict');
    return { manuscriptExcerpt: required(e.manuscriptExcerpt, 'manuscriptExcerpt'),
      reviewComment: required(e.reviewComment, 'reviewComment'), verdict, paperMeta: e.paperMeta ?? {},
      excerptVerified: e.excerptVerified === true,
      exception: verdict === 'PASS' && e.exception === true };
  });
  if (append && !episodes.length) throw Error('缺少 evidenceEpisode');
  validateScope(target,draftCriterion,grounds,episodes);
  return store.saveProposal({ id: randomUUID(), status: 'pending', createdAt: Date.now(),
    action:append ? 'append' : action, source:source ?? 'manual', targetCriterionId:targetCriterionId ?? null,
    ...(target ? {targetKey:key} : {}),
    draftCriterion: declaration({...draftCriterion, writingRuleId}), grounds, episodes });
}

// Edition 13 workspace finalization labelled every linked comment "revise".
// Never reinterpret a decision that has already started writing a replacement.
function proposalView(store, row) {
  if (row.status !== 'pending' || row.targetKey || !row.targetCriterionId) return row;
  // All seven public packs reuse criterion:N. A live node with the same
  // number cannot establish which declaration the old reviewer actually saw.
  if (/^criterion:\d+$/.test(row.targetCriterionId)) row = {...row, targetUnverified:true};
  const workspaceCase = row.action === 'revise' && /^workspace\/[^/]+\/[^/]+$/.test(row.source);
  if (!workspaceCase && row.action !== 'exempt') return row;
  const target = store.getNode(row.targetCriterionId);
  return {...row, action:'append', legacyAction:row.action, legacyDraftCriterion:row.draftCriterion,
    draftCriterion:target ? declaration(target) : row.draftCriterion, grounds:[]};
}

function decide(store, id, approve) {
  let proposal = store.proposals.get(id);
  if (!proposal) throw Error('unknown proposal');
  proposal = proposalView(store, proposal);
  const status = approve ? 'approved' : 'rejected';
  if (proposal.status === status) return proposal;
  if (!['pending','applying'].includes(proposal.status)) throw Error('proposal already decided');
  if (!approve && proposal.status === 'applying') throw Error('approval already in progress');
  if (!approve) return store.saveProposal({...proposal, status});
  const { targetCriterionId, draftCriterion, episodes, createdAt } = proposal;
  if (proposal.status === 'pending') {
    if (proposal.targetUnverified) throw Error('Unverified legacy target. Check the original pack and resubmit this proposal.');
    const target = targetCriterionId && store.getNode(targetCriterionId);
    validateScope(target,draftCriterion,proposal.grounds,episodes);
    if (targetCriterionId && (target?.nodeType !== 'criterion' || target.status !== 'active' ||
      (proposal.targetKey && proposal.targetKey !== targetKey(target)))) throw Error('stale target');
    if (proposal.action === 'append') {
      required(targetCriterionId, 'targetCriterionId');
      if (!episodes?.length) throw Error('缺少 evidenceEpisode');
    }
    proposal = store.saveProposal({...proposal, status:'applying'});
  }
  const append = proposal.action === 'append';
  const criterion = append ? targetCriterionId : id + ':criterion';
  // The durable applying record and deterministic ids allow an interrupted approval to replay.
  function put(node) {
    if (!store.getNode(node.id)) store.putNode({createdAt, importance: 0.8, ...node});
  }
  function link(sourceId, relation, targetId) {
    store.putEdge({id: JSON.stringify([sourceId, relation, targetId]), sourceId, relation, targetId, createdAt,
      ...(append ? { appendProposalId:id } : {})});
  }
  if (!append) {
    put({...draftCriterion, id:criterion, nodeType:'criterion'});
    for (const [i, ground] of (proposal.grounds || []).entries()) {
      const prior = store.allNodes().find(n => n.nodeType === ground.nodeType && n.content === ground.content);
      const groundId = prior?.id || id + ':ground:' + i;
      if (!prior) put({...ground,id:groundId});
      link(criterion,'GROUNDED_IN',groundId);
    }
  }
  for (const [i, ep] of episodes.entries()) {
    const eid = id + ':episode:' + i;
    put({...ep, id:eid, nodeType:'episode', content:ep.manuscriptExcerpt});
    link(eid, ep.verdict === 'BLOCK' ? 'TRIGGERS_BLOCK' : ep.exception ? 'IGNORED_WHEN' : 'SATISFIES_PASS', criterion);
  }
  if (targetCriterionId && !append) {
    link(criterion, 'SUPERSEDES', targetCriterionId);
    store.updateNode(targetCriterionId, {status:'superseded'});
  }
  return store.saveProposal({...proposal, status:'approved', criterionId:criterion});
}
module.exports = { propose, decide, proposalView, targetKey };
