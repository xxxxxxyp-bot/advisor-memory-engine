'use strict';
const assert = require('node:assert/strict');
const { lintPaper, defaults, validatePolicy } = require('../src/paper_linter');

const page = (page, ...regions) => ({ page, width: 612, height: 792, regions });
const figure = (id, props = {}) => ({ id, kind: 'figure', box: [12,20,180,120], ...props });
const image = (id, props = {}) => ({ id, kind: 'image', box: [12,20,84,164],
  pixel_width: 300, pixel_height: 600, hash: 'ab'.repeat(32), ...props });
function fixture() {
  return [
    page(2, image('img2', { pixel_height: 400 }), image('img3'),
      figure('1.2', { min_font_pt: 6.1, method: 'raster', font_estimated: true, confidence: 'low', samples: 3 })),
    page(1, { kind: 'text', id: 'text1', box: [-1,2,20,4], text: 'Private passage' },
      image('img1'), figure('1.1', { min_font_pt: 7, caption_font_pt: 10, label_box: [15,21,25,26],
        caption_box: [12,120,176,133], samples: 6, method: 'vector' }))
  ];
}
function suite(rust, test) {
  const lint = (pages, policy) => lintPaper(pages, policy, { rust });
  test('图内字号定位到标签，图注相对阈值可独立开启，正文不参与字号检查', () => {
    const pages = fixture(), original = JSON.stringify(pages);
    const result = lint(pages, { minCaptionRatio: 0.8 });
    assert.equal(result.backend, rust ? 'rust' : 'js');
    assert.deepEqual(result.coverage, { pages: 2, regions: 6, figures: 2, images: 3, text: 1 });
    const [overflow, absolute, relative] = result.findings;
    assert.equal(overflow.rule, 'page-overflow');
    assert.deepEqual(absolute, {
      rule: 'figure-font', page: 1, region: '1.1', box: [15,21,25,26],
      observed: 7, threshold: 8, unit: 'pt', status: 'flag', method: 'vector',
      estimated: false, confidence: 'high', samples: 6, captionBox: [12,120,176,133]
    });
    assert.deepEqual(relative, { ...absolute, rule: 'figure-caption-ratio', observed: 0.7, threshold: 0.8, unit: 'ratio' });
    assert.equal(lint(pages).findings.some(f => f.rule === 'figure-caption-ratio'), false);
    assert.equal(JSON.stringify(pages), original);
    assert.doesNotMatch(JSON.stringify(result), /Private passage|abababab/);
  });
  test('缺测、低置信度不报确定违规，OCR 必须保留估算标记，图片 DPI 不推断字号', () => {
    const result = lint([page(1,
      figure('3', { min_font_pt: 6, method: 'raster', confidence: 'medium' }),
      figure('4', { min_font_pt: 6, font_estimated: true, confidence: 'low' }),
      figure('5', { method: 'unknown', samples: 0 }),
      figure('6', { min_font_pt: 9, confidence: 'unknown' }),
      image('img', { hash: null, pixel_width: undefined })
    )]);
    assert.deepEqual(result.findings.map(f => [f.rule, f.observed, f.status, f.estimated]), [
      ['figure-font', 6, 'flag', true], ['figure-font', 6, 'uncertain', true],
      ['figure-font', null, 'uncertain', false], ['figure-font', 9, 'uncertain', false],
      ['image-dpi', null, 'uncertain', undefined], ['image-duplicate', null, 'uncertain', undefined]
    ]);
    assert.equal('pass' in result, false);
    assert.equal(lint([page(1)]).coverage.regions, 0);
    const [missing] = lint([page(1, figure('4', { min_font_pt: 9 }))], { minCaptionRatio: 0.75 }).findings;
    assert.equal(missing.status, 'uncertain');
    assert.equal(missing.observed, null);
  });
  test('低分辨率按较差方向计算，同图多次放置引用最早位置，关闭查重不影响 DPI', () => {
    const pages = fixture();
    pages[0].regions.push(image('img4', { hash: 'fe'.repeat(32), pixel_width: 150 }));
    const findings = lint(pages).findings.filter(f => f.rule.startsWith('image-'));
    assert.deepEqual(findings.map(f => [f.rule, f.region, f.observed, f.threshold]), [
      ['image-dpi','img2',200,300], ['image-duplicate','img2',2,1],
      ['image-duplicate','img3',3,1], ['image-dpi','img4',150,300]
    ]);
    for (const f of findings.filter(f => f.rule === 'image-duplicate'))
      assert.deepEqual(f.first, { page: 1, region: 'img1', box: [12,20,84,164] });
    assert.equal(lint(pages, { checkDuplicates: false }).findings.filter(f => f.rule.startsWith('image-')).length, 2);
  });
  test('阈值处不报错，越界以超出最多的方向为准，保留长文最后一个区域', () => {
    const body = Array.from({ length: 10000 }, (_, i) =>
      ({ id: 'text' + i, kind: 'text', box: [-0.5,0,612.5,792], text: 'x'.repeat(100) }));
    const pages = [page(1, ...body, image('img1'), figure('7', { min_font_pt: 8, caption_font_pt: 10 }))];
    assert.deepEqual(lint(pages, { minCaptionRatio: 0.8 }).findings, []);
    pages[0].regions.push({ ...body[0], id: 'end', box: [-1, -2, 617.25, 793] });
    const [last] = lint(pages).findings;
    assert.equal(last.region, 'end');
    assert.equal(last.observed, 5.25);
    assert.equal(last.threshold, 0.5);
  });
  test('政策只接受白名单字段和类型，局部覆盖不固化其余默认值', () => {
    assert.ok(Object.isFrozen(defaults));
    const patch = { minFigureFontPt: 6.5, overflowTolerancePt: 0, checkDuplicates: false };
    assert.deepEqual(validatePolicy(patch), patch);
    const p = [page(1, figure('1', { min_font_pt: 7 }))];
    assert.deepEqual(lint(p, patch).findings, []);
    assert.equal(lint(p).findings.length, 1);
    for (const bad of [null, [], '8', { minFigureFontPt: '8' }, { checkDuplicates: 1 },
      { minCaptionRatio: -1 }, { minImageDpi: 0 }, { minFigureFontPt: NaN },
      { minFigureFontPt: 7.1234 }, { overflowTolerancePt: Infinity }, { rule: 'custom' },
      { constructor: 1 }, { [Symbol('rule')]: 1 }, { get minImageDpi() { return 300; } },
      Object.create({ minImageDpi: 1 }), JSON.parse('{"__proto__":3}')]) {
      assert.throws(() => validatePolicy(bad), /policy/);
      assert.throws(() => lint(p, bad), /policy/);
    }
  });
  test('非法页、坐标、标签、测量值和模式会被拒绝', () => {
    for (const pages of [[], {}, [null], [page(0)], [page(1), page(1)], [{ ...page(1), width: 0 }],
      [page(1, figure('1'), figure('1'))], [page(1, figure('1', { kind: 'caption' }))],
      [page(1, figure('../1'))], [page(1, figure('1', { box: [0,1,0,4] }))],
      [page(1, figure('1', { label_box: [0,1,2,NaN] }))], [page(1, image('x', { pixel_width: -1 }))],
      [page(1, image('x', { hash: 'unknown' }))], [page(1, figure('1', { samples: 1.5 }))],
      [page(1, figure('1', { min_font_pt: -3 }))], [page(1, figure('1', { method: 'dpi' }))],
      [page(1, figure('1', { font_estimated: 'false' }))], [page(1, figure('1', { confidence: 'sure' }))]])
      assert.throws(() => lint(pages), /Invalid/);
    assert.throws(() => lintPaper([page(1)], {}, { rust: 'auto' }), /backend/);
  });
}
if (typeof describe === 'function') describe('Edition 14 本地格式检查', () => suite(false, it));
module.exports = { suite, fixture };
