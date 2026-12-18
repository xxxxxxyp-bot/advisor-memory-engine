'use strict';

// Audit only the numeric premise of an existing comment. A matching number
// says nothing about the validity of the rest of the scientific criticism.
const childProcess = require('node:child_process');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const PROGRAM = path.join(__dirname, '../../native/retrieval/target/release',
  process.platform === 'win32' ? 'advisor-table.exe' : 'advisor-table');
const ref = /(?:\btable|\btab\.|表)\s*(\d+(?:\.\d+)*)(?![\w]|\.\d)/giu;
const clean = s => String(s ?? '').normalize('NFKC').replace(/[‑‐]/g, '-').replace(/\s+/g, ' ').trim();
const body = c => clean(typeof c === 'string' ? c : c?.comment ?? c?.text);
const unique = a => a.length === 1 ? a[0] : undefined;
const decimal = s => s.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const scalar = s => {
  if (typeof s !== 'string' && !Number.isFinite(s)) return null;
  const m = clean(s).match(/^(\d+(?:\.\d+)?)\s*%?(?:\s*\(\d+(?:\.\d+)?\s*[-–—,]\s*\d+(?:\.\d+)?\))?$/);
  return m && decimal(m[1]);
};

function referencedTables(comment) {
  return [...new Set([...body(comment).matchAll(ref)].map(m => 'Table ' + m[1]))];
}

function transcript(t) {
  try {
    const data = typeof t?.text === 'string' ?
      JSON.parse(t.text.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, '')) :
      t?.text ?? t;
    const id = clean(data.table_id);
    if (typeof data.table_id !== 'string' || id.match(ref)?.[0] !== id ||
        !Array.isArray(data.headers) || !Array.isArray(data.rows)) return;
    if (!Number.isInteger(t.page) || t.page < 1 || data.headers.length < 2 ||
        !data.headers.every(h => typeof h === 'string' && clean(h)) ||
        new Set(data.headers.map(h => clean(h).toLowerCase())).size !== data.headers.length) return;
    return { tableId: referencedTables(id)[0], page: t.page, headers: data.headers, rows: data.rows };
  } catch { return; }
}

function metricRow(label) {
  // The row threshold has physical units. The *cell* reports a percentage.
  // Do not read confidence levels, interval endpoints or other measures as cells.
  const m = clean(label).match(/^(.+?)\s+(\d+(?:\.\d+)?)\s*([\p{L}°µμ/²³]+)\s*\(\s*%\s*(?:,\s*\d+(?:\.\d+)?%\s*CI)?\s*\)\s*[↑↓]?$/iu);
  if (m) return { metric: m[1].toLowerCase(), threshold: decimal(m[2]), unit: m[3] };
}

function locatedTable(t, pages) {
  const page = unique(pages.filter(p => p?.pageNumber === t.page));
  if (!Array.isArray(page?.textBlocks)) return;
  const blocks = page.textBlocks.map((b, i) => ({
    ...b, sourceRef: 'p' + t.page + '#' + i, label: clean(b?.text),
    lines: String(b?.text ?? '').split(/\r?\n/).map(clean).filter(Boolean)
  }));
  const caption = b => {
    const id = b.label.match(ref)?.[0];
    return id && b.label.startsWith(id);
  };
  const heading = unique(blocks.filter(b => caption(b) && referencedTables(b.label)[0] === t.tableId));
  if (!heading) return;
  const start = blocks.indexOf(heading) + 1;
  const next = blocks.findIndex((b, i) => i >= start && caption(b));
  const area = blocks.slice(start, next < 0 ? undefined : next).filter(b =>
    [b.x, b.w, b.y, b.h].every(Number.isFinite) && b.w > 0 && b.h > 0);
  const [stub, ...headers] = t.headers;
  // The PDF may merge the stub and first data column into a single block.
  // The transcript's header order is never used as a positional lookup.
  const columns = [];
  for (const name of headers) {
    const h = unique(area.filter(b => b.label === clean(name) ||
      b.label === clean(stub) + ' ' + clean(name)));
    if (!h) return;
    columns.push({ name, left: h.x, right: h.x + h.w, top: h.y, sourceRef: h.sourceRef });
  }
  columns.sort((a, b) => a.left - b.left);
  if (columns.some((c, i) => i && c.left < columns[i - 1].right)) return;
  const rows = [];
  for (const r of t.rows) {
    if (typeof r?.[stub] !== 'string') continue;
    const label = clean(r[stub]);
    const parsed = metricRow(label);
    if (!parsed) continue;
    // A previous cell may share the text block with this label. Estimate
    // the first line of the label, never the first numeric token next to it.
    const positions = [];
    for (const b of area) {
      if (!b.label.endsWith(label)) continue;
      let i = b.lines.length - 1, length = b.lines[i].length;
      while (i > 0 && length < label.length) length += 1 + b.lines[--i].length;
      if (length !== label.length) continue;
      const height = b.h / b.lines.length;
      positions.push({ top: b.y + height * i, height, sourceRef: b.sourceRef });
    }
    const pos = unique(positions);
    if (!pos || columns.some(c => c.top >= pos.top)) return;
    rows.push({ ...parsed, ...pos, label, values: columns.map(c => scalar(r[c.name])) });
  }
  const observations = [];
  for (const b of area) {
    const value = scalar(b.label);
    const values = value != null ? [value] : b.lines.map(scalar);
    if (!values.length || values.includes(null)) continue;
    observations.push({ values, sourceRef: b.sourceRef, left: b.x, right: b.x + b.w,
      top: b.y, height: b.h / (value == null ? 1 : b.lines.length) });
  }
  return { columns, rows, observations };
}

function literal(s) {
  return new RegExp('(?<![\\p{L}\\d_-])' + clean(s).replace(/[.*+?^$()|[\]\\]/g, '\\$&') +
    '(?![\\p{L}\\d_-])', 'iu');
}

function tableAssertion(comment) {
  const text = body(comment);
  const table = text.match(ref)?.[0];
  if (!table || !text.startsWith(table)) return;
  return text.slice(table.length).match(/^\s+(?:lists|reports|shows|gives|indicates)\s+(.+)$/i)?.[1];
}

function claims(comment, { columns, rows }) {
  // Deliberately narrow grammar. Require a direct affirmative attribution,
  // one named column, one metric and one threshold/rate pair per conjunct.
  const assertion = tableAssertion(comment);
  if (!assertion) return [];
  let phrase = assertion.split(/,\s*(?:but|whereas|yet|however)\b|\.(?:\s|$)/i)[0];
  const name = unique(columns.filter(c => literal(c.name).test(phrase)));
  const metric = unique([...new Set(rows.map(r => r.metric))].filter(s => literal(s).test(phrase)));
  if (!name || !metric) return [];
  phrase = phrase.replace(literal(name.name), ' COLUMN ');
  const out = [];
  for (const piece of phrase.split(/\band\b/i)) {
    let s = piece.replace(literal(metric), ' ').replace(/['"“”‘’]/g, '')
      .replace(/\b(?:for\s+(?:the\s+)?)?COLUMN\b/g, ' ')
      .replace(/\b(?:at|next to|is|of)\b/gi, ' ');
    const rate = unique([...s.matchAll(/(\d+(?:\.\d+)?)\s*%(?:\s*\(\d+(?:\.\d+)?\s*[-–—,]\s*\d+(?:\.\d+)?\))?/g)]);
    if (!rate) return [];
    s = s.replace(rate[0], ' ').trim();
    const threshold = s.match(/^(\d+(?:\.\d+)?)\s*([\p{L}°µμ/²³]+)$/u);
    if (!threshold) return [];
    out.push({ column: columns.indexOf(name), metric, threshold: decimal(threshold[1]),
      unit: threshold[2], value: decimal(rate[1]) });
  }
  return out;
}

// Equivalent to advisor-table.rs. Multiple rows, ambiguous geometry, a
// vision/PDF discrepancy or a partial match all leave the comment undecided.
function resolve({ rows, columns, observations, claims }) {
  return claims.map(c => {
    const row = unique(rows.filter(r => r.metric === c.metric && r.threshold === c.threshold && r.unit === c.unit));
    if (!row || row.values[c.column] == null) return null;
    const hits = [];
    for (const [index, o] of observations.entries()) {
      const aligned = r => Math.abs(r.top - o.top) <= Math.min(r.height, o.height) * 0.5;
      const overlap = columns.filter(k => o.right > k.left && k.right > o.left);
      const i = overlap.indexOf(columns[c.column]);
      if (i < 0 || !aligned(row)) continue;
      if (rows.filter(aligned).length !== 1 || overlap.length !== o.values.length) return null;
      if (o.values.length > 1 && o.height > row.height * 1.5) return null;
      if (overlap.some((k, j) => row.values[columns.indexOf(k)] !== o.values[j])) return null;
      hits.push({ row: rows.indexOf(row), observation: index, matches: o.values[i] === c.value });
    }
    return unique(hits) ?? null;
  });
}

function run(jobs, rust) {
  if (rust) {
    try {
      const input = JSON.stringify({ v: 1, jobs }, (k, v) =>
        ['name', 'label', 'sourceRef'].includes(k) ? undefined : v);
      const p = childProcess.spawnSync(PROGRAM, [], { input, encoding: 'utf8', windowsHide: true,
        timeout: 10000, env: {}, maxBuffer: Buffer.byteLength(input) + 1024 });
      if (p.error || p.status !== 0) throw Error();
      const result = JSON.parse(p.stdout);
      // Missing evidence can only leave a comment open. Verify positive
      // proofs against this page before trusting an installed helper.
      if (result.v !== 1 || !Array.isArray(result.hits) || result.hits.length !== jobs.length ||
          result.hits.some((hits, i) => !Array.isArray(hits) || hits.length !== jobs[i].claims.length ||
            (!hits.includes(null) && !isDeepStrictEqual(hits, resolve(jobs[i]))))) throw Error();
      return result.hits;
    } catch {
      if (rust === 'required') throw Error('mentor_table_unavailable');
    }
  }
  return jobs.map(resolve);
}

function auditTableClaims({ comments = [], tables = [], pages = [], rust = true } = {}) {
  const results = comments.map(() => ({ status: 'unknown', cells: [] }));
  const parsed = tables.map(transcript).filter(Boolean);
  const jobs = [], pending = [], layouts = new Map();
  for (const [i, comment] of comments.entries()) {
    const tableId = unique(referencedTables(comment));
    if (!tableId) continue;
    const t = unique(parsed.filter(p => p.tableId === tableId));
    if (!t) continue;
    if (!layouts.has(t)) layouts.set(t, locatedTable(t, pages));
    const layout = layouts.get(t);
    if (!layout) continue;
    const items = claims(comment, layout);
    if (!items.length) continue;
    jobs.push({ ...layout, claims: items });
    pending.push({ i, tableId, page: t.page });
  }
  if (!jobs.length) return results;
  for (const [j, hits] of run(jobs, rust).entries()) {
    if (hits.includes(null)) continue;
    const { i, tableId, page } = pending[j];
    const job = jobs[j];
    const cells = hits.map((h, k) => {
      const c = job.claims[k], row = job.rows[h.row], column = job.columns[c.column];
      return { tableId, page, row: row.label, column: column.name, claim: c.value + '%',
        value: row.values[c.column] + '%', status: h.matches ? 'consistent' : 'contradicted',
        sourceRef: job.observations[h.observation].sourceRef, headerRef: column.sourceRef, rowRef: row.sourceRef };
    });
    if (new Set(cells.map(c => c.row)).size !== cells.length) continue;
    results[i] = { status: cells.some(c => c.status === 'contradicted') ? 'contradicted' : 'consistent', cells };
  }
  return results;
}

module.exports = { auditTableClaims, referencedTables, tableAssertion };
