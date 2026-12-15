'use strict';
const { randomUUID } = require('node:crypto');
const {writingRule}=require('./writing_memory');
const severities = ['MUST_BLOCK', 'SHOULD_RAISE', 'TIER2_RADAR', 'IGNORE'];

function required(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw Error('缺少 ' + field);
  return value;
}

function propose(store, input) {
  const { action, targetCriterionId, draftCriterion, source } = input;
  const { content, severity, triggerCondition = '', passCondition = '' } = draftCriterion || {};
  required(action, 'action');
  required(content, 'draftCriterion.content');
  if (typeof triggerCondition !== 'string' || typeof passCondition !== 'string') throw Error('invalid conditions');
  const grounds = (draftCriterion.groundedIn || []).map(g => {
    if (!['stance','concept'].includes(g.nodeType)) throw Error('invalid grounding');
    return {nodeType:g.nodeType, content:required(g.content,'groundedIn.content')};
  });
  if (!severities.includes(severity)) throw Error('invalid severity');
  if (targetCriterionId && store.getNode(targetCriterionId)?.nodeType !== 'criterion') throw Error('invalid target');
  if (targetCriterionId && store.getNode(targetCriterionId)?.status !== 'active') throw Error('inactive target');
  const priorRule=targetCriterionId && store.getNode(targetCriterionId)?.writingRuleId;
  const writingRuleId=draftCriterion.writingRuleId ?? priorRule;
  if ((writingRuleId && !writingRule(writingRuleId)) || (targetCriterionId && priorRule!==writingRuleId))
    throw Error('invalid writing rule');
  const evidence = input.evidenceEpisode ?? [];
  const episodes = (Array.isArray(evidence) ? evidence : [evidence]).map(e => {
    const verdict = e.verdict === 'LGTM' ? 'PASS' : e.verdict;
    if (!['BLOCK','PASS'].includes(verdict)) throw Error('invalid verdict');
    return { manuscriptExcerpt: required(e.manuscriptExcerpt, 'manuscriptExcerpt'),
      reviewComment: required(e.reviewComment, 'reviewComment'), verdict, paperMeta: e.paperMeta ?? {},
      excerptVerified: e.excerptVerified === true,
      exception: verdict === 'PASS' && e.exception === true };
  });
  return store.saveProposal({ id: randomUUID(), status: 'pending', createdAt: Date.now(),
    action, source:source ?? 'manual', targetCriterionId:targetCriterionId ?? null,
    draftCriterion: { content, severity, triggerCondition, passCondition, ...(writingRuleId?{writingRuleId}:{}) }, grounds, episodes });
}

function decide(store, id, approve) {
  let proposal = store.proposals.get(id);
  if (!proposal) throw Error('unknown proposal');
  const status = approve ? 'approved' : 'rejected';
  if (proposal.status === status) return proposal;
  if (!['pending','applying'].includes(proposal.status)) throw Error('proposal already decided');
  if (!approve && proposal.status === 'applying') throw Error('approval already in progress');
  if (!approve) return store.saveProposal({...proposal, status});
  const { targetCriterionId, draftCriterion, episodes, createdAt } = proposal;
  const criterion = id + ':criterion';
  if (proposal.status === 'pending') {
    if (targetCriterionId && store.getNode(targetCriterionId)?.status !== 'active') throw Error('stale target');
    proposal = store.saveProposal({...proposal, status:'applying'});
  }
  // The durable applying record and deterministic ids allow an interrupted approval to replay.
  function put(node) {
    if (!store.getNode(node.id)) store.putNode({createdAt, importance: 0.8, ...node});
  }
  function link(sourceId, relation, targetId) {
    store.putEdge({id: JSON.stringify([sourceId, relation, targetId]), sourceId, relation, targetId, createdAt});
  }
  put({...draftCriterion, id:criterion, nodeType:'criterion'});
  for (const [i, ground] of (proposal.grounds || []).entries()) {
    const prior = store.allNodes().find(n => n.nodeType === ground.nodeType && n.content === ground.content);
    const groundId = prior?.id || id + ':ground:' + i;
    if (!prior) put({...ground,id:groundId});
    link(criterion,'GROUNDED_IN',groundId);
  }
  for (const [i, ep] of episodes.entries()) {
    const eid = id + ':episode:' + i;
    put({...ep, id:eid, nodeType:'episode', content:ep.manuscriptExcerpt});
    link(eid, ep.verdict === 'BLOCK' ? 'TRIGGERS_BLOCK' : ep.exception ? 'IGNORED_WHEN' : 'SATISFIES_PASS', criterion);
  }
  if (targetCriterionId) {
    link(criterion, 'SUPERSEDES', targetCriterionId);
    store.updateNode(targetCriterionId, {status:'superseded'});
  }
  return store.saveProposal({...proposal, status:'approved', criterionId:criterion});
}
module.exports = { propose, decide };
