'use strict';

// Per-reading-cut lexical retrieval. The index has no authority to resolve a
// request. Only visible block addresses, never reconstructed text, are returned.
const path = require('node:path');
const child = require('node:child_process');
const PROGRAM = path.join(__dirname, '../../native/retrieval/target/release',
  process.platform === 'win32' ? 'advisor-search.exe' : 'advisor-search');

const stop = new Set(('a an the this that those these is are am be was were been being has have had ' +
  'for from with which where why above below following corresponding whether when what how where ' +
  'use uses using used also into each both with without may can could would should does do did over ' +
  'and not but all other under across between after before about only were here there show shows shown ' +
  'paper manuscript author study section chapter figure table result experiment experimental method ' +
  'report state give explain clarify provide please describe indicate specify discuss justify identify ' +
  'question answer detail verify check find related present propose proposed need more data system model sensor robot ' +
  'test trial measurement signal control time value sample condition group new same first second ' +
  '本文 研究 论文 结果 方法 实验 问题 说明 解释 给出 如何 是否 如图 这些').split(' '));

// A small bilingual scientific vocabulary for recall, not semantic equivalence
// proofs. Retain the original term too, so a literal match outranks a synonym.
const synonyms = new Map();
for (const line of [
  'velocity speed 速度 速率', 'displacement translation 位移', 'acceleration 加速度',
  'force 力量 受力', 'torque moment 扭矩 力矩', 'pressure 压力', 'stiffness rigidity 刚度',
  'friction 摩擦', 'deformation deflection 形变 变形', 'distance 距离',
  'feedback 反馈', 'controller 控制器', 'gain 增益', 'latency delay 延迟 时延',
  'frequency 频率', 'sampling sampled 采样', 'estimator estimation estimate estimated 估计',
  'hardware physical 实物 真机 硬件', 'simulation simulated simulator 仿真 模拟',
  'qualitative qualitatively 定性', 'quantitative quantitatively 定量',
  'calibration calibrate calibrated 标定 校准', 'accuracy precision 精度 准确率',
  'baseline comparator comparison compared 对照 基线', 'alternative 替代',
  'rationale reason motivation 动机 依据', 'mechanism cause causal 机制 原因',
  'training train trained 训练', 'testing 测试', 'evaluation evaluated evaluate 评测 评估',
  'validation validate validated 验证', 'split partition partitioned disjoint 划分 分割',
  'allocation allocated distribution distributed 分配 分布', 'dataset corpus 数据集',
  'repetition repeat repeated repetitions runs 重复 次数', 'denominator 分母',
  'uncertainty variance deviation 不确定性 方差', 'threshold cutoff 阈值',
  'panel subplot subfigure 子图', 'failure failed fails 失败', 'success successful 成功'
]) {
  const words = line.split(' ');
  for (const w of words) synonyms.set(w, words[0]);
}
const han = [...synonyms.keys()].filter(t => /\p{Script=Han}/u.test(t));
const compounds = new Map([
  ['real world', 'hardware'], ['physical robot', 'hardware'], ['held out', 'testing'],
  ['test set', 'testing'], ['training set', 'training'], ['sampling rate', 'frequency'],
  ['time lag', 'latency'], ['response time', 'latency']
]);

const units = new Map();
for (const line of [
  'N newton', 'mN millinewton', 'N·m Nm', 'm meter metre', 'mm millimeter millimetre',
  'cm centimeter centimetre', 's second', 'ms millisecond', 'μs microsecond',
  'rad radian', '° degree', 'Hz hertz', 'kHz kilohertz', 'MHz megahertz',
  'kg kilogram', 'g gram', 'Pa pascal', 'kPa kilopascal', 'MPa megapascal',
  'A ampere', 'V volt', 'W watt', 'rpm', '% percent', 'm/s', 'mm/s', 'rad/s',
  '°/s', 'm/s2', 'mm/s2', 'rad/s2', 'N/mm', 'N/m'
]) {
  const names = line.split(' ');
  for (const word of names) units.set(word, names[0]);
}
const number = /^[+\-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+\-]?\d+)?$/u;
const lexemes = /[+\-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+\-]?\d+)?|\p{Script=Han}+|(?:[\p{Script=Latin}\p{Script=Greek}°][\p{Script=Latin}\p{Script=Greek}\d]*)(?:[_/·][\p{Script=Latin}\p{Script=Greek}\d]+)*|%/gu;
const normalize = s => s.normalize('NFKC').replace(/[−﹣]/gu, '-').replace(/\^(?=\d)/gu, '')
  .replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu, '$1');
const stem = word => word.replace(/ies$/u, 'y').replace(/(?<![su])s$/u, '');
const quantity = word => word.replace(/^\+/u, '').replace(/(\.\d*?)0+$/u, '$1').replace(/\.$/u, '');

// Each term has a class. Generic numbers are weak, words earn IDF, and
// adjacent phrases, exact symbols and signed quantities are more specific.
const WEAK = 0, WORD = 1, PHRASE = 2, SYMBOL = 3;
function atom(word) {
  if (number.test(word)) return { n: quantity(word) };
  const unit = units.get(word) || units.get(stem(word.toLowerCase()));
  if (unit && word !== 'A' && word.toLowerCase() !== 'second') return { unit };
  if (/\p{Script=Han}/u.test(word)) return { han: word };
  if (/[_·/\d\p{Script=Greek}]/u.test(word) || /^(?:[A-Za-z][A-Z]|[Kk][pid])$/u.test(word)) return { symbol: word };
  const w = stem(word.toLowerCase());
  const concept = synonyms.get(w);
  return { w, concept, key: concept || w, useful: !stop.has(word.toLowerCase()) && !stop.has(w) && w.length > 2 };
}

// A cross-block feature belongs to every block which actually supplied it.
// No phrase crosses a sentence boundary, hidden block or page.
function tokenize(text, id, previous, emit) {
  const source = normalize(text);
  let end = 0;
  for (const m of source.matchAll(lexemes)) {
    const word = m[0];
    const a = atom(word);
    const gap = (previous?.tail || '') + source.slice(end, m.index);
    const put = (key, kind) => emit(id, key, kind);
    if (a.n) put('n:' + a.n, WEAK);
    if (previous?.n && ['A', 'second'].includes(word)) a.unit = units.get(word);
    if (a.unit) put('u:' + a.unit, previous?.n ? WEAK : WORD);
    if (a.symbol) put('s:' + a.symbol, SYMBOL);
    if (a.useful && a.w !== a.concept) put('w:' + a.w, WORD);
    if (a.concept) put('c:' + a.concept, WORD);
    if (a.han) {
      const chars = [...a.han];
      for (let j = 1; j < chars.length; j++) {
        const pair = chars[j - 1] + chars[j];
        if (!stop.has(pair)) put('h:' + pair, WORD);
      }
      for (const name of han) if (a.han.includes(name)) put('c:' + synonyms.get(name), WORD);
    }
    if (previous && /^[\s‐‑-]*$/u.test(gap)) {
      const pair = (key, kind) => emit(previous.id, key, kind, id);
      if (previous.n && a.unit) pair('q:' + previous.n + ':' + a.unit, SYMBOL);
      if (previous.w && a.w) {
        if (previous.useful && a.useful) pair('p:' + previous.key + ' ' + a.key, PHRASE);
        const concept = compounds.get(previous.w + ' ' + a.w);
        if (concept) pair('c:' + concept, WORD);
        if (previous.id !== id && /-\s*$/u.test(gap) && /^\p{Ll}/u.test(word)) {
          const joined = atom(previous.word + word);
          if (joined.useful && joined.w !== joined.concept) pair('w:' + joined.w, WORD);
          if (joined.concept) pair('c:' + joined.concept, WORD);
        }
      }
      if (previous.han && a.han) pair('h:' + previous.han.at(-1) + a.han[0], WORD);
    }
    previous = { ...a, id, word };
    end = m.index + word.length;
  }
  return previous?.id === id ? { ...previous, tail: source.slice(end) } : null;
}

function prepare(visible, queries) {
  const refs = Object.keys(visible).flatMap(ref => {
    const m = /^p([1-9]\d*)#(0|[1-9]\d*)$/u.exec(ref);
    return m && Number.isSafeInteger(+m[1]) && Number.isSafeInteger(+m[2]) &&
      typeof visible[ref] === 'string' && visible[ref].trim() ? [{ ref, page: +m[1], index: +m[2] }] : [];
  }).sort((a, b) => a.page - b.page || a.index - b.index);
  const byKey = new Map(refs.map((r, i) => [r.ref, i]));
  const dictionary = new Map();
  const pins = [];
  const rows = queries.map(q => {
    const pinned = new Set([q?.anchor, ...(Array.isArray(q?.refs) ? q.refs : [])].filter(k => byKey.has(k)));
    pins.push(pinned);
    const terms = new Map();
    for (const [s, weight] of [[q?.comment, 14], [q?.quote, 10], [q?.purpose, 7]]) {
      if (typeof s !== 'string') continue;
      tokenize(s, 0, null, (_, term, kind) => {
        if (!dictionary.has(term)) dictionary.set(term, dictionary.size);
        const id = dictionary.get(term);
        if (!terms.has(id)) terms.set(id, [id, weight, kind]);
      });
    }
    return { terms: [...terms.values()], pinned: [...pinned].map(k => byKey.get(k)) };
  });

  // Only terms in this batch need posting lists. Count the complete length
  // for BM25 even when a document has no occurrences of any requested term.
  const docs = refs.map(() => ({ len: 0, terms: [] }));
  const joins = new Map();
  function emit(i, term, _, j = i) {
    const id = dictionary.get(term);
    docs[i].len++;
    if (id !== undefined) docs[i].terms.push(id);
    if (i === j) return;
    docs[j].len++;
    if (id === undefined) return;
    docs[j].terms.push(id);
    if (!joins.has(id)) joins.set(id, []);
    joins.get(id).push([i, j]);
  }
  let prev = null;
  for (const [i, r] of refs.entries()) {
    if (refs[i - 1]?.page !== r.page || refs[i - 1]?.index + 1 !== r.index) prev = null;
    prev = tokenize(visible[r.ref], i, prev, emit);
  }
  return { docs, rows, refs, pins, joins };
}

// JS fallback for advisor-search. Sum in query order and quantize scores
// before sorting, so ties have stable manuscript order on either backend.
function rank(docs, rows) {
  const postings = new Map();
  let sum = 0;
  docs.forEach((d, i) => {
    sum += Math.max(d.len, 1);
    for (const t of d.terms) {
      if (!postings.has(t)) postings.set(t, new Map());
      const list = postings.get(t);
      list.set(i, (list.get(i) || 0) + 1);
    }
  });
  const n = docs.length, avg = sum / Math.max(n, 1);
  return rows.map(({ terms, pinned }) => {
    const exclude = new Set(pinned), scores = new Map();
    for (const [term, weight, kind] of terms) {
      const list = postings.get(term);
      if (!list) continue;
      const df = list.size;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      for (const [i, tf] of list) {
        if (exclude.has(i)) continue;
        if (!scores.has(i)) scores.set(i, { score: 0, useful: 0, specific: false });
        const a = scores.get(i);
        const norm = 1.2 * (0.35 + 0.65 * docs[i].len / avg);
        a.score += weight * [0.3, 1, 1.8, 2.5][kind] * idf * tf * 2.2 / (tf + norm);
        if (kind > WEAK && df * 4 <= n + 2) a.useful++;
        // A single wrapped word can legitimately occur in two blocks.
        if (kind === SYMBOL || kind === PHRASE && df * 2 <= n + 1 ||
            kind === WORD && (df <= 2 || df * 50 <= n)) a.specific = true;
      }
    }
    const ranked = [];
    for (const [i, a] of scores) {
      if (a.specific || a.useful >= 2) ranked.push([i, Math.round(a.score * 1000000)]);
    }
    ranked.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    return ranked.filter(r => r[1] >= ranked[0][1] * 0.72).map(r => r[0]);
  });
}

function native(docs, rows) {
  const input = JSON.stringify({ v: 1, docs, rows });
  const result = child.spawnSync(PROGRAM, [], {
    input, encoding: 'utf8', windowsHide: true, env: {}, timeout: 10000,
    maxBuffer: 1024 + rows.length * (4 + docs.length * (String(docs.length).length + 1))
  });
  if (result.error || result.status !== 0) throw Error('mentor_search_unavailable');
  const { v, hits } = JSON.parse(result.stdout);
  if (v !== 1 || !Array.isArray(hits) || hits.length !== rows.length) throw Error('mentor_search_invalid');
  hits.forEach((indices, j) => {
    const terms = new Set(rows[j].terms.map(t => t[0]));
    if (!Array.isArray(indices) || new Set(indices).size !== indices.length ||
        indices.some(i => !Number.isSafeInteger(i) || !docs[i]?.terms.some(id => terms.has(id)))) {
      throw Error('mentor_search_invalid');
    }
  });
  return hits;
}

function searchEvidence(visible, queries, { rust = true } = {}) {
  const { docs, rows, refs, pins, joins } = prepare(visible || {}, queries);
  let hits;
  if (docs.length && rows.length && (rust === true || rust === 'required')) {
    try { hits = native(docs, rows); }
    catch { if (rust === 'required') throw Error('mentor_search_unavailable'); }
  }
  hits ??= rank(docs, rows);
  return rows.map((row, j) => {
    const direct = new Set([...row.pinned, ...hits[j]]);
    const selected = new Set(direct);
    for (const [term] of row.terms) {
      for (const [a, b] of joins.get(term) || []) {
        if (direct.has(a) || direct.has(b)) { selected.add(a); selected.add(b); }
      }
    }
    return { refs: [...selected].map(i => refs[i].ref) };
  });
}

module.exports = { searchEvidence };
