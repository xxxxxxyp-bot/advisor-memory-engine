#!/usr/bin/env node
/**
 * Advisor-Memory-Engine 初始化工具：
 *   - 默认纯净安装：初始化空记忆库（nodes.jsonl / edges.jsonl / proposals.jsonl），不强行灌入预训练领域数据。
 *   - 可选挂载领域包：传 --pack <id> 可挂载 packs/<id>/ 下的预训练领域判据与正反对比锚点（支持 --list-packs 查看）。
 *   - 真实导师模式：传 --no-demo 写入 .no-workspace-seed，总览页从零开始展示导师自己的真实论文队列。
 *   - 自动备份已有文件；若目标库已存在非空 nodes.jsonl，除非传 --force，否则绝不覆盖。
 *   - 可选（--setup-python）：为打包携带的 pdf-ingestor 创建隔离 .venv 并安装 pymupdf / pillow。
 */

import { existsSync, mkdirSync, copyFileSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pythonEnv = require('../engine/src/python_env.js');
const { DEMO_TITLES } = require('../engine/src/review_workspace.js');

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKS_DIR = join(PKG_ROOT, 'packs');
const INGESTOR_DIR = join(PKG_ROOT, 'pdf-ingestor');
const MEMORY_FILES = ['nodes.jsonl', 'edges.jsonl', 'proposals.jsonl', 'meta.json'];

function parseArgs(argv) {
  const opts = {
    memoryDir: join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'advisor-memory'),
    pack: '',
    empty: false,
    listPacks: false,
    noDemo: false,
    force: false,
    setupPython: false,
    skipSeed: false,
    clearDemo: false,
    doctor: false,
    postinstall: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--memory-dir' && argv[i + 1]) opts.memoryDir = resolve(argv[++i]);
    else if (a === '--pack' && argv[i + 1]) opts.pack = String(argv[++i]).trim();
    else if (a === '--empty') opts.empty = true;
    else if (a === '--list-packs') opts.listPacks = true;
    else if (a === '--no-demo') opts.noDemo = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--setup-python') opts.setupPython = true;
    else if (a === '--skip-seed') opts.skipSeed = true;
    else if (a === '--clear-demo') opts.clearDemo = true;
    else if (a === '--doctor') opts.doctor = true;
    else if (a === '--postinstall') opts.postinstall = true;
  }
  return opts;
}

function loadRegistry() {
  const regPath = join(PACKS_DIR, 'registry.json');
  if (!existsSync(regPath)) return { schemaVersion: 1, packs: [] };
  return JSON.parse(readFileSync(regPath, 'utf8'));
}

function countJsonl(filePath) {
  if (!existsSync(filePath)) return 0;
  return readFileSync(filePath, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0).length;
}

function backupExisting(memoryDir) {
  const existingEntries = readdirSync(memoryDir).filter((f) => !f.startsWith('.backup-') && !f.startsWith('.no-'));
  let backupDir = null;
  if (existingEntries.length > 0) {
    backupDir = join(memoryDir, `.backup-${Date.now()}`);
    mkdirSync(backupDir, { recursive: true });
    for (const f of existingEntries) {
      const src = join(memoryDir, f);
      if (statSync(src).isFile()) copyFileSync(src, join(backupDir, f));
    }
  }
  return backupDir;
}

function initEmptyMemory(memoryDir, force) {
  mkdirSync(memoryDir, { recursive: true });
  const existingNodes = join(memoryDir, 'nodes.jsonl');
  if (existsSync(existingNodes) && statSync(existingNodes).size > 0 && !force) {
    throw new Error(`目标记忆库已有数据：${existingNodes}（如需强制清空请传 --force）`);
  }
  const backupDir = backupExisting(memoryDir);
  writeFileSync(join(memoryDir, 'nodes.jsonl'), '', 'utf8');
  writeFileSync(join(memoryDir, 'edges.jsonl'), '', 'utf8');
  writeFileSync(join(memoryDir, 'proposals.jsonl'), '', 'utf8');
  writeFileSync(
    join(memoryDir, 'meta.json'),
    JSON.stringify({ schemaVersion: 1, createdAt: Date.now(), pack: null, counters: {} }, null, 2) + '\n',
    'utf8'
  );
  return { mode: 'empty', memoryDir, backupDir, nodesCount: 0, edgesCount: 0, criteriaCount: 0, proposalsCount: 0 };
}

function installPack(memoryDir, packId, force) {
  const safeId = packId.replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeId || safeId !== packId) {
    throw new Error(`无效的领域包 ID：${packId}`);
  }
  const packDir = join(PACKS_DIR, safeId);
  if (!existsSync(join(packDir, 'nodes.jsonl'))) {
    const available = loadRegistry().packs.map((p) => p.id).join(', ') || '无';
    throw new Error(`未找到领域包 "${packId}"（可用领域包：${available}）`);
  }
  mkdirSync(memoryDir, { recursive: true });
  const existingNodes = join(memoryDir, 'nodes.jsonl');
  if (existsSync(existingNodes) && statSync(existingNodes).size > 0 && !force) {
    throw new Error(`目标记忆库已有数据：${existingNodes}（如需强制覆盖请传 --force）`);
  }

  const backupDir = backupExisting(memoryDir);
  for (const fname of MEMORY_FILES) {
    const src = join(packDir, fname);
    if (existsSync(src)) copyFileSync(src, join(memoryDir, fname));
  }

  const nodesCount = countJsonl(join(memoryDir, 'nodes.jsonl'));
  const edgesCount = countJsonl(join(memoryDir, 'edges.jsonl'));
  const proposalsCount = countJsonl(join(memoryDir, 'proposals.jsonl'));
  const criteriaCount = readFileSync(join(memoryDir, 'nodes.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l))
    .filter((n) => n.nodeType === 'criterion' && !n._deleted).length;

  return { mode: 'pack', packId: safeId, memoryDir, backupDir, nodesCount, edgesCount, criteriaCount, proposalsCount };
}

function clearDemoPapersFromWorkspace(memoryDir) {
  const wsFile = join(memoryDir, 'workspace', 'papers.json');
  if (!existsSync(wsFile)) return 0;
  try {
    const papers = JSON.parse(readFileSync(wsFile, 'utf8'));
    if (!Array.isArray(papers)) return 0;
    const kept = papers.filter((p) => p?.lineageId || Boolean(p?.pdfPath) || !DEMO_TITLES.includes(p?.title));
    const removed = papers.length - kept.length;
    if (removed > 0) {
      writeFileSync(wsFile, JSON.stringify(kept), 'utf8');
    }
    return removed;
  } catch {
    return 0;
  }
}

function setupPythonVenv() {
  return pythonEnv.setupPythonVenv({ ingestorDir: INGESTOR_DIR });
}

function runDoctor() {
  const diag = pythonEnv.diagnoseEnvironment();
  console.log(JSON.stringify(diag, null, 2));
  if (!diag.ok) process.exitCode = 1;
}

function runPostinstall() {
  if (process.env.ADVISOR_SKIP_POSTINSTALL === '1' || process.env.CI === 'true') {
    return;
  }
  const defaultMemDir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'advisor-memory');
  const cleared = clearDemoPapersFromWorkspace(defaultMemDir);
  if (cleared > 0) {
    console.log(`[advisor-memory-engine] Removed ${cleared} built-in demo paper(s) from workspace (real PDFs preserved)`);
  }
  const diag = pythonEnv.diagnoseEnvironment();
  if (diag.pythonReady) {
    console.log(`[advisor-memory-engine] PDF Python/PyMuPDF ready: ${diag.pythonPath} (pymupdf ${diag.pymupdfVersion})`);
    return;
  }
  try {
    const res = pythonEnv.setupPythonVenv({ ingestorDir: INGESTOR_DIR, quiet: false });
    console.log(`[advisor-memory-engine] Configured PDF Python environment at ${res.python} (pymupdf ${res.pymupdfVersion})`);
  } catch (err) {
    console.warn(`[advisor-memory-engine] Optional Python/PyMuPDF auto-setup incomplete: ${err.message}`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.doctor) {
    runDoctor();
    return;
  }
  if (opts.postinstall) {
    runPostinstall();
    return;
  }
  if (opts.listPacks) {
    console.log(JSON.stringify(loadRegistry(), null, 2));
    return;
  }

  const summary = { ok: true };
  if (!opts.skipSeed) {
    summary.memory = opts.pack
      ? installPack(opts.memoryDir, opts.pack, opts.force)
      : initEmptyMemory(opts.memoryDir, opts.force);
  }
  if (opts.noDemo) {
    mkdirSync(opts.memoryDir, { recursive: true });
    const marker = join(opts.memoryDir, '.no-workspace-seed');
    writeFileSync(marker, '1\n', 'utf8');
    summary.noDemoMarker = marker;
  }
  if (opts.clearDemo) {
    summary.clearedDemoPapers = clearDemoPapersFromWorkspace(opts.memoryDir);
  }
  if (opts.setupPython) {
    summary.python = setupPythonVenv();
  } else {
    const diag = pythonEnv.diagnoseEnvironment();
    summary.pythonDetected = diag.pythonPath;
    summary.pythonReady = diag.pythonReady;
    summary.pymupdfVersion = diag.pymupdfVersion;
    if (diag.hint) summary.pythonHint = diag.hint;
  }
  console.log(JSON.stringify(summary, null, 2));
}

main();
