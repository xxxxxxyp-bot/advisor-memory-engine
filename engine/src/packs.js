'use strict';
/**
 * 领域包与锚点实时管理工具：
 *   - listPacks(): 读取 packs/registry.json、各包内的判据/正反锚点目录以及当前记忆库与 Python 环境状态。
 *   - installPack(): 在运行期直接向当前 Store 挂载完整领域包、按 ID/关键词精准筛选部分判据及其闭合正反锚点、清空示例论文或初始化 Python 环境，并支持热失效渲染缓存。
 */

const fs = require('node:fs');
const path = require('node:path');
const pythonEnv = require('./python_env');
const PACKS_DIR = path.resolve(__dirname, '../../packs');
const INGESTOR_DIR = path.resolve(__dirname, '../../pdf-ingestor');

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => JSON.parse(l));
}

function readPackData(packId) {
  const safeId = String(packId || '').replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeId || safeId !== packId) {
    throw new Error(`Invalid packId: ${packId}`);
  }
  const dir = path.join(PACKS_DIR, safeId);
  const nodesFile = path.join(dir, 'nodes.jsonl');
  if (!fs.existsSync(nodesFile)) {
    throw new Error(`Domain pack not found: ${packId}`);
  }
  const packMeta = fs.existsSync(path.join(dir, 'pack.json'))
    ? JSON.parse(fs.readFileSync(path.join(dir, 'pack.json'), 'utf8'))
    : { id: safeId, name: safeId };
  const nodes = readJsonl(nodesFile).filter(n => !n._deleted);
  const edges = readJsonl(path.join(dir, 'edges.jsonl')).filter(e => !e._deleted);
  return { dir, packMeta, nodes, edges };
}

function detectPythonStatus() {
  return pythonEnv.diagnoseEnvironment();
}

function backupMemoryFiles(dir) {
  if (!fs.existsSync(dir)) return null;
  const entries = fs.readdirSync(dir).filter(f => ['nodes.jsonl', 'edges.jsonl', 'proposals.jsonl', 'meta.json'].includes(f));
  if (!entries.length) return null;
  const backupDir = path.join(dir, `.backup-${Date.now()}`);
  fs.mkdirSync(backupDir, { recursive: true });
  for (const f of entries) {
    const src = path.join(dir, f);
    if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(backupDir, f));
  }
  return backupDir;
}

function clearBuiltInDemoPapers(dataDir) {
  const wsFile = path.join(dataDir, 'workspace', 'papers.json');
  if (!fs.existsSync(wsFile)) return 0;
  const papers = JSON.parse(fs.readFileSync(wsFile, 'utf8'));
  const kept = papers.filter(p => p.lineageId || !require('./review_workspace').ReviewWorkspace.isDemoPaper(p));
  const removed = papers.length - kept.length;
  if (removed > 0) {
    const tmp = wsFile + '.tmp-' + Date.now();
    fs.writeFileSync(tmp, JSON.stringify(kept), { mode: 0o600 });
    fs.renameSync(tmp, wsFile);
  }
  return removed;
}

function listPacks({ store, dataDir } = {}) {
  const regFile = path.join(PACKS_DIR, 'registry.json');
  const registry = fs.existsSync(regFile) ? JSON.parse(fs.readFileSync(regFile, 'utf8')) : { schemaVersion: 1, packs: [] };
  const packs = (registry.packs || []).map(entry => {
    try {
      const { packMeta, nodes, edges } = readPackData(entry.id);
      const anchorCountMap = new Map();
      for (const e of edges) {
        if (['TRIGGERS_BLOCK', 'SATISFIES_PASS', 'IGNORED_WHEN'].includes(e.relation)) {
          anchorCountMap.set(e.targetId, (anchorCountMap.get(e.targetId) || 0) + 1);
        }
      }
      const criteriaCatalog = nodes
        .filter(n => n.nodeType === 'criterion' && (!n.status || n.status === 'active'))
        .map(c => ({
          id: c.id,
          severity: c.severity,
          content: c.content,
          triggerCondition: c.triggerCondition || '',
          anchorCount: anchorCountMap.get(c.id) || 0
        }));
      return {
        ...entry,
        ...packMeta,
        criteriaCatalog
      };
    } catch {
      return { ...entry, criteriaCatalog: [] };
    }
  });

  const memDir = store?.dir || dataDir || '';
  const diag = detectPythonStatus();
  const nodeCounts = store ? store.countByType() : {};
  return {
    currentStatus: {
      memoryDir: memDir,
      nodeCounts,
      totalNodes: store ? store.allNodes().length : 0,
      totalEdges: store ? store.allEdges().length : 0,
      pendingProposals: store ? Array.from(store.proposals.values()).filter(p => p.status === 'pending').length : 0,
      pythonReady: diag.pythonReady,
      pythonPath: diag.pythonPath,
      pythonVersion: diag.pythonVersion,
      pymupdfVersion: diag.pymupdfVersion,
      platform: diag.platform,
      arch: diag.arch,
      pythonHint: diag.hint,
      demoSeedDisabled: true
    },
    packs
  };
}

function selectPackClosure(nodes, edges, includeCriteriaIds, includeKeywords) {
  const idSet = Array.isArray(includeCriteriaIds) && includeCriteriaIds.length
    ? new Set(includeCriteriaIds.map(String))
    : null;
  const kwList = Array.isArray(includeKeywords) && includeKeywords.length
    ? includeKeywords.map(k => String(k).toLowerCase().trim()).filter(Boolean)
    : null;

  if (!idSet && !kwList) {
    return {
      nodes,
      edges,
      selectedCriteriaCount: nodes.filter(n => n.nodeType === 'criterion').length
    };
  }

  const criteria = nodes.filter(n => n.nodeType === 'criterion' && (!n.status || n.status === 'active'));
  const pickedCriteria = criteria.filter(c => {
    if (idSet && idSet.has(c.id)) return true;
    if (kwList) {
      const hay = `${c.content} ${c.triggerCondition || ''} ${c.passCondition || ''}`.toLowerCase();
      if (kwList.some(kw => hay.includes(kw))) return true;
    }
    return false;
  });

  const nodeById = new Map(nodes.map(n => [n.id, n]));
  const keepNodeIds = new Set(pickedCriteria.map(c => c.id));
  // 2-hop closure pulls in supporting episodes, stances, concepts, and concept-level exemptions
  // without pulling in unrelated unselected criteria via shared stances/concepts.
  for (let hop = 0; hop < 2; hop++) {
    const frontier = new Set(keepNodeIds);
    let grew = false;
    for (const e of edges) {
      if (frontier.has(e.sourceId) && !keepNodeIds.has(e.targetId)) {
        const nb = nodeById.get(e.targetId);
        if (nb && nb.nodeType !== 'criterion') {
          keepNodeIds.add(e.targetId);
          grew = true;
        }
      } else if (frontier.has(e.targetId) && !keepNodeIds.has(e.sourceId)) {
        const nb = nodeById.get(e.sourceId);
        if (nb && nb.nodeType !== 'criterion') {
          keepNodeIds.add(e.sourceId);
          grew = true;
        }
      }
    }
    if (!grew) break;
  }

  const keptNodes = nodes.filter(n => keepNodeIds.has(n.id));
  const keptEdges = edges.filter(e => keepNodeIds.has(e.sourceId) && keepNodeIds.has(e.targetId));
  return {
    nodes: keptNodes,
    edges: keptEdges,
    selectedCriteriaCount: pickedCriteria.length
  };
}

async function installPack({
  store,
  packId,
  mode = 'pack',
  includeCriteriaIds,
  includeKeywords,
  noDemo = false,
  clearDemoPapers = false,
  setupPython = false,
  force = false
} = {}) {
  if (!store) throw new Error('store is required');
  const resolvedMode = mode || (packId ? 'pack' : 'empty');

  let backupDir = null;
  let addedNodes = 0;
  let addedEdges = 0;
  let selectedCriteriaCount = 0;

  if (resolvedMode === 'empty') {
    const existingCount = store.allNodes().length;
    if (existingCount > 0 && !force) {
      throw new Error(`Memory store already contains ${existingCount} nodes; pass force: true to reset cleanly.`);
    }
    backupDir = backupMemoryFiles(store.dir);
    store.reset();
    fs.mkdirSync(store.dir, { recursive: true });
    fs.writeFileSync(store.metaFile, JSON.stringify({ schemaVersion: 1, createdAt: Date.now(), pack: null, counters: {} }, null, 2) + '\n', 'utf8');
  } else if (resolvedMode === 'pack') {
    if (!packId) throw new Error('packId is required when mode is "pack"');
    const { nodes, edges } = readPackData(packId);
    const subset = selectPackClosure(nodes, edges, includeCriteriaIds, includeKeywords);
    selectedCriteriaCount = subset.selectedCriteriaCount;

    if (force && store.allNodes().length > 0) {
      backupDir = backupMemoryFiles(store.dir);
      store.reset();
      fs.mkdirSync(store.dir, { recursive: true });
    }

    const hasForeignCollision =
      subset.nodes.some(n => {
        const cur = store.nodes.get(n.id);
        return cur && (cur.nodeType !== n.nodeType || cur.content !== n.content);
      }) ||
      store.allNodes().some(cur => cur.metadata?.packId && cur.metadata.packId !== packId);

    const mapId = id => (hasForeignCollision && !String(id).startsWith(`${packId}::`) ? `${packId}::${id}` : id);

    for (const node of subset.nodes) {
      const mappedId = mapId(node.id);
      if (!store.nodes.has(mappedId)) {
        const mappedNode = {
          ...node,
          id: mappedId,
          metadata: { ...(node.metadata || {}), packId }
        };
        store.putNode(mappedNode);
        addedNodes++;
      }
    }
    for (const edge of subset.edges) {
      const mappedEdge = {
        ...edge,
        id: mapId(edge.id),
        sourceId: mapId(edge.sourceId),
        targetId: mapId(edge.targetId)
      };
      if (!store.edges.has(mappedEdge.id) && store.nodes.has(mappedEdge.sourceId) && store.nodes.has(mappedEdge.targetId)) {
        store.putEdge(mappedEdge);
        addedEdges++;
      }
    }
  } else {
    throw new Error(`Unsupported mode: ${resolvedMode}`);
  }

  let noDemoMarker = null;
  if (noDemo) {
    fs.mkdirSync(store.dir, { recursive: true });
    noDemoMarker = path.join(store.dir, '.no-workspace-seed');
    fs.writeFileSync(noDemoMarker, '1\n', 'utf8');
  }

  let clearedDemoCount = 0;
  if (clearDemoPapers) {
    clearedDemoCount = clearBuiltInDemoPapers(store.dir);
  }

  let diag = detectPythonStatus();
  let pythonSetupRan = false;
  let pythonSetupDetail = null;
  if (setupPython && !diag.pythonReady) {
    pythonSetupDetail = pythonEnv.setupPythonVenv({ ingestorDir: INGESTOR_DIR, quiet: true });
    diag = detectPythonStatus();
    pythonSetupRan = true;
  }

  return {
    ok: true,
    mode: resolvedMode,
    packId: resolvedMode === 'pack' ? packId : null,
    backupDir,
    addedNodes,
    addedEdges,
    selectedCriteriaCount,
    totalNodes: store.allNodes().length,
    totalEdges: store.allEdges().length,
    noDemo: Boolean(noDemo),
    clearedDemoPapers: clearedDemoCount,
    pythonSetupRan,
    pythonSetupDetail,
    pythonReady: diag.pythonReady,
    pythonPath: diag.pythonPath,
    pythonVersion: diag.pythonVersion,
    pymupdfVersion: diag.pymupdfVersion,
    pythonHint: diag.hint
  };
}

module.exports = {
  PACKS_DIR,
  listPacks,
  installPack
};
