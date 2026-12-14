'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { MemoryEngine } = require('../src/engine');
const { ReviewWorkspace } = require('../src/review_workspace');
const packs = require('../src/packs');
const pythonEnv = require('../src/python_env');
const retrieval = require('../src/retrieve');

function pythonBin() {
  const found = pythonEnv.findWorkingPython();
  if (found) return found.executable;
  const cands = [
    process.env.ADVISOR_PDF_INGEST_PYTHON,
    path.resolve(__dirname, '../../pdf-ingestor/.venv/bin/python'),
    path.resolve(__dirname, '../../../pdf-ingestor/.venv/bin/python')
  ].filter(Boolean);
  return cands.find(p => fs.existsSync(p)) || 'python3';
}

function makePdf(file, withAnnotation) {
  const py = [
    'import sys, pymupdf',
    'doc = pymupdf.open()',
    'page = doc.new_page()',
    'page.insert_text((72, 72), "Tactile manipulation baseline evaluation with 400 cycles.")',
    ...(withAnnotation ? [
      'page.add_highlight_annot(page.search_for("baseline evaluation")[0])',
      'page.add_text_annot((320, 72), "Missing baseline recalibration parity.")'
    ] : []),
    'doc.save(sys.argv[1])'
  ].join('\n');
  execFileSync(pythonBin(), ['-c', py, file]);
}

async function withDir(fn) {
  const dir = tmpDir('agent-setup');
  try { await fn(dir); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

describe('Conversational DSH Agent setup & history auto-discovery', () => {
  it('lists domain packs with criteria catalog and installs selective anchor closure without orphan edges', () => withDir(async dir => {
    const engine = await MemoryEngine.open({ dir });
    const listed = packs.listPacks({ store: engine.store, dataDir: dir });
    assert.equal(listed.currentStatus.totalNodes, 0);
    assert.deepEqual(listed.packs.map(p=>p.id).sort(),require('../../packs/registry.json').packs.map(p=>p.id).sort());
    const rob = listed.packs.find(p => p.id === 'robotics-embodied-ai');
    assert.ok(rob && rob.criteriaCatalog.length === 22);

    const pickedId = rob.criteriaCatalog[0].id;
    const partial = await packs.installPack({
      store: engine.store,
      packId: 'robotics-embodied-ai',
      includeCriteriaIds: [pickedId],
      noDemo: true
    });
    assert.equal(partial.ok, true);
    assert.equal(partial.selectedCriteriaCount, 1);
    assert.ok(partial.addedNodes > 1 && partial.addedNodes < 124);
    assert.equal(engine.store.allNodes().filter(n => n.nodeType === 'criterion').length, 1);
    assert.ok(fs.existsSync(path.join(dir, '.no-workspace-seed')));
    for (const e of engine.store.allEdges()) {
      assert.ok(engine.store.nodes.has(e.sourceId) && engine.store.nodes.has(e.targetId), 'No orphan edge allowed');
    }

    // Subsequent full pack install merges remaining nodes idempotently without duplicating already installed nodes
    const full = await packs.installPack({ store: engine.store, packId: 'robotics-embodied-ai' });
    assert.equal(full.totalNodes, 124);
    assert.equal(full.totalEdges, 102);
    assert.equal(engine.store.allNodes().filter(n => n.nodeType === 'criterion' && n.severity === 'MUST_BLOCK').length, 0);

    // Every registered domain pack loads cleanly with 0 orphan edges and 0 MUST_BLOCK
    for (const entry of listed.packs) {
      assert.ok(entry.criteriaCatalog.length >= 20, `Pack ${entry.id} has expected criteria`);
      await withDir(async pdir => {
        const pe = await MemoryEngine.open({ dir: pdir });
        const inst = await packs.installPack({ store: pe.store, packId: entry.id, noDemo: true });
        assert.equal(inst.ok, true);
        assert.equal(inst.totalNodes, entry.stats.nodes);
        assert.equal(inst.totalEdges, entry.stats.edges);
        assert.equal(pe.store.allNodes().filter(n => n.nodeType === 'criterion' && n.severity === 'MUST_BLOCK').length, 0);
        for (const e of pe.store.allEdges()) {
          assert.ok(pe.store.nodes.has(e.sourceId) && pe.store.nodes.has(e.targetId), `Orphan edge in ${entry.id}`);
        }
      });
    }
  }));

  it('clears built-in demo papers while preserving real uploaded PDFs and resets safely when forced', () => withDir(async dir => {
    const engine = await MemoryEngine.open({ dir });
    const ws = ReviewWorkspace.open(dir, { seed: true });
    ws.ensureSeeded();
    const realPdf = path.join(dir, 'sample.pdf');
    makePdf(realPdf, false);
    const real = await ws.importPdf({ buffer: fs.readFileSync(realPdf), filename: 'Student_Real.pdf' });
    assert.equal(ws.listSummaries().length, 11);

    const res = await packs.installPack({
      store: engine.store,
      packId: 'robotics-embodied-ai',
      clearDemoPapers: true,
      noDemo: true
    });
    assert.equal(res.clearedDemoPapers, 10);
    const remaining = ws.listSummaries();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, real.id);

    // Non-forced empty reset refuses when nodes exist; forced empty resets cleanly with backup
    await assert.rejects(packs.installPack({ store: engine.store, mode: 'empty', force: false }));
    const emptied = await packs.installPack({ store: engine.store, mode: 'empty', force: true });
    assert.equal(emptied.totalNodes, 0);
    assert.ok(emptied.backupDir && fs.existsSync(emptied.backupDir));
  }));

  it('registers advisor_list_packs, advisor_install_pack, advisor_discover_history, and batch advisor_ingest_pdf in host.mjs', () => withDir(async dir => {
    const { apply } = await import('../../dsh/host.mjs');
    const tools = new Map(), agent = { id: 'a', ctx: { inject: (_, cb) => cb({ on() {}, systemPrompt: { section() {} } }) } };
    const ctx = {
      agents: { list: () => [agent] },
      on() {},
      inject: (_, f) => f(ctx),
      effect: f => f(),
      tools: { register: t => tools.set(t.name, t) },
      webServer: { register() {} },
      get: k => k === 'llm'
        ? {
            async *stream() {
              yield {
                type: 'text-delta',
                text: JSON.stringify([{
                  action: 'adopt',
                  draftCriterion: { content: 'Verify baseline recalibration parity', severity: 'SHOULD_RAISE', triggerCondition: 'baseline without recalibration', passCondition: 'matched calibration' },
                  evidenceEpisode: [{ doc_id: 'd1', verdict: 'BLOCK', manuscriptExcerpt: 'baseline evaluation', reviewComment: 'Missing baseline recalibration parity.' }]
                }])
              };
            }
          }
        : { currentSelection: () => ({ provider: 'test', model: 'm' }) }
    };
    apply(ctx, { dataDir: dir });

    for (const name of ['advisor_list_packs', 'advisor_install_pack', 'advisor_discover_history', 'advisor_ingest_pdf']) {
      assert.ok(tools.has(name), 'Missing DSH tool: ' + name);
    }

    const histDir = path.join(dir, 'history_docs');
    fs.mkdirSync(histDir, { recursive: true });
    const annotatedPdf = path.join(histDir, 'paper_reviewed.pdf');
    const cleanPdf = path.join(histDir, 'paper_clean.pdf');
    const reviewMd = path.join(histDir, 'paper_reviewed.review.md');
    makePdf(annotatedPdf, true);
    makePdf(cleanPdf, false);
    fs.writeFileSync(reviewMd, 'Need baseline recalibration parity.\n', 'utf8');

    const scan = await tools.get('advisor_discover_history').execute({ rootPath: histDir });
    assert.equal(scan.ok, true);
    assert.deepEqual(scan.recommendedPdfPaths, [annotatedPdf]);
    assert.equal(scan.unannotatedPdfs.length, 1);

    const installed = await tools.get('advisor_install_pack').execute({
      packId: 'robotics-embodied-ai',
      includeKeywords: ['sim-to-real'],
      noDemo: true
    });
    assert.equal(installed.ok, true);

    const ingested = await tools.get('advisor_ingest_pdf').execute({
      inputPaths: scan.recommendedPdfPaths,
      dryRun: true
    });
    assert.equal(ingested.stats.documents, 1);
    assert.ok(ingested.stats.structured_annotations >= 2);
  }));

  it('reports cross-platform Python/PyMuPDF diagnostics and Windows/POSIX venv paths via --doctor', () => {
    assert.equal(pythonEnv.venvPythonPath('C:\\work\\venv', 'win32'), path.join('C:\\work\\venv', 'Scripts', 'python.exe'));
    assert.equal(pythonEnv.venvPythonPath('/tmp/venv', 'darwin'), path.join('/tmp/venv', 'bin', 'python'));
    const diag = pythonEnv.diagnoseEnvironment();
    assert.equal(diag.nodeOk, true);
    assert.equal(typeof diag.pythonReady, 'boolean');
    const setupBin = path.resolve(__dirname, '../../bin/setup-advisor.mjs');
    const cliDiag = JSON.parse(execFileSync(process.execPath, [setupBin, '--doctor'], { encoding: 'utf8' }));
    assert.equal(cliDiag.nodeOk, true);
    assert.equal(cliDiag.pythonReady, true);
    assert.ok(cliDiag.pymupdfVersion);
  });

  it('composes multiple packs without ID collisions and routes criteria via offline BM25 Top-K', () => withDir(async dir => {
    const engine = await MemoryEngine.open({ dir, retrieval: { recallAllActive: true, reviewTopK: 5 } });
    const first = await packs.installPack({ store: engine.store, packId: 'ai-systems-kernels', noDemo: true });
    assert.equal(first.ok, true);
    const second = await packs.installPack({ store: engine.store, packId: 'robotics-embodied-ai', noDemo: true });
    assert.equal(second.ok, true);

    const allCriteria = engine.store.allNodes().filter(n => n.nodeType === 'criterion' && n.status === 'active');
    assert.equal(allCriteria.length, 42);
    for (const e of engine.store.allEdges()) {
      assert.ok(engine.store.nodes.has(e.sourceId) && engine.store.nodes.has(e.targetId), 'No orphan edge across multi-pack merge');
    }

    // Re-installing the second pack stays idempotent
    const repeat = await packs.installPack({ store: engine.store, packId: 'robotics-embodied-ai', noDemo: true });
    assert.equal(repeat.addedNodes, 0);
    assert.equal(engine.store.allNodes().filter(n => n.nodeType === 'criterion').length, 42);

    // Offline BM25 Top-K routing: systems query vs robotics query
    const sysRes = await engine.recallReview('CUDA FlashAttention KV-cache kernel throughput latency');
    assert.equal(sysRes.cards.length, 5);
    const sysMatched = sysRes.cards.filter(c => c.criterion.metadata?.sub_domains?.includes('ai_systems_kernels')).length;
    assert.ok(sysMatched >= 3, `Expected >= 3 ai_systems_kernels criteria, got ${sysMatched}`);

    const robRes = await engine.recallReview('tactile dexterous grasping sim-to-real robot manipulation');
    assert.equal(robRes.cards.length, 5);
    const robMatched = robRes.cards.filter(c => c.criterion.metadata?.sub_domains?.includes('robotics_embodied_ai')).length;
    assert.ok(robMatched >= 3, `Expected >= 3 robotics_embodied_ai criteria, got ${robMatched}`);

    // Bilingual CJK 2-gram tokenization + guaranteed MUST_BLOCK preservation
    const zhTokens = retrieval.tokenizeLexical('基线对比与消融实验 CUDA');
    assert.ok(zhTokens.includes('基线') && zhTokens.includes('对比') && zhTokens.includes('消融') && zhTokens.includes('cuda'));

    const prop = engine.proposeEvolution({
      action: 'adopt',
      draftCriterion: {
        content: '必须报告硬件校准误差',
        severity: 'MUST_BLOCK',
        triggerCondition: '缺少真实传感器校准偏差验证',
        passCondition: '提供闭环传感器校准曲线'
      },
      evidenceEpisode: {
        doc_id: 'calib-doc',
        verdict: 'BLOCK',
        manuscriptExcerpt: 'Sensor calibration table omitted.',
        reviewComment: 'Missing hardware calibration verification.'
      }
    });
    engine.approveProposal(prop.id);

    const unrelated = await engine.recallReview('completely unrelated abstract category theory', { reviewTopK: 3 });
    assert.equal(unrelated.cards.length, 3);
    assert.equal(unrelated.cards[0].criterion.severity, 'MUST_BLOCK');
    assert.equal(unrelated.cards[0].criterion.content, '必须报告硬件校准误差');
  }));

  it('wires reviewTopK config default and advisor_recall topK override in host.mjs', () => withDir(async dir => {
    const { resolveConfig } = await import('../../dsh/config.mjs');
    assert.equal(resolveConfig({}).reviewTopK, 6);
    assert.equal(resolveConfig({ reviewTopK: 5 }).reviewTopK, 5);

    const { apply } = await import('../../dsh/host.mjs');
    const tools = new Map();
    const agent = { id: 'a', ctx: { inject: (_, cb) => cb({ on() {}, systemPrompt: { section() {} } }) } };
    const ctx = {
      agents: { list: () => [agent] },
      on() {},
      inject: (_, f) => f(ctx),
      effect: f => f(),
      tools: { register: t => tools.set(t.name, t) },
      webServer: { register() {} },
      get: () => ({ currentSelection: () => ({ provider: 'test', model: 'm' }) })
    };
    apply(ctx, { dataDir: dir, reviewTopK: 6 });

    await tools.get('advisor_install_pack').execute({ packId: 'ai-systems-kernels', noDemo: true });
    await tools.get('advisor_install_pack').execute({ packId: 'robotics-embodied-ai', noDemo: true });

    const defRecall = await tools.get('advisor_recall').execute({ query: 'CUDA kernel throughput KV-cache latency' });
    assert.equal(defRecall.cards.length, 6);

    const smallRecall = await tools.get('advisor_recall').execute({ query: 'robot tactile manipulation', topK: 3 });
    assert.equal(smallRecall.cards.length, 3);

    const allRecall = await tools.get('advisor_recall').execute({ query: 'robot tactile manipulation', topK: 0 });
    assert.equal(allRecall.cards.length, 42);
  }));
});
