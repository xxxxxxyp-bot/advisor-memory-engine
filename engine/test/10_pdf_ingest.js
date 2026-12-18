'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const check = require('node:assert/strict');
const { MemoryEngine } = require('../src/engine');
const pdfIngest = require('../src/pdf_ingest');

function makeAnnotatedTestPdf(dir) {
  const py = pdfIngest.findIngestorPython();
  const pdfPath = path.join(dir, 'sample_annotated.pdf');
  const pyCode = [
    'import pymupdf as fitz, sys',
    'doc = fitz.open()',
    'p = doc.new_page(width=595, height=842)',
    'p.insert_text((72, 120), "Real-robot force feedback was omitted in this tactile control benchmark.", fontsize=11)',
    'p.insert_text((72, 160), "Minor equation subscript typo on line 4.", fontsize=11)',
    'r = p.search_for("force feedback was omitted")[0]',
    'a = p.add_highlight_annot(r)',
    'a.set_colors(stroke=(0.95, 0.1, 0.1))',
    'a.set_info(content="Fatal hardware omission, must reject without real-robot force validation.")',
    'a.update()',
    'ink = p.add_ink_annot([[(70, 105), (420, 105), (420, 132)]])',
    'ink.set_colors(stroke=(0.95, 0.1, 0.1))',
    'ink.update()',
    'doc.save(sys.argv[1])',
    'doc.close()'
  ].join('\n');
  execFileSync(py, ['-c', pyCode, pdfPath]);
  return pdfPath;
}

describe('PDF 批注个人特征导入（Node 桥接与 DSH 工具）', () => {
  it('VLM 视觉结果解析会校验原文摘录并过滤图表误检', () => {
    const crop = {
      crop_id: 'doc_1:p1:ink0',
      doc_id: 'doc_1',
      doc_label: 'Paper',
      page: 1,
      nearby_text: 'Real-robot force feedback was omitted in this tactile control benchmark.'
    };
    const dropped = pdfIngest.parseVlmCropResult(JSON.stringify({ is_annotation_not_figure: false }), crop);
    check.equal(dropped, null);

    const parsed = pdfIngest.parseVlmCropResult(JSON.stringify({
      crop_id: crop.crop_id,
      is_annotation_not_figure: true,
      markup_type: 'cross_mark',
      transcribed_note: 'Missing real hardware force benchmark',
      target_manuscript_excerpt: 'Real-robot force feedback was omitted in this tactile control benchmark.',
      polarity_hint: 'BLOCK',
      severity_hint: 'MUST_BLOCK'
    }), crop, crop.nearby_text);
    check.ok(parsed);
    check.equal(parsed.excerpt_verified, true);
    check.equal(parsed.polarity_hint, 'BLOCK');
  });

  it('Delta 提案解析执行防过拟合与无效 targetCriterionId 降级守卫', () => {
    const bundle = {
      page_texts_index: { 'doc_1:p1': 'Minor equation subscript typo on line 4. Hardware reference absent.' },
      structured_annotations: [],
      visual_crops: [],
      paired_reviews: []
    };
    const reviewState = {
      stances: [{ id: 's0', content: '物理实证优先' }],
      cards: [{ criterion: { id: 'crit_0', content: '物理实证', severity: 'SHOULD_RAISE' } }]
    };
    const raw = JSON.stringify([
      {
        action: 'adopt',
        draftCriterion: { content: '严格检查下标排版 typo', severity: 'MUST_BLOCK' },
        evidenceEpisode: [{
          manuscriptExcerpt: 'Minor equation subscript typo on line 4.',
          reviewComment: 'Minor spelling typo in subscript',
          verdict: 'BLOCK',
          paperMeta: { doc_id: 'doc_1', page: 1 }
        }]
      },
      {
        action: 'supersede',
        targetCriterionId: 'missing_id',
        draftCriterion: { content: '要求补充对照方差', severity: 'MUST_BLOCK' },
        evidenceEpisode: [{
          manuscriptExcerpt: 'Hardware reference absent.',
          reviewComment: 'Would prefer variance table',
          verdict: 'LGTM',
          exception: true,
          paperMeta: { doc_id: 'doc_1', page: 1 }
        }]
      }
    ]);
    const drafts = pdfIngest.parseDeltaProposals(raw, bundle, reviewState, []);
    check.equal(drafts.length, 2);
    check.equal(drafts[0].draftCriterion.severity, 'TIER2_RADAR');
    check.equal(drafts[0].evidenceEpisode[0].excerptVerified, true);
    check.equal(drafts[1].action, 'adopt');
    check.equal(drafts[1].targetCriterionId, undefined);
    check.equal(drafts[1].draftCriterion.severity, 'SHOULD_RAISE');
    check.equal(drafts[1].evidenceEpisode[0].verdict, 'PASS');
    check.equal(drafts[1].evidenceEpisode[0].exception, true);
  });

  it('DSH 工具 advisor_ingest_pdf 端到端提取 PDF、兼容多模态回退并经审批生效', async () => {
    const dir = tmpDir('pdf-ingest-host');
    try {
      const memDir = path.join(dir, 'memory');
      const engine = await MemoryEngine.open({ dir: memDir });
      engine.store.putNode({
        id: 'criterion:base_hw',
        nodeType: 'criterion',
        severity: 'SHOULD_RAISE',
        status: 'active',
        content: 'Hardware validation is required for tactile force claims.',
        triggerCondition: 'Evaluated without hardware validation',
        passCondition: 'Report real-robot force validation'
      });
      await engine.close();

      const pdfPath = makeAnnotatedTestPdf(dir);
      const { apply } = await import('../../dsh/host.mjs');
      const tools = {}, routes = {}, cleanups = [], sections = {}, events = {};
      const llmCalls = [];
      const agent = { id: 'a', ctx: { inject: (_, cb) => cb({ on: () => {}, systemPrompt: { section: s => { sections[s.name] = s; } } }) } };
      const ctx = {
        agents: { list: () => [agent] },
        on: (k, f) => { events[k] = f; },
        inject: (_, f) => f(ctx),
        effect: f => { const d = f(); if (d) cleanups.push(d); },
        webServer: { register: r => { routes[r.path] = r; } },
        tools: { register: t => { tools[t.name] = t; } },
        get: k => k === 'llm'
          ? {
            async *stream(opts) {
              llmCalls.push(opts);
              const content = opts.messages?.[0]?.content || [];
              const hasPiImage = Array.isArray(content) && content.some(b => b.type === 'image');
              if (hasPiImage) throw new Error('unsupported image block format');
              const hasImageUrl = Array.isArray(content) && content.some(b => b.type === 'image_url');
              if (hasImageUrl) {
                yield {
                  type: 'text-delta',
                  text: JSON.stringify({
                    crop_id: 'any',
                    is_annotation_not_figure: true,
                    markup_type: 'underline_arrow',
                    transcribed_note: 'Red circle: real-robot force benchmark missing',
                    target_manuscript_excerpt: 'Real-robot force feedback was omitted in this tactile control benchmark.',
                    polarity_hint: 'BLOCK',
                    severity_hint: 'MUST_BLOCK'
                  })
                };
                return;
              }
              yield {
                type: 'text-delta',
                text: JSON.stringify([{
                  action: 'supersede',
                  targetCriterionId: 'criterion:base_hw',
                  draftCriterion: {
                    content: '实机触觉/力控实验必须包含真实机器人力反馈基准校验',
                    severity: 'MUST_BLOCK',
                    triggerCondition: '仅仿真无实机力反馈验证',
                    passCondition: '给出真实机器人物理力控基准对比'
                  },
                  evidenceEpisode: [{
                    manuscriptExcerpt: 'Real-robot force feedback was omitted in this tactile control benchmark.',
                    reviewComment: 'Fatal hardware omission, must reject without real-robot force validation.',
                    verdict: 'BLOCK',
                    paperMeta: { doc_id: 'doc_test', page: 1 }
                  }]
                }])
              };
            }
          }
          : { currentSelection: () => ({ provider: 'aliyun', model: 'deepseek-v4.1-flash-1017' }) }
      };

      apply(ctx, { dataDir: memDir });
      check.ok(tools.advisor_ingest_pdf);
      check.ok(tools.advisor_audit_pdf);
      check.equal(sections['advisor:memory'].text().includes('级别：MUST_BLOCK'), false);

      const auditRes = await tools.advisor_audit_pdf.execute({ inputPath: pdfPath });
      check.equal(auditRes.ok, true);
      check.equal(auditRes.pages, 1);
      check.deepEqual(Object.keys(auditRes).sort(), ['chapter_balance','duplicate_figures','ok','pages']);

      const res = await tools.advisor_ingest_pdf.execute({ inputPath: pdfPath });
      check.equal(res.dryRun, false);
      check.equal(res.stats.documents, 1);
      check.equal(res.submitted.length, 1);
      check.equal(res.submitted[0].action, 'supersede');
      check.equal(res.submitted[0].severity, 'MUST_BLOCK');
      // 确认多模态自动从 type:'image' 回退到 type:'image_url'
      check.ok(llmCalls.some(c => c.messages[0].content.some(b => b.type === 'image_url')));

      // 未审批前活跃图谱仍为旧 SHOULD_RAISE 规则
      check.equal(sections['advisor:memory'].text().includes('实机触觉/力控实验必须包含真实机器人力反馈基准校验'), false);

      // 审批后立即生效并清缓存
      tools.advisor_decide_proposal.execute({ id: res.submitted[0].id, approve: true });
      const rendered = sections['advisor:memory'].text();
      check.ok(rendered.includes('实机触觉/力控实验必须包含真实机器人力反馈基准校验'));
      check.ok(rendered.includes('级别：MUST_BLOCK'));

      for (const d of cleanups) await d();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
