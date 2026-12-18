'use strict';

// The caller supplies only visible text blocks. Evidence must start inside
// the named block, continue without gaps and never leave its page.
const childProcess = require('node:child_process');
const path = require('node:path');
const PROGRAM = path.join(__dirname, '../../native/retrieval/target/release',
  process.platform === 'win32' ? 'advisor-trial.exe' : 'advisor-trial');
const present = s => typeof s === 'string' && /\P{White_Space}/u.test(s);

function prepare(manuscript, rows) {
  const runs = [], refs = [], positions = new Map(), queries = [], order = [];
  const candidates = [];
  rows.forEach((row, i) => {
    const { anchor, quote } = row || {};
    const m = typeof anchor === 'string' && /^(p[1-9]\d*)#(0|[1-9]\d*)$/.exec(anchor);
    if (m && Number.isSafeInteger(+m[2]) && present(quote)) {
      candidates.push({ i, anchor, page: m[1], block: +m[2], quote });
    }
  });
  // Start from the earliest relevant anchor per run. Many quotes on the
  // same page share one copy of the underlying visible text.
  for (const { i, anchor, page, block, quote } of candidates.sort((a, b) => a.block - b.block)) {
    if (!positions.has(anchor)) {
      const texts = [], keys = [];
      if (!Object.hasOwn(manuscript, anchor) || !present(manuscript[anchor])) continue;
      // A sign just before the anchor may live at the previous line end.
      // Include that context even if no other row cites the preceding block.
      const prev = page + '#' + (block - 1);
      const start = block && Object.hasOwn(manuscript, prev) && present(manuscript[prev]) ? block - 1 : block;
      for (let j = start; Number.isSafeInteger(j); j++) {
        const key = page + '#' + j;
        if (!Object.hasOwn(manuscript, key) || !present(manuscript[key])) break;
        positions.set(key, { run: runs.length, anchor: keys.length });
        keys.push(key);
        texts.push(manuscript[key]);
      }
      runs.push(texts);
      refs.push(keys);
    }
    order.push(i);
    queries.push({ ...positions.get(anchor), quote });
  }
  return { runs, refs, order, queries };
}

// JS fallback mirrors native/retrieval/src/mentor_spans.rs. Keep positions
// in UTF-16 units, including for supplementary Unicode characters.
function glyphs(blocks) {
  const s = [];
  blocks.forEach((text, block) => {
    let offset = 0, space = block > 0, wrap = space;
    for (const ch of text) {
      if (/\p{White_Space}/u.test(ch)) {
        space = true;
        wrap ||= ch === '\n';
      } else {
        if (space && s.length) s.push({ ch: ' ', block, offset, wrap });
        s.push({ ch, block, offset });
        space = wrap = false;
      }
      offset += ch.length;
    }
  });
  return s;
}

function intact(s, first, last) {
  const at = i => s[i]?.ch || ' ';
  const before = at(first - 1), prior = at(first - 2), after = at(last + 1);
  const sign = c => /[-−+±]/.test(c), decimal = c => /[.,]/.test(c);
  const digit = c => /[0-9]/.test(c), word = c => /[A-Za-z0-9]/.test(c);
  return !(digit(at(first)) && (digit(before) || sign(before) || (before === ' ' && sign(prior))
      || decimal(before))
    || decimal(at(first)) && (digit(before) || sign(before)) && digit(at(first + 1))
    || decimal(at(last)) && digit(at(last - 1)) && digit(after)
    || digit(at(last)) && (digit(after) || (decimal(after) && digit(at(last + 2)))
      || /[%‰°]/.test(after))
    || word(before) && word(at(first)) || word(at(last)) && word(after)
    || /[A-Za-z]/.test(at(last)) && /[\/²³⁻]/.test(after));
}

function find(s, { anchor, quote }) {
  const q = [...quote.match(/\P{White_Space}+/gu).join(' ')];
  const hyphen = j => s[j].ch === '-' && j > 0 && j + 2 < s.length && s[j + 1].wrap &&
    /\p{Alphabetic}/u.test(s[j - 1].ch) && /\p{Alphabetic}/u.test(s[j + 2].ch);
  for (let i = 0; i + q.length <= s.length; i++) {
    if (s[i].block > anchor) break;
    if (s[i].block !== anchor || s[i].ch !== q[0]) continue;
    let j = i, k = 0;
    while (j < s.length) {
      if (hyphen(j) && q[k] !== '-') j += 2;
      if (s[j].ch !== q[k]) break;
      if (++k === q.length) {
        if (!intact(s, i, j)) break;
        return { last: s[j].block, start: s[i].offset, end: s[j].offset + s[j].ch.length };
      }
      j += j > i && hyphen(j) && q[k] !== ' ' ? 2 : 1;
    }
  }
  return null;
}

function native(runs, queries) {
  const input = JSON.stringify({ v: 1, op: 'verify', runs, rows: queries });
  const result = childProcess.spawnSync(PROGRAM, [], {
    input, encoding: 'utf8', timeout: 10000, windowsHide: true, env: {},
    // Only three unsigned offsets per row are returned, never source text.
    maxBuffer: 1024 + 128 * queries.length
  });
  if (result.error || result.status !== 0) throw Error('mentor_spans_unavailable');
  const { v, matches } = JSON.parse(result.stdout);
  if (v !== 1 || !Array.isArray(matches) || matches.length !== queries.length) {
    throw Error('mentor_spans_invalid');
  }
  return matches;
}

function verifySpans(manuscript, rows, { rust = true } = {}) {
  const { runs, refs, order, queries } = prepare(manuscript || {}, rows);
  function render(matches, fromWorker = false) {
    const out = Array(rows.length).fill(null);
    matches.forEach((range, i) => {
      if (range === null) return;
      const { run, anchor } = queries[i], blocks = runs[run];
      const { last, start, end } = range;
      if (![last, start, end].every(Number.isSafeInteger) || last < anchor || last >= blocks.length ||
        start < 0 || start >= blocks[anchor].length || end <= 0 || end > blocks[last].length ||
        (last === anchor && end <= start)) throw Error('mentor_spans_invalid');
      const parts = blocks.slice(anchor, last + 1);
      parts[parts.length - 1] = parts[parts.length - 1].slice(0, end);
      parts[0] = parts[0].slice(start);
      const keys = refs[run].slice(anchor, last + 1);
      const quote = parts.join('\n');
      // A stale helper must not be able to substitute an unrelated excerpt.
      // Check only the returned slice, never rescan a page for another anchor.
      if (fromWorker && quote !== queries[i].quote) {
        const check = find(glyphs([quote]), { anchor: 0, quote: queries[i].quote });
        if (!check || check.start !== 0 || check.end !== quote.length) throw Error('mentor_spans_invalid');
      }
      out[order[i]] = { anchor: keys[0], refs: keys, quote };
    });
    return out;
  }
  if (queries.length && (rust === true || rust === 'required')) {
    try { return render(native(runs, queries), true); }
    catch {
      if (rust === 'required') throw Error('mentor_spans_unavailable');
    }
  }
  const sources = runs.map(glyphs);
  return render(queries.map(row => find(sources[row.run], row)));
}

module.exports = { verifySpans };
