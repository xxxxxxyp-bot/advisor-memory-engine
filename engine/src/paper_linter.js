'use strict';

// Keep policy, source locations and manuscript content separate. The worker
// receives integer measurements and flags only, including opaque hash groups.
const child = require('node:child_process');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const program = path.resolve(__dirname, '../../native/retrieval/target/release',
  process.platform === 'win32' ? 'paper-linter.exe' : 'paper-linter');

const defaults = Object.freeze({
  minFigureFontPt: 8, minCaptionRatio: 0, minImageDpi: 300,
  overflowTolerancePt: 0.5, checkDuplicates: true
});
const SCALE = 1000;
const kinds = ['text', 'figure', 'image'];

function requireValue(valid, field) {
  if (!valid) throw TypeError('Invalid paper linter ' + field);
}
function object(o) {
  return o !== null && typeof o === 'object' &&
    (Object.getPrototypeOf(o) === Object.prototype || Object.getPrototypeOf(o) === null);
}
function fixed(value, field, min = 1) {
  requireValue(Number.isFinite(value), field);
  const n = Math.round(value * SCALE);
  requireValue(n >= min && n <= 2147483647, field);
  return n;
}
function uint(value, field, min = 1) {
  requireValue(Number.isInteger(value) && value >= min && value <= 0xffffffff, field);
  return value;
}
function box(rect) {
  requireValue(Array.isArray(rect) && rect.length === 4, 'box');
  const b = Array.from(rect, n => fixed(n, 'box', -2147483648));
  requireValue(b[2] > b[0] && b[3] > b[1], 'box');
  return b;
}

// Partial overrides stay partial so saving a single preference never freezes
// unrelated defaults. Reject strings, unknown fields and hidden properties.
function validatePolicy(overrides = {}) {
  requireValue(object(overrides), 'policy');
  const result = {};
  for (const key of Reflect.ownKeys(overrides)) {
    const prop = Object.getOwnPropertyDescriptor(overrides, key);
    requireValue(Object.hasOwn(defaults, key) && prop.enumerable && 'value' in prop, 'policy field');
    const value = prop.value;
    if (key === 'checkDuplicates') {
      requireValue(typeof value === 'boolean', 'policy ' + key);
    } else {
      const min = key === 'minCaptionRatio' || key === 'overflowTolerancePt' ? 0 : 1;
      const n = fixed(value, 'policy ' + key, min);
      requireValue(value === n / SCALE, 'policy precision');
    }
    result[key] = value;
  }
  return result;
}

function prepare(pages) {
  requireValue(Array.isArray(pages) && pages.length > 0, 'pages');
  const numbers = new Set(), groups = new Map(), rows = [], locations = [];
  const coverage = { pages: pages.length, regions: 0, figures: 0, images: 0, text: 0 };
  for (const p of pages) {
    requireValue(object(p) && Array.isArray(p.regions), 'page');
    const num = uint(p.page, 'page number');
    requireValue(!numbers.has(num), 'duplicate page');
    numbers.add(num);
  }
  // First occurrence follows document order even when pages arrive in batches.
  for (const p of [...pages].sort((a,b) => a.page - b.page)) {
    const width = fixed(p.width, 'page width'), height = fixed(p.height, 'page height');
    const ids = new Set();
    for (const r of p.regions) {
      requireValue(object(r) && kinds.includes(r.kind), 'region');
      requireValue(typeof r.id === 'string' && /^[A-Za-z0-9._~-]+$/.test(r.id) && !ids.has(r.id), 'region id');
      ids.add(r.id);
      const row = { kind: kinds.indexOf(r.kind), width, height, rect: box(r.box) };
      const location = { page: p.page, region: r.id, box: [...r.box] };
      if (r.kind === 'figure') {
        coverage.figures++;
        if (r.min_font_pt != null) row.font = fixed(r.min_font_pt, 'min_font_pt');
        if (r.caption_font_pt != null) row.caption = fixed(r.caption_font_pt, 'caption_font_pt');
        if (r.font_estimated !== undefined) requireValue(typeof r.font_estimated === 'boolean', 'font_estimated');
        const method = r.method ?? (row.font == null ? 'unknown' : r.font_estimated ? 'raster' : 'vector');
        requireValue(['vector', 'raster', 'unknown'].includes(method), 'method');
        const estimated = method === 'raster' || r.font_estimated === true;
        const confidence = r.confidence ?? (row.font == null || method === 'unknown' ? 'unknown' : estimated ? 'medium' : 'high');
        requireValue(['high', 'medium', 'low', 'unknown'].includes(confidence), 'confidence');
        const samples = r.samples == null ? null : uint(r.samples, 'samples', 0);
        row.uncertain = method === 'unknown' || confidence === 'low' || confidence === 'unknown' || samples === 0;
        location.font = { method, estimated, confidence, samples };
        if (r.labels != null) {
          requireValue(Array.isArray(r.labels), 'figure labels');
          location.font.labels = r.labels.map(label => ({
            box: box(label.box).map(n => n / SCALE),
            fontPt: fixed(label.font_pt, 'label font') / SCALE
          }));
        }
        if (r.label_box != null) {
          box(r.label_box);
          location.font.box = [...r.label_box];
        }
        if (r.caption_box != null) {
          box(r.caption_box);
          location.font.captionBox = [...r.caption_box];
        }
      } else if (r.kind === 'image') {
        coverage.images++;
        const w = r.pixel_width, h = r.pixel_height;
        if (w != null) uint(w, 'pixel_width');
        if (h != null) uint(h, 'pixel_height');
        if (w != null && h != null) row.pixels = [w, h];
        if (r.hash != null) {
          requireValue(typeof r.hash === 'string' && /^(?:[a-f\d]{32}|[a-f\d]{40}|[a-f\d]{64})$/i.test(r.hash), 'image hash');
          const hash = r.hash.toLowerCase();
          if (!groups.has(hash)) groups.set(hash, groups.size + 1);
          row.group = groups.get(hash);
        }
      } else coverage.text++;
      rows.push(row);
      locations.push(location);
    }
  }
  coverage.regions = rows.length;
  return { rows, locations, coverage };
}

function ratio(n, d) {
  // Exact integer rounding even for unusually large image dimensions.
  return Number((n + BigInt(d) / 2n) / BigInt(d));
}
function fallback({ rows, policy: p }) {
  const out = [], groups = new Map();
  rows.forEach((r, index) => {
    const [x0, y0, x1, y1] = r.rect;
    const overflow = Math.max(-x0, -y0, x1 - r.width, y1 - r.height);
    if (overflow > p.overflowTolerancePt)
      out.push({ index, rule: 'page-overflow', observed: overflow, uncertain: false });
    function minimum(rule, observed, threshold) {
      const uncertain = observed == null || r.uncertain === true;
      if (uncertain || observed < threshold) out.push({ index, rule, observed: observed ?? null, uncertain });
    }
    if (r.kind === 1) {
      minimum('figure-font', r.font, p.minFigureFontPt);
      if (p.minCaptionRatio > 0) {
        const relative = r.font && r.caption ? ratio(BigInt(r.font * SCALE), r.caption) : null;
        minimum('figure-caption-ratio', relative, p.minCaptionRatio);
      }
    } else if (r.kind === 2) {
      const axis = (px, length) => ratio(BigInt(px) * BigInt(72 * SCALE * SCALE), length);
      const dpi = r.pixels ? Math.min(axis(r.pixels[0], x1 - x0), axis(r.pixels[1], y1 - y0)) : null;
      minimum('image-dpi', dpi, p.minImageDpi);
      if (!p.checkDuplicates) return;
      const rule = 'image-duplicate';
      if (r.group == null) out.push({ index, rule, observed: null, uncertain: true });
      else {
        const group = groups.get(r.group);
        if (!group) groups.set(r.group, { first: index, count: 1 });
        else out.push({ index, rule, observed: ++group.count, uncertain: false, first: group.first });
      }
    }
  });
  return out;
}

function run(request, rust) {
  if (rust) {
    try {
      const input = JSON.stringify(request);
      const res = child.spawnSync(program, [], { input, encoding: 'utf8', windowsHide: true,
        env: {}, timeout: 10000, maxBuffer: 1024 + 5 * Buffer.byteLength(input) });
      if (res.status !== 0 || res.error) throw Error();
      const output = JSON.parse(res.stdout);
      // A stale worker can silently omit rows. Verify the complete result,
      // including the first placement of each repeated image.
      if (output.v !== 1 || !isDeepStrictEqual(output.findings, fallback(request))) throw Error();
      return { backend: 'rust', findings: output.findings };
    } catch {
      if (rust === 'required') throw Error('paper_linter_unavailable');
    }
  }
  return { backend: 'js', findings: fallback(request) };
}

function lintPaper(pages, policy = {}, { rust = true } = {}) {
  requireValue([true, false, 'required'].includes(rust), 'backend');
  const effective = { ...defaults, ...validatePolicy(policy) };
  const { rows, coverage, locations } = prepare(pages);
  const scaled = Object.fromEntries(Object.entries(effective).map(([k,v]) =>
    [k, typeof v === 'number' ? Math.round(v * SCALE) : v]));
  const result = run({ v: 1, policy: scaled, rows }, rust);
  const rules = {
    'page-overflow': [effective.overflowTolerancePt, 'pt'],
    'figure-font': [effective.minFigureFontPt, 'pt'],
    'figure-caption-ratio': [effective.minCaptionRatio, 'ratio'],
    'image-dpi': [effective.minImageDpi, 'dpi'],
    'image-duplicate': [1, 'placements']
  };
  const findings = result.findings.map(({ index, rule, observed, uncertain, first }) => {
    const { font, ...location } = locations[index];
    const [threshold, unit] = rules[rule];
    const value = observed == null || rule === 'image-duplicate' ? observed : observed / SCALE;
    const finding = { rule, ...location, observed: value, threshold, unit, status: uncertain ? 'uncertain' : 'flag' };
    if (rule === 'figure-font' || rule === 'figure-caption-ratio') Object.assign(finding, font);
    if (first != null) finding.first = { ...locations[first] };
    return finding;
  });
  return { backend: result.backend, policy: effective, coverage, findings };
}

module.exports = { defaults, validatePolicy, lintPaper };
