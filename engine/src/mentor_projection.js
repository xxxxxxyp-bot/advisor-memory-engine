'use strict';

// Stateless replay of one project. The journal owner resolves the returned IDs
// to actual text. Neither historical excerpts nor preference text enter the worker.
const childProcess = require('node:child_process');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const PROGRAM = path.join(__dirname, '../../native/retrieval/target/release',
  process.platform === 'win32' ? 'advisor-memory.exe' : 'advisor-memory');
const keys = ['paperId', 'lineageId', 'issueId', 'targetId', 'sourceId', 'task', 'stage', 'outcome'];
const valid = value => typeof value === 'string' && !!value.trim();

function replay(events, query) {
  const ancestors = new Set(query.ancestors);
  const corrections = new Map();
  const open = new Set();
  const proposals = new Map();
  for (const e of events) {
    switch (e.type) {
      case 'correction':
        if (!e.paperId || !e.lineageId || !e.issueId ||
            !['open', 'resolved', 'dismissed', 'unknown'].includes(e.outcome)) break;
        corrections.set(e.id, e);
        if (e.outcome === 'open' && e.lineageId === query.lineageId &&
            ancestors.has(e.paperId) && (!query.forModel || e.allowModel)) open.add(e.id);
        break;
      case 'resolve':
        if (e.lineageId === query.lineageId &&
            (e.paperId === query.paperId || ancestors.has(e.paperId))) open.delete(e.targetId);
        break;
      case 'proposal': {
        const source = corrections.get(e.sourceId);
        if (source && source.lineageId !== query.lineageId &&
            source.paperId !== query.paperId && !ancestors.has(source.paperId) &&
            (e.task === 'writing' || e.task === 'science') && query.stage &&
            (e.stage === '*' || e.stage === query.stage)) proposals.set(e.id, null);
        break;
      }
      case 'approve':
      case 'reject':
        // A second approval cannot silently upgrade local consent to model consent.
        if (proposals.get(e.targetId) === null) {
          proposals.set(e.targetId, e.type === 'approve' && (!query.forModel || e.allowModel));
        }
        break;
      case 'revoke':
        if (proposals.has(e.targetId)) proposals.set(e.targetId, false);
        break;
    }
  }
  return {
    followups: [...open],
    preferences: [...proposals.keys()].filter(id => proposals.get(id))
  };
}

function nativeReplay(events, query, byId) {
  const input = JSON.stringify({ v: 1, events, query });
  const result = childProcess.spawnSync(PROGRAM, [], {
    input, encoding: 'utf8', timeout: 10000, windowsHide: true, env: {},
    // Each ID can appear in the reply only once.
    maxBuffer: Buffer.byteLength(input) + 1024
  });
  if (result.error || result.status !== 0) throw Error('mentor_projection_unavailable');
  const { v, followups, preferences } = JSON.parse(result.stdout);
  const correct = (ids, type) => Array.isArray(ids) && new Set(ids).size === ids.length &&
    ids.every(id => byId.get(id)?.type === type);
  if (v !== 1 || !correct(followups, 'correction') || !correct(preferences, 'proposal')) {
    throw Error('mentor_projection_invalid');
  }
  // A stale helper may return a real, but no longer authorized, proposal ID.
  // Recheck just the selected chains against the caller's journal snapshot.
  const ids = new Set([...followups, ...preferences]);
  const sources = new Set(preferences.map(id => byId.get(id).sourceId));
  const chains = events.filter(e => ids.has(e.id) || ids.has(e.targetId) || sources.has(e.id));
  const projection = { followups, preferences };
  if (!isDeepStrictEqual(projection, replay(chains, query))) throw Error('mentor_projection_stale');
  return projection;
}

function projectMemory(events, query, { rust = false } = {}) {
  const { mentorId, projectId, paperId, lineageId, ancestors = [], stage, forModel = false } = query || {};
  if (![mentorId, projectId, paperId, lineageId].every(valid) || !Array.isArray(ancestors)) {
    return { followups: [], preferences: [] };
  }
  const q = { mentorId, projectId, paperId, lineageId, stage: valid(stage) ? stage : '',
    ancestors: ancestors.filter(id => valid(id) && id !== paperId), forModel: forModel !== false };
  const byId = new Map();
  for (const e of events) {
    if (e?.mentorId !== mentorId || e.projectId !== projectId || !valid(e.id) || !valid(e.type)) continue;
    const previous = byId.get(e.id);
    if (previous && !isDeepStrictEqual(previous, e)) throw Error('mentor_event_conflict');
    if (!previous) byId.set(e.id, e);
  }
  const metadata = [];
  for (const e of byId.values()) {
    const row = { id: e.id, type: e.type, mentorId, projectId, allowModel: e.allowModel === true };
    for (const key of keys) if (valid(e[key])) row[key] = e[key];
    metadata.push(row);
  }
  if (rust === true || rust === 'required') {
    try { return nativeReplay(metadata, q, byId); }
    catch {
      if (rust === 'required') throw Error('mentor_projection_unavailable');
    }
  }
  return replay(metadata, q);
}

module.exports = { projectMemory };
