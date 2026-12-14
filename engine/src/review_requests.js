'use strict';

// Each request is checked against the full paper, independently of its siblings.
// The model splits noun lists. This second pass also handles combined imperatives
// returned by older reviewers. Keep dependent qualifiers on their parent request.
function splitRequests(text) {
  return text.split(/(?:[.;!?。！？]\s+|,?\s+(?:and|then)\s+)(?=(?:please\s+)?(?:give|state|clarify|report|provide|confirm|describe|define|specify|list|identify|explain|indicate|include|show|add|quantify|detail|说明|报告|列出|明确)\b)/iu)
    .map(t=>t.trim()).filter(Boolean)
    .map(t=>t.match(/^\p{Ll}/u) ? t[0].toUpperCase()+t.slice(1) : t);
}

const searchText = t => t.replace(/(\p{L})-\s*\n\s*(?=\p{L})/gu,'$1').replace(/(?<=\d),(?=\d)/g,'').replace(/\s+/g,' ').toLowerCase();
const numbers = t => t.match(/\d+(?:\.\d+)?/g) || [];
const countQuestion = /(?:number|count) of (?:independent |distinct |source )?(?:records|recordings)|how many (?:records|recordings)|(?:record|recording)[- ]count|(?:single|one|within)[- ]record\b/;
const recordAnswer = /\b(?:from|within|across|in|drawn from) (?:one|a single|two|three|four|five|six|seven|eight|nine|ten|\d+) (?:independent |distinct |source )?(?:records?|recordings?)\b/;
const duration = /\b(\d+(?:\.\d+)?)\s*(ms|s|seconds?)\b/;
const seconds = m => Number(m[1])/(m[2]==='ms'?1000:1);

// A single unambiguous answer to the SAME question can override a mistaken
// "unknown". Do not transfer a number from a different experiment or a
// similarly named measurement. A genuine conflict stays with the author audit.
function explicitAnswer(text, manuscript, refs) {
  const query = searchText(text);
  const matches = [];
  if (countQuestion.test(query) && !/split|selection|uncertainty|overlap|window|stride|spacing|forecast origins?|successive|how (?:were|was)|duration|length of|independence|per.record|(?:training|validation) records/.test(query)) {
    for (const [ref,quote] of Object.entries(manuscript)) {
      const passage = searchText(quote);
      if (!recordAnswer.test(passage)) continue;
      const ns=numbers(query);
      if (ns.length ? ns.every(n=>numbers(passage).includes(n)) : refs.includes(ref)) matches.push({ref,quote});
    }
  } else if (/\bcach(?:e|ed|ing)\b/.test(query) && !/prefix|frozen|ablation|memory size|latency|implementation|hardware|token|which|what else/.test(query)) {
    const d = query.match(duration);
    if (!d) return;
    for (const [ref,quote] of Object.entries(manuscript)) {
      const sentence = searchText(quote).split(/(?<=[.!?])\s+/).find(s=>/\ball (?:methods|models|policies|variants)\b/.test(s)
        && /\bcach(?:e|ed|ing)\b/.test(s) && s.match(duration) && seconds(s.match(duration))===seconds(d));
      if (sentence) matches.push({ref,quote});
    }
  }
  if (matches.length===1) return matches[0];
}

// A single trace may contain many overlapping windows. Descriptive errors do
// not assert independent draws. Keep a surviving window-layout question, but
// never manufacture a demand for extra independent runs or a confidence bound.
function withinRecordScope(comment,passage) {
  const text=searchText(passage);
  if (!/\bfrom (?:one|a single|1) (?:record|recording)\b/.test(text) ||
      !/\b(?:rmse|mae|error)\b/.test(text) ||
      /\b(?:generaliz\w*|independent|confidence|significan\w*|population)\b/.test(text) ||
      !/\b(?:overlapping windows|window overlap)\b/i.test(comment)) return;
  const parts=splitRequests(comment);
  const timing=parts.filter(q=>/\b(?:overlapping windows|window overlap)\b/i.test(q));
  if (!timing.some(q=>/target times|forecast origins|samples/i.test(q)) ||
      parts.some(q=>!timing.includes(q) && !/effective (?:number|sample size)|independent (?:evaluation )?units/i.test(q))) return;
  return {comment:'Specify how the evaluation times were spaced within the reported record and whether successive windows overlap.',
    rationale:'The spacing determines how much successive windows share data. The reported error describes this record.',
    severity:'TIER2_RADAR'};
}

const categories=new Set(['science','reproducibility','quantitative','submission','writing']);
const optional = category=>category==='submission'||category==='writing';
function classify({category,rule,severity,blockingReason,impact}) {
  category=categories.has(category)?category:'science';
  if (optional(category)) return {category,severity:'TIER2_RADAR'};
  // A historical BLOCK example is not itself a blocking rubric.
  const blocking=rule?.severity==='MUST_BLOCK' && severity==='MUST_BLOCK' &&
    typeof blockingReason==='string' && blockingReason.trim() && impact?.trim();
  return {category,severity:blocking?'MUST_BLOCK':
    severity==='TIER2_RADAR'||rule?.severity==='TIER2_RADAR'?'TIER2_RADAR':'SHOULD_RAISE'};
}
module.exports={splitRequests,explicitAnswer,classify,withinRecordScope};
