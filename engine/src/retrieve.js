'use strict';
/**
 * 检索侧：向量召回 → 图扩展 → 重排 → 取前 N → 拼提示词。
 *
 * 几个关键行为：
 *   - 默认只召回 event 节点。实体/概念虽然也存了向量，但不直接进提示词，
 *     它们的作用是建图（可视化）和做子图扩展。
 *   - 相似度门限作用在「候选事件自身与查询的相似度」上，不是重排后的综合分。
 *     所以哪怕查询命中了某个实体，只要它关联的事件本身不像，仍然会被挡掉。
 *   - 重排是加权和，权重可配。
 */

const { cosine } = require('./vector');
const { TEMPLATES } = require('./prompts');
const { sameTexts } = require('./native_rank');
const { isFormattingOnly } = require('./review_scope');

const DEFAULTS = {
  recallAllActive: true,
  criterionFirst: false,
  reviewTopK: 0,
  keepMustBlock: true,
  topK: Infinity,
  hopDepth: 4,
  maxSubgraphNodes: Infinity,
  rerankTopN: 0,
  minSimilarity: 0.25,
  weights: {
    similarity: 0.5,
    importance: 0.3,
    recency: 0.2,
    customBonus: 0.3,
    decayRate: 0.01
  }
};

const LEXICAL_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'have', 'has',
  'had', 'not', 'but', 'can', 'could', 'will', 'would', 'should', 'may', 'might', 'their',
  'there', 'these', 'those', 'they', 'them', 'its', 'into', 'over', 'under', 'between',
  'through', 'across', 'more', 'most', 'such', 'than', 'then', 'also', 'only', 'using',
  'used', 'use', 'based', 'via', 'when', 'where', 'which', 'while', 'how', 'what',
  'both', 'each', 'other', 'some', 'all', 'any', 'been', 'being', 'does', 'did', 'done',
  'paper', 'method', 'approach', 'model', 'models', 'results', 'experiments', 'proposed',
  'propose', 'show', 'shows', 'shown', 'demonstrate', 'evaluate', 'evaluation', 'table',
  'figure', 'section', 'work', 'authors', 'however', 'although', 'whereas', 'because',
  'without', 'within', 'whether', 'about', 'well', 'high', 'large', 'two', 'one', 'three'
]);

const SEVERITY_PRIORITY = ['MUST_BLOCK', 'SHOULD_RAISE', 'TIER2_RADAR', 'IGNORE'];

/**
 * Extract lowercase ASCII terms (>= 3 chars, stopwords removed) and overlapping CJK bigrams
 * for zero-dependency cross-lingual criterion retrieval.
 */
function tokenizeLexical(text) {
  const s = String(text || '').toLowerCase();
  if (!s) return [];
  const out = [];
  const ascii = s.match(/[a-z0-9]{3,}/g);
  if (ascii) {
    for (const tok of ascii) {
      if (!LEXICAL_STOPWORDS.has(tok)) out.push(tok);
    }
  }
  const cjkRuns = s.match(/[\u4e00-\u9fff]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length === 1) {
        out.push(run);
        continue;
      }
      for (let i = 0; i < run.length - 1; i++) {
        out.push(run.slice(i, i + 2));
      }
    }
  }
  return out;
}

function buildCardText(card) {
  const c = card.criterion || {};
  const parts = [c.content, c.triggerCondition, c.passCondition];
  for (const e of card.evidence || []) {
    const nd = e.node || {};
    if (nd.nodeType === 'episode') {
      parts.push(nd.manuscriptExcerpt, nd.reviewComment);
    } else {
      parts.push(nd.content);
    }
  }
  return parts.filter(Boolean).join(' ');
}

function termFreqMap(tokens) {
  const tf = new Map();
  for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
  return tf;
}

function lexicalScores(cards, query) {
  const docs = cards.map(card => {
    const tokens = tokenizeLexical(buildCardText(card));
    return { tf: termFreqMap(tokens), len: Math.max(1, tokens.length) };
  });
  const df = new Map();
  let lenSum = 0;
  for (const d of docs) {
    lenSum += d.len;
    for (const tok of d.tf.keys()) df.set(tok, (df.get(tok) || 0) + 1);
  }
  const nDocs = docs.length;
  const avgDl = Math.max(1, lenSum / nDocs);
  const qTf = termFreqMap(tokenizeLexical(query));
  const k1 = 1.5;
  const b = 0.75;

  return docs.map(d => {
    let score = 0;
    for (const [tok, qcnt] of qTf.entries()) {
      const f = d.tf.get(tok) || 0;
      if (f <= 0) continue;
      const idf = Math.log((nDocs + 1.0) / ((df.get(tok) || 0) + 0.5)) + 1.0;
      const qWeight = 1.0 + Math.log1p(qcnt);
      const denom = f + k1 * (1.0 - b + b * (d.len / avgDl));
      score += idf * qWeight * ((f * (k1 + 1.0)) / denom);
    }
    return score;
  });
}

/**
 * Rank active review cards against a manuscript/chat query via BM25 lexical matching
 * (optionally blended with dense cosine similarity when queryVector is provided).
 * Always preserves MUST_BLOCK criteria when keepMustBlock is enabled.
 */
function rankReviewCardsLexical(cards, query, { topK = 10, keepMustBlock = true, queryVector = null } = {}, prepared) {
  const k = Number(topK);
  if (!Array.isArray(cards) || !cards.length) return [];
  if (!Number.isFinite(k) || k <= 0 || !String(query || '').trim()) return cards;

  const mustBlock = keepMustBlock ? cards.filter(c => c.criterion?.severity === 'MUST_BLOCK') : [];
  if (cards.length <= k && !queryVector?.length) return cards;

  // The store may change while an asynchronous worker scores the previous snapshot.
  // Match all current texts, then select from the live cards only.
  const rawBm25 = prepared && sameTexts(prepared.texts, cards.map(buildCardText))
    ? prepared.scores : lexicalScores(cards, query);
  const maxBm25 = rawBm25.reduce((a, b) => Math.max(a, b), 0);
  const ranked = cards.map((card, idx) => {
    let score = rawBm25[idx];
    if (queryVector?.length) {
      const cardNodes = [card.criterion, ...(card.evidence || []).map(e => e.node)].filter(Boolean);
      let maxCos = 0;
      for (const n of cardNodes) {
        if (n.reviewVector?.length === queryVector.length) {
          maxCos = Math.max(maxCos, cosine(queryVector, n.reviewVector));
        }
      }
      const normBm25 = maxBm25 > 0 ? score / maxBm25 : 0;
      score = normBm25 + Math.max(0, maxCos);
    }
    const sevRank = SEVERITY_PRIORITY.indexOf(card.criterion?.severity);
    return { card: { ...card, relevanceScore: Number(score.toFixed(4)) }, score, sevRank: sevRank === -1 ? 99 : sevRank, idx };
  });

  ranked.sort((a, b) => (b.score - a.score) || (a.sevRank - b.sevRank) || (a.idx - b.idx));

  const limit = Math.max(k, mustBlock.length);
  const pickedMap = new Map();
  for (const mb of mustBlock) {
    const match = ranked.find(r => r.card.criterion.id === mb.criterion.id);
    pickedMap.set(mb.criterion.id, match ? match.card : mb);
  }
  for (const r of ranked) {
    if (pickedMap.size >= limit) break;
    if (!pickedMap.has(r.card.criterion.id)) pickedMap.set(r.card.criterion.id, r.card);
  }

  const chosen = Array.from(pickedMap.values());
  chosen.sort((a, b) => SEVERITY_PRIORITY.indexOf(a.criterion.severity) - SEVERITY_PRIORITY.indexOf(b.criterion.severity));
  return chosen;
}

/**
 * 时间新近度：指数衰减，值域 (0,1]。
 * decayRate=0.01 的含义是「每天衰减 1%」，约 69 天后打对折。
 * 与维护期的 halfLifeDays 是两套东西：那个管的是「遗忘」，这个只管「排序偏好」。
 */
function recencyScore(timestampMs, nowMs, decayRate) {
  const days = Math.max(0, (nowMs - timestampMs) / 86400000);
  return Math.exp(-decayRate * days);
}

/**
 * 综合打分。
 * 手标记（custom）的记忆额外加分，用来实现「这条不许忘」。
 */
function scoreNode(node, similarity, nowMs, w) {
  const importance = Number.isFinite(node.importance) ? node.importance : 0.5;
  const recency = recencyScore(node.createdAt || nowMs, nowMs, w.decayRate);
  let score = w.similarity * similarity + w.importance * importance + w.recency * recency;
  if (node.custom) score += w.customBonus;
  return { score, similarity, importance, recency };
}

/**
 * 向量召回。
 * 扫 event 与 summary 节点 —— 实体/概念只用来建图和做子图扩展；
 * summary 是摘要层产出的长期主题，和事件一样直接进提示词。
 */
function recall(store, queryVec, topK) {
  const hits = [];
  for (const node of store.nodes.values()) {
    if (node.nodeType !== 'event' && node.nodeType !== 'summary') continue;
    if (!node.vector || node.vector.length !== queryVec.length) continue;
    hits.push({ node, similarity: cosine(queryVec, node.vector) });
  }
  hits.sort((a, b) => b.similarity - a.similarity);
  return hits.slice(0, Math.max(1, topK));
}

/**
 * 子图扩展：从种子节点出发，向外走 hopDepth 跳，收集沿途的 event 节点。
 * 用途是「虽然这条记忆本身不像，但它和像的那条有关系，也该带上」。
 *
 * 默认门限下，扩展进来的低相似度事件多半会被门限挡掉；
 * 若把 minSimilarity 调到 <= 0，扩展的效果立刻可见。
 */
function expand(store, seeds, hopDepth, maxNodes) {
  const visited = new Set(seeds.map((s) => s.node.id));
  const found = new Map(seeds.map((s) => [s.node.id, s]));
  if (hopDepth <= 0) return Array.from(found.values());

  let frontier = seeds.map((s) => s.node.id);
  for (let hop = 0; hop < hopDepth && frontier.length; hop++) {
    const next = [];
    for (const id of frontier) {
      for (const edge of store.edgesOf(id)) {
        const other = edge.sourceId === id ? edge.targetId : edge.sourceId;
        if (visited.has(other)) continue;
        visited.add(other);
        const node = store.getNode(other);
        if (!node) continue;
        if (node.nodeType === 'event' || node.nodeType === 'summary') {
          found.set(node.id, { node, similarity: 0, viaGraph: true });
          if (found.size >= maxNodes) return Array.from(found.values());
        }
        next.push(other);
      }
    }
    frontier = next;
  }
  return Array.from(found.values());
}

/** 人类可读的相对时间。 */
function humanizeAge(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return '刚刚';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}天前`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}个月前`;
  return `${Math.floor(mo / 12)}年前`;
}

function criterionFirstEnabled(opts) {
  const topK = Number(opts.reviewTopK);
  return opts.criterionFirst === true && Number.isFinite(topK) && topK > 0;
}

function activeReviewHeaders(store, headersOnly = false) {
  const nodes = headersOnly && store.reviewHeaders ? store.reviewHeaders() : store.allNodes();
  const stances = nodes.filter(n => n.nodeType === 'stance' && (!n.status || n.status === 'active') && !isFormattingOnly(n));
  // A failed approval can leave its deterministic criterion node in the graph.
  const applyingCriteria = new Set();
  for (const proposal of store.proposals.values()) {
    if (proposal.status === 'applying') applyingCriteria.add(proposal.id + ':criterion');
  }
  const criteria = nodes.filter(n => n.nodeType === 'criterion' && n.status === 'active' &&
    !applyingCriteria.has(n.id) && !isFormattingOnly(n));
  return { stances, criteria };
}

// Proposal extraction needs declarations alone, even when the graph has many cases.
function activeReviewCriteria(store) {
  return activeReviewHeaders(store, true).criteria.sort((a,b) =>
    SEVERITY_PRIORITY.indexOf(a.severity) - SEVERITY_PRIORITY.indexOf(b.severity));
}

function attachEvidence(store, card) {
  const {criterion} = card;
  const evidence = store.edgesOf(criterion.id).flatMap(edge => {
    if (edge.targetId === criterion.id && ['TRIGGERS_BLOCK','SATISFIES_PASS','IGNORED_WHEN'].includes(edge.relation))
      return [{relation:edge.relation, node:store.getNode(edge.sourceId)}];
    if (edge.sourceId === criterion.id && edge.relation === 'GROUNDED_IN')
      return [{relation:edge.relation, node:store.getNode(edge.targetId)}];
    return [];
  // A stored episode's content can be the manuscript excerpt. Only the
  // reviewer's comment determines whether it is a presentation preference.
  }).filter(({node}) => node && !isFormattingOnly(node.nodeType === 'episode' ? node.reviewComment : node));
  const missingVerdicts = ['BLOCK','PASS'].filter(
    verdict => !evidence.some(e => e.node.nodeType === 'episode' && e.node.verdict === verdict));
  return { ...card, evidence, missingVerdicts };
}

function collectReviewCards(store, query, opts) {
  const deferred = criterionFirstEnabled(opts);
  const { stances, criteria } = activeReviewHeaders(store, deferred);
  const cards = [];
  const vector = opts.queryVector;
  const filter = opts.recallAllActive === false && String(query || '').trim();
  for (const criterion of criteria) {
    // Neither lexical nor vector matching sees case text in the first stage.
    const card = deferred ? { criterion } : attachEvidence(store, { criterion });
    const required = deferred && opts.keepMustBlock !== false && criterion.severity === 'MUST_BLOCK';
    if (filter && !required) {
      const candidates = deferred ? [criterion] : [criterion, ...card.evidence.map(e => e.node)];
      if (!candidates.some(n => vector?.length && n.reviewVector?.length === vector.length &&
        cosine(vector, n.reviewVector) >= (opts.minSimilarity ?? DEFAULTS.minSimilarity))) continue;
    }
    cards.push(card);
  }
  return { stances, cards };
}

async function prepareNativeScores(store, query, opts, ranker, logger) {
  const topK = Number(opts.reviewTopK ?? DEFAULTS.reviewTopK);
  if (!Number.isFinite(topK) || topK <= 0 || !String(query || '').trim()) return;
  const { cards } = collectReviewCards(store, query, opts);
  if (cards.length <= topK) return;
  const texts = cards.map(buildCardText);
  try {
    const scores = await ranker.score(texts, query, LEXICAL_STOPWORDS);
    return { texts, scores };
  } catch {
    logger?.('native_rank_fallback', {});
  }
}

function reviewCards(store, query = '', opts = {}, prepared) {
  let { stances, cards } = collectReviewCards(store, query, opts);
  const vector = opts.queryVector;
  const topK = Number(opts.reviewTopK ?? DEFAULTS.reviewTopK);
  if (Number.isFinite(topK) && topK > 0 && String(query || '').trim() && cards.length > topK) {
    cards = rankReviewCardsLexical(cards, query, {
      topK,
      keepMustBlock: opts.keepMustBlock !== false,
      queryVector: vector
    }, prepared);
  } else {
    cards.sort((a,b) => SEVERITY_PRIORITY.indexOf(a.criterion.severity) - SEVERITY_PRIORITY.indexOf(b.criterion.severity));
  }
  if (criterionFirstEnabled(opts)) cards = cards.map(card => attachEvidence(store, card));
  return {stances, cards};
}

function renderCards({stances, cards}) {
  if (!stances.length && !cards.length) return '';
  const lines = ['## 导师核心立场', ...stances.map(n => '- ' + n.content), '', '## 活跃审稿判据'];
  for (const {criterion, evidence, missingVerdicts} of cards) {
    lines.push('', '### ' + criterion.content, '级别：' + criterion.severity,
      '触发条件：' + (criterion.triggerCondition || '未指定'), '放行条件：' + (criterion.passCondition || '未指定'));
    for (const {relation, node} of evidence) {
      lines.push('', '[' + relation + '] ' + ({TRIGGERS_BLOCK:'阻塞案例', SATISFIES_PASS:'放行 / LGTM',
        IGNORED_WHEN:'豁免条件', GROUNDED_IN:'判据依据'})[relation]);
      if (node.nodeType === 'episode') {
        lines.push('论文原文：', node.manuscriptExcerpt, '审稿评语：', node.reviewComment);
      } else lines.push(node.content);
    }
    if (missingVerdicts.length) lines.push('尚缺实证：' + missingVerdicts.join('、'));
  }
  return lines.join('\n');
}

function retrieve(store, queryVec, opts = {}, prepared) {
  const cfg = { ...DEFAULTS, ...opts, weights: { ...DEFAULTS.weights, ...(opts.weights || {}) } };
  const nowMs = opts.nowMs || Date.now();

  const seeds = recall(store, queryVec, cfg.topK);
  const expanded = expand(store, seeds, cfg.hopDepth, cfg.maxSubgraphNodes);

  // 扩进来的节点没有种子相似度，用它与查询的真实相似度补上更好
  const scored = [];
  for (const cand of expanded) {
    const sim = cand.viaGraph ? cosine(queryVec, cand.node.vector) : cand.similarity;
    if (sim < cfg.minSimilarity) continue;
    const { score, importance, recency } = scoreNode(cand.node, sim, nowMs, cfg.weights);
    scored.push({ node: cand.node, score, similarity: sim, importance, recency, viaGraph: !!cand.viaGraph });
  }

  scored.sort((a, b) => b.score - a.score);
  const picked = cfg.rerankTopN ? scored.slice(0, cfg.rerankTopN) : scored;

  const review = reviewCards(store, opts.query, {...cfg, queryVector:queryVec}, prepared);
  const included = new Set();
  for (const node of [...review.stances, ...review.cards.flatMap(c => [c.criterion, ...c.evidence.map(e => e.node)])]) {
    if (!included.has(node.id)) picked.push({node, viaGraph:true});
    included.add(node.id);
  }
  return {
    review,
    promptText: formatPrompt(picked.filter(i => ['event','summary'].includes(i.node.nodeType)), nowMs) + renderCards(review),
    items: picked,
    stats: {
      scanned: store.nodeCount(),
      seeds: seeds.length,
      expanded: expanded.length,
      passed: scored.length,
      returned: picked.length
    }
  };
}

/** 拼成给 LLM 看的提示词块。头部文案的作用是防止模型把记忆当成用户发言。 */
function formatPrompt(items, nowMs) {
  if (!items.length) return '';
  const header = TEMPLATES.retrievedMemoryHeader;
  const lines = items.map((it) => `- ${it.node.content}（${humanizeAge(nowMs - (it.node.createdAt || nowMs))}）`);
  return `${header}${lines.join('\n')}\n`;
}

module.exports = { criterionFirstEnabled, activeReviewHeaders, activeReviewCriteria, prepareNativeScores, reviewCards, renderCards, retrieve, recall, expand, formatPrompt, humanizeAge, recencyScore, scoreNode, tokenizeLexical, rankReviewCardsLexical, DEFAULTS };
