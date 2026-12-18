'use strict';

// Context is supplementary reading, never a replacement for the verified
// quotation. Bind to the exact visible source before expanding either side.
const childProcess = require('node:child_process');
const path = require('node:path');
const PROGRAM = path.join(__dirname, '../../native/retrieval/target/release',
  process.platform === 'win32' ? 'advisor-context.exe' : 'advisor-context');
const keyPattern = /^(p[1-9]\d*)#(0|[1-9]\d*)$/;
const space = c => !!c && /\p{White_Space}/u.test(c);

function barrier(text) {
  if (typeof text !== 'string' || !text.trim()) return true;
  // A heading or an empty paragraph inside a merged PDF block is not a
  // license to link the prose on either side. Do not skip over the block.
  return text.trim().split(/\r?\n/u).some(line => {
    const s = line.trim();
    return !s ||
      /^(?:\d+|(?:chapter|section|appendix)\s+[\dA-Z]+\b.*|第[\d一二三四五六七八九十百]+[篇章节].*)$/iu.test(s) ||
      /^(?:\d+(?:\.\d+)*\.?|[IVXLCDM]+\.)\s+\p{Lu}[^.!?。！？]*$/u.test(s) ||
      /^(?:abstract|introduction|related work|background|methods?|methodology|materials and methods|experiments?|experimental (?:setup|design|evaluation|results)|results?(?: and discussion)?|summary|discussion|conclusions?|limitations|references|摘要|引言|前言|绪论|背景|相关工作|方法|实验(?:设置|方法|结果|验证)?|结果|讨论|结论|参考文献)[:：]?$/iu.test(s) ||
      /^(?:\p{Lu}[\p{L}-]*)(?:\s+(?:of|and|for|the|in|to|\p{Lu}[\p{L}-]*))+$/u.test(s) ||
      /^(?:fig(?:ure)?\.?|tab(?:le)?\.?)\s*\d+(?:\.\d+)*[:.]\s/iu.test(s);
  });
}

function prepare(visible, spans) {
  const pages = new Set();
  for (const s of spans) {
    const key = typeof s?.anchor === 'string' && keyPattern.exec(s.anchor);
    if (key) pages.add(key[1]);
  }
  const entries = [];
  for (const ref of Object.keys(visible)) {
    const m = keyPattern.exec(ref);
    if (m && pages.has(m[1]) && Number.isSafeInteger(+m[2])) {
      entries.push({ ref, page: m[1], index: Number(m[2]) });
    }
  }
  entries.sort((a, b) => a.page.localeCompare(b.page) || a.index - b.index);
  const lookup = new Map();
  let prev, run;
  for (const entry of entries) {
    const text = visible[entry.ref];
    if (barrier(text)) continue;
    if (prev?.page !== entry.page || prev.index + 1 !== entry.index) {
      run = { text: '', refs: [], starts: [] };
    }
    if (run.refs.length) run.text += '\n';
    lookup.set(entry.ref, { run, block: run.refs.length });
    run.refs.push(entry.ref);
    run.starts.push(run.text.length);
    run.text += text;
    prev = entry;
  }

  const runs = [], rows = [], order = [];
  spans.forEach((span, i) => {
    const pos = lookup.get(span?.anchor);
    if (!pos || !Array.isArray(span.refs) || !span.refs.length ||
        typeof span.quote !== 'string' || !/[\p{L}\p{N}]/u.test(span.quote)) return;
    const { run, block } = pos;
    const last = block + span.refs.length - 1;
    if (last >= run.refs.length || Array.from(span.refs).some((ref, j) => ref !== run.refs[block + j])) return;
    const left = run.starts[block], right = run.starts[last] + visible[run.refs[last]].length;
    const source = run.text.slice(left, right);
    const at = source.indexOf(span.quote);
    if (at < 0 || at >= visible[span.anchor].length || source.indexOf(span.quote, at + 1) >= 0) return;
    const start = left + at, end = start + span.quote.length;
    if (end <= run.starts[last]) return;
    if (run.id === undefined) {
      run.id = runs.length;
      runs.push(run);
    }
    rows.push({ run: run.id, start, end });
    order.push(i);
  });
  return { runs, rows, order };
}

// Pure JS companion to advisor-context. A number split at a line break,
// common scholarly abbreviations and personal initials do not end sentences.
const abbreviations = new Set('fig figs eq eqs tab tabs sec secs ch chap no nos vol pp p ref refs alg app dr mr mrs ms prof vs etc al e.g i.e cf approx incl resp'.split(' '));
function dot(s, i) {
  let left = i;
  while (left && /[A-Za-z.]/.test(s[left - 1])) left--;
  const token = s.slice(left, i).toLowerCase();
  let before = left - 1, after = i + 1;
  while (space(s[before])) before--;
  while (space(s[after])) after++;
  const digit = c => !!c && /[0-9]/.test(c);
  if (digit(s[i - 1]) && digit(s[after])) return false;
  if (digit(s[before]) && (token.length === 1 || token === 'ms')) return true; // e.g. 12 N.
  return token.length !== 1 && !token.includes('.') && !abbreviations.has(token);
}

function sentences(s) {
  const list = [];
  let start = 0;
  while (space(s[start])) start++;
  for (let i = start; i < s.length; i++) {
    if (!'.?!。！？'.includes(s[i])) continue;
    let end = i + 1;
    while (end < s.length && '"\'”’»」』）】)]}'.includes(s[end])) end++;
    if (s[i] === '.' && ((end < s.length && !space(s[end])) || !dot(s, i))) continue;
    if (s[i] !== '.' && end < s.length && '?!！？'.includes(s[end])) continue;
    if (i > start && !/[a-z,;:，、；：.?!。！？-]/.test(s[start])) list.push({ start, end });
    start = end;
    while (space(s[start])) start++;
    i = start - 1;
  }
  return list;
}

// Restrict optional context to a directly adjoining explanation with an
// explicit backward reference. Do not follow a chain of unrelated sentences.
function linked(s, range) {
  const t = s.slice(range.start, range.end).replace(/\p{White_Space}+/gu, ' ').toLowerCase();
  return /^(?:(?:(?:in|for|under|with|from|using|based on) )?(?:this|these|such) |specifically,|that is,|for example,|这意味着|这表明|在这|其中|具体而言|例如|由此|上述)/u.test(t);
}

function expand(run, row) {
  const list = run.sentences ??= sentences(run.text);
  let l = list.findIndex(r => r.start <= row.start && row.start < r.end);
  let r = list.findIndex(r => r.start < row.end && row.end <= r.end);
  if (l < 0 || r < l) return null;
  const adjacent = i => !/\P{White_Space}/u.test(run.text.slice(list[i].end, list[i + 1].start));
  for (let i = l; i < r; i++) if (!adjacent(i)) return null;
  if (l && adjacent(l - 1) && linked(run.text, list[l])) l--;
  if (r + 1 < list.length && adjacent(r) && linked(run.text, list[r + 1])) r++;
  const start = list[l].start, end = list[r].end;
  return start === row.start && end === row.end ? null : { start, end };
}

function native(runs, rows) {
  const input = JSON.stringify({ v: 1, runs: runs.map(r => r.text), rows });
  const result = childProcess.spawnSync(PROGRAM, [], {
    input, encoding: 'utf8', timeout: 10000, windowsHide: true, env: {},
    // Two offsets per result. No source text is returned by the subprocess.
    maxBuffer: 1024 + rows.length * 96
  });
  if (result.status !== 0 || result.error) throw Error('mentor_context_unavailable');
  const { v, ranges } = JSON.parse(result.stdout);
  if (v !== 1 || !Array.isArray(ranges) || ranges.length !== rows.length) throw Error('mentor_context_invalid');
  return ranges;
}

function expandContexts(visible, spans, { rust = true } = {}) {
  const { runs, rows, order } = prepare(visible || {}, spans);
  const out = Array(spans.length).fill(null);
  if (!rows.length) return out;
  let ranges;
  if (rust === true || rust === 'required') {
    try {
      ranges = native(runs, rows);
      // Do not trust a stale worker to enlarge the reading window.
      ranges.forEach((r, i) => {
        if (r === null) return;
        const expected = expand(runs[rows[i].run], rows[i]);
        if (!expected || r.start !== expected.start || r.end !== expected.end) throw Error('mentor_context_invalid');
      });
    } catch {
      if (rust === 'required') throw Error('mentor_context_unavailable');
      ranges = undefined;
    }
  }
  ranges ??= rows.map(row => expand(runs[row.run], row));
  ranges.forEach((range, i) => {
    if (!range) return;
    const { text, starts, refs } = runs[rows[i].run];
    const first = starts.findLastIndex(pos => pos <= range.start);
    const last = starts.findLastIndex(pos => pos < range.end);
    out[order[i]] = { refs: refs.slice(first, last + 1), quote: text.slice(range.start, range.end) };
  });
  return out;
}

module.exports = { expandContexts };
