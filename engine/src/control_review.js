'use strict';

// Normalize only the search copy. Citations must come from an individual original block.
function mathText(text) {
  return text.normalize('NFKC')
    .replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu, '$1')
    .replace(/[−–]/g, '-').replace(/[∗⋆]/g, '*')
    .replace(/\\kappa\b/g, 'κ').replace(/\\(?:ast|star)\b/g, '*')
    .replace(/[_^{}]/g, '').replace(/(\p{L})\s+\*/gu, '$1*')
    .replace(/\*(?=is\b|denotes\b)/g, '* ').replace(/\s+/g, ' ').trim();
}

const roles = [
  {label:'feedback gain', pattern:'(?:(?:force|position|velocity)[ -]?)?feedback gain|proportional gain'},
  {label:'reference force', pattern:'reference force|force reference|force setpoint'}
];
const symbol = String.raw`(?<![\p{L}\d])(\p{L}[a-zA-Z\d]*\*?)(?![\p{L}\d])`;
const external = /\b(?:supplement(?:ary|al)?|supporting information|online appendix|accompanying code)\b/i;
const numeric = String.raw`[-+]?(?:\d+(?:\.\d+)?|\.\d+)`;

function definitions(text) {
  const result = [];
  for (const role of roles) {
    const noun = '(?:' + role.pattern + ')';
    const before = new RegExp(symbol + ' (?:is|denotes|represents) (?:the |a |an )?' + noun + '\\b','iu');
    const after = new RegExp('\\b' + noun + ' [(]?' + symbol,'iu');
    const name = (before.exec(text) || after.exec(text))?.[1];
    // Reject prose after a role name, e.g. "the feedback gain was tuned".
    if (name && (/^\p{L}$/u.test(name) || /[A-Z\p{Script=Greek}*\d]/u.test(name)))
      result.push({...role, name});
  }
  return result;
}

function availability(parameter, sentences) {
  const literal = parameter.name.replace(/\*/g,'\\*');
  const name = '(?<![\\p{L}\\d])' + literal + '(?![\\p{L}\\d])';
  const quantity = '(?:' + name + '|\\b(?:' + parameter.pattern + ')\\b)';
  const assignment = '\\s*(?:(?:is |was )?(?:set|fixed|chosen) (?:at|to)|=|:|of|is|was|equals|at|to)\\s*';
  const value = new RegExp(quantity + assignment + numeric, 'iu');
  const table = new RegExp('^' + name + '\\s+' + numeric + '(?:\\s|$)', 'iu');
  const range = new RegExp(quantity + '(?:\\s*(?:(?:was |is )?(?:tuned |varied |swept )?(?:∈|in|between|from))\\s*|' + assignment +
    ')\\[?\\s*' + numeric + '\\s*(?:,|to|and|-)\\s*' + numeric, 'iu');
  const derived = new RegExp(quantity + '\\s*(?:is |was )?(?:computed|derived|determined|updated) (?:from|by|as|using)\\b', 'iu');
  const mention = new RegExp(quantity, 'iu');
  let status = 'unknown';
  for (const sentence of sentences) {
    if (external.test(sentence) && mention.test(sentence))
      return 'external';
    if (range.test(sentence)) status = 'range';
    else if (value.test(sentence) || table.test(sentence) || derived.test(sentence)) return 'known';
  }
  return status;
}

function clippingRequest(definition, sentences) {
  // A symbolic clip interval can span several PDF blocks. A physical travel limit or
  // a safety cutoff alone does not determine a time-dependent command interval.
  const interval = definition.match(/\bclip(?:ping)?\b[^.]*?\[\s*([a-z])(-|min)\s*([a-z](?:,\s*[a-z])?)?\s*,\s*\1(?:\+|max)/i);
  if (!interval) return '';
  const [, base, lower, suffix=''] = interval;
  const pair = lower === '-' ? ['-', '+'] : ['min', 'max'];
  const limits = sentences.filter(s => /\b(?:clip(?:ping)?|saturat(?:ion|ed)|command bounds?)\b/i.test(s));
  if (limits.some(s => external.test(s) || /\[\s*[-+.\d]+\s*,\s*[-+.\d]+\s*\]|(?:defined|computed|determined|derived) (?:by|from|as)/i.test(s))) return '';
  const missing = pair.filter(sign => {
    const bound = base + sign + suffix.replace(/\s/g,'');
    return !sentences.some(s => s.replace(/\s/g,'').includes(bound+'='));
  });
  if (!missing.length) return '';
  const label = missing.length === 2 ? 'the clipping bounds' : 'the ' + (missing[0] === lower ? 'lower' : 'upper') + ' clipping bound';
  return 'Specify how ' + label + (missing.length === 2 ? ' are' : ' is') + ' obtained at each update.';
}

function controlFindings(manuscript, layout = {}) {
  const blocks = Object.entries(manuscript).map(([ref,raw]) => ({ref,raw,text:mathText(raw)}));
  const pages = Object.values(layout.pageText || {});
  const lines = [...Object.values(manuscript), ...pages].flatMap(t => t.split('\n'));
  const sentences = [...blocks.map(b => b.text), ...pages.map(mathText), ...lines.map(mathText)]
    .flatMap(t => t.split(/(?<=[.!?])\s+/));
  const externalSettings = sentences.some(s => external.test(s) && /(?:control(?:ler)?|feedback) (?:parameters|settings)\b/i.test(s));
  const findings = [];
  const seen = new Set();
  for (const [i, block] of blocks.entries()) {
    if (externalSettings || !/feedback|proportional gain/i.test(block.text)) continue;
    const parameters = definitions(block.text);
    if (!parameters.length) continue;
    const requests = [];
    const unknown = [];
    for (const parameter of parameters) {
      const status = availability(parameter, sentences);
      if (status === 'unknown') unknown.push(parameter.label + ' (' + parameter.name + ')');
      if (status === 'range') requests.push('Specify how ' + parameter.name + ' was selected within the reported range.');
    }
    if (unknown.length) requests.push('Report the ' + unknown.join(' and ') + ' used, or how ' +
      (unknown.length === 1 ? 'it' : 'each') + ' was set.');
    const continuation = [];
    if (/\bclip(?:ping)?\b[^.]*\[[^\]]*$/.test(block.text)) {
      for (const next of blocks.slice(i+1)) {
        continuation.push(next);
        if (next.text.includes(']')) break;
        if (next.text.includes('.')) { continuation.length = 0; break; }
      }
    }
    const clip = clippingRequest([block,...continuation].map(b=>b.text).join(' '),sentences);
    if (clip) requests.push(clip);
    const action = requests.join(' ');
    if (!action || seen.has(action)) continue;
    seen.add(action);
    const quote = block.raw.match(/[^.]*?(?:feedback|proportional)\s+gain[^.]*\./i)?.[0].trim() || block.raw;
    findings.push({anchor:block.ref, quote, refs:[block,...continuation].map(b=>b.ref),
      issue:'Reproducibility of the feedback update',
      action, reason:'The parameter definitions alone do not determine the command applied for a given measurement.',
      category:'reproducibility'});
  }

  const gate = blocks.find(b => /contact[ -]gat(?:e|ing)\b/i.test(b.text) &&
    /project|updat|command|feedback|control|enabl|appl/i.test(b.text));
  if (gate) {
    const details = sentences.filter(s => /contact[ -]gat(?:e|ing)\b|\bthe gate\b/i.test(s));
    const condition = details.some(s => /\b(?:threshold|when|if|whenever|exceeds|below|above|requires|triggered by)\b|[<>≥≤]/i.test(s));
    const effect = details.some(s => /\b(?:disables?|suppresses?|bypasses?|freezes?|enables?|switches?|skips?|holds?|scales?|prevents?)\b/i.test(s));
    if (!details.some(s=>external.test(s)) && !(condition && effect)) {
      const request = [];
      if (!condition) request.push('what condition activates the contact gate');
      if (!effect) request.push('how the gate changes the control update');
      const quote = gate.raw.match(/contact[\s-]+gat(?:e|ing)\b/i)?.[0] || gate.raw;
      findings.push({anchor:gate.ref, quote, refs:[gate.ref],
        issue:'Contact gating in the control update', action:'Specify ' + request.join(' and ') + '.',
        reason:'The activation rule and its effect determine which command is executed during contact.',
        category:'reproducibility'});
    }
  }
  return findings;
}

module.exports = {controlFindings};
