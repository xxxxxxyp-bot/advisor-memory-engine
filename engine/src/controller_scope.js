'use strict';

// Search a normalized copy only. Every fact cites one intact source sentence.
const clean = text => text.normalize('NFKC')
  .replace(/(\p{L})-\s*\r?\n\s*(?=\p{Ll})/gu,'$1')
  .replace(/[‐‑–−]/g,'-').replace(/[∗⋆]/g,'*')
  .replace(/[_^{}]/g,'').replace(/(\p{L})\s+\*/gu,'$1*')
  .replace(/\*(?=is\b|denotes\b)/g,'* ').replace(/\s+/g,' ').trim();
const sentences = text => text.split(/(?<!\bEq\.)(?<!\bFig\.)(?<=[.!?])\s+(?=[A-Z])/u);
const hardware = /\b(?:hardware|real[- ]world|physical (?:trials|experiments))\b/i;
const simulation = /\bsimulat(?:ed|ions?|or)\b/i;
const forceTarget = /\b(?:force|load)\s*(?:set[- ]?point|target|reference)|\b(?:reference|target|commanded|desired)\s+(?:(?:fingertip|normal|contact|grip|grasp|closure)\s+)*(?:load|force)\b/i;
const forceSymbol = /\bF\s*\*|κ\s*F\b/;
const conditional = /\b(?:if|whether|where applicable|as applicable|if any|distinguish\w*|only when|when applicable|distinct from|different from|rather than)\b/i;
const dimensions = {N:'force',mN:'force',kN:'force',m:'length',cm:'length',mm:'length',rad:'angle',
  'm/s':'speed','mm/s':'speed','cm/s':'speed','rad/s':'angular speed'};

function subject(text, previous) {
  if (/^It\b/.test(text)) return previous;
  if (/^Both\b/.test(text)) return;
  const name = text.match(/^(?:The |A )?([\w-]+(?: [\w-]+)*?) (?:used|uses|employed|adopted|received|tracked|commanded|closed|was commanded|was driven|forces approached|operated|achieved|yielded|completed|met)\b/i)?.[1];
  return name && !/^(?:we|they|all|both|each|this|our|here|it)\b/i.test(name) ? name : undefined;
}

// A matching physical dimension is necessary but insufficient for a transfer.
// Keep e.g. a normal-load limit separate from a normal-load target.
function roleOf(dimension, before, after, sentence) {
  if (dimension === 'force') {
    if (/\b(?:withdrawal|protection|protective|safety|cutoff)\b/i.test(after) ||
        /\b(?:protection|safety|withdrawal) (?:threshold|limit)\b/i.test(before))
      return ['force','protection'];
    if (/\b(?:criteria|criterion|evaluation|qualification)\b/i.test(after) ||
        /\b(?:Flim|force limit|at most|not exceed|loads? (?:below|to exceed))\b/i.test(before))
      return ['force','qualification'];
    if (forceTarget.test(after) || forceTarget.test(before) ||
        /\bF\*\s*(?:=|was|is)/.test(before) ||
        /^(?:normal|tangential)\b/i.test(after) && /\breferences?\b/i.test(sentence))
      return [/^normal\b/i.test(after)?'normal force':/^tangential\b/i.test(after)?'tangential force':'force','setpoint'];
    if (/\b(?:peak|mean|measured|observed|recorded)\b.*\b(?:force|load)\b/i.test(before) ||
        /\b(?:measured|observed|recorded|peak) (?:force|load)\b/i.test(after))
      return ['force','measured-output'];
  }
  if (dimension === 'length') {
    if (/\b(?:closure|slider|travel|displacement) (?:limit|bound)\b/i.test(after+' '+before))
      return ['displacement','limit'];
    if (/\b(?:(?:slider|jaw|closure|position|stroke|displacement|travel) )+(?:reference|command|set[- ]?point|target)\b|\b(?:commanded|target|reference) (?:slider |jaw )?(?:position|displacement|stroke)\b/i.test(after+' '+before))
      return ['displacement','command'];
  }
  if (['speed','angular speed'].includes(dimension) && /\b(?:speed|rate) limits?\b/i.test(before+' '+after))
    return [dimension,'rate-limit'];
}

function controllerFacts(manuscript) {
  const facts = [];
  for (const [ref, raw] of Object.entries(manuscript)) {
    let previous;
    for (const quote of sentences(raw)) {
      const text = clean(quote);
      const controller = subject(text, previous);
      previous = controller;
      const platform = hardware.test(text) ? (simulation.test(text)?undefined:'hardware') :
        simulation.test(text)?'simulation':undefined;
      const source = {ref,quote,...(controller && {controller}),...(platform && {platform})};
      const values = [...text.matchAll(/(?<![\w.])(\d+(?:\.\d+)?)\s*(mN|kN|N|mm|cm|m|rad)(\s*\/\s*s)?\b(?![·/])/g)];
      for (const [i,m] of values.entries()) {
        const unit = m[2]+(m[3]?'/s':'');
        const dimension = dimensions[unit];
        const prev = values[i-1];
        const before = text.slice(prev ? prev.index+prev[0].length : 0, m.index)
          .split(/[,;]|\b(?:and|with|but)\b/i).at(-1).trim();
        const after = text.slice(m.index+m[0].length, values[i+1]?.index)
          .split(/[,;]|\b(?:and|with|but)\b/i)[0].trim();
        const type = roleOf(dimension, before, after, text);
        if (type) facts.push({...source, quantity:type[0], role:type[1], unit, dimension, value:Number(m[1])});
      }
      // Definitions do not imply numerical settings or identify the platform.
      for (const [,symbol,meaning] of text.matchAll(/(?<!\p{L})([A-Z] [a-z],\w+|[\p{L}][\p{L}\d]*(?:,\w+)?\*?) (?:is|denotes|represents) (?:the )?(reference force|force reference|force[- ]feedback gain|current slider command|mean measured normal force)\b/giu)) {
        const role = /gain/i.test(meaning)?'gain':/measured/i.test(meaning)?'measured-output':
          /command/i.test(meaning)?'command':'setpoint';
        const dimension = role==='gain'?null:role==='command'?'length':'force';
        facts.push({...source,quantity:meaning,symbol,role,dimension,unit:null});
      }
      const evaluated = text.match(/\b(?:assessed|tested|evaluated) ([A-Z][A-Z\d-]*)\b/)?.[1];
      if (platform && (evaluated || /\b(?:feedback|controllers?|policy|governor|governance)\b/i.test(text)) &&
          /\b(?:assessed|tested|evaluated|completed|met)\b/i.test(text) && !values.length)
        facts.push({...source,...(evaluated && {controller:evaluated}),quantity:'controller evaluation',role:'evaluation',unit:null});
    }
  }
  return facts;
}

function names(text, controller) {
  if (!controller) return false;
  const name = controller.toLowerCase().replace(/\b(?:the|gripper|controller|model|device|configuration)\b/g,'').trim();
  if (!name) return false;
  return name.split(/\s+/).some(word=>text.toLowerCase().split(/[^\p{L}\d-]+/u).includes(word));
}

function amountPattern(fact) {
  return String(fact.value).replace('.','\\.')+'\\s*'+fact.unit+'\\b(?![·/])';
}

function mentions(text, fact) {
  return new RegExp('(?:^|[^\\d.])'+amountPattern(fact)).test(text);
}

function displacementQuestion(sentence, comment, cited, facts) {
  if (!forceTarget.test(sentence) && !forceSymbol.test(sentence) &&
      !/\bset[- ]?point\b.*\b(?:N|newtons?)\b/i.test(sentence)) return;
  const commands = cited.filter(f=>f.role==='command' && f.dimension==='length' && f.unit);
  const named = commands.filter(f=>names(sentence,f.controller));
  const candidates = named.length ? named : commands;
  if (candidates.length!==1) return;
  const cmd = candidates[0];
  const requested = sentence.split(/\b(?:compar\w*|versus|relative to|unlike)\b/i)[0];
  const targets = cited.filter(f=>f.dimension==='force' && f.role==='setpoint' && f.unit);
  if (targets.some(f=>names(requested,f.controller) || mentions(requested,f))) return;
  // Require positive identification of the displacement command. An unrelated
  // position setting cited for comparison must not cancel a force-loop question.
  const dimensionMention = mentions(comment,cmd) &&
    /\b(?:slider|displacement|position|stroke|closure)\b/i.test(comment);
  if (!named.length && !dimensionMention &&
      !(targets.length===0 && /\b(?:closure|slider|position|displacement)\b/i.test(sentence))) return;
  if (facts.some(f=>f.role==='setpoint' && f.dimension==='force' && (
      f.controller && cmd.controller && f.controller===cmd.controller ||
      f.quote===cmd.quote || f.ref===cmd.ref && (!f.controller ||
        /\b(?:inner|additional|separate|outer) (?:force )?(?:loop|controller)\b/i.test(f.quote))))) return;
  const command = cmd.value+' '+cmd.unit+' displacement reference';
  return {
    kind:'displacement-command',
    text:'Describe how the controller tracked the '+command+'. If a separate force loop was active, specify its reference and gain.',
    reason:'The '+command+' specifies a position. The resulting contact force depends on the closure law and contact mechanics.',
    refs:[cmd.ref]
  };
}

function roleQuestion(sentence, cited) {
  if (!forceTarget.test(sentence) && !forceSymbol.test(sentence)) return;
  const matched = cited.filter(f=>f.dimension==='force' && f.unit && mentions(sentence,f));
  if (!matched.length || new Set(matched.map(f=>f.role)).size!==1) return;
  const fact = matched[0];
  const meaning = {protection:'a protection threshold',qualification:'an evaluation criterion',
    'measured-output':'a measured output'}[fact.role];
  if (!meaning) return;
  const value = fact.value+' '+fact.unit;
  const amount = amountPattern(fact);
  const term = '(?:(?:force|load)[- ](?:set[- ]?point|target|reference)|(?:target|reference|desired) (?:normal |fingertip |contact )?(?:force|load)|F\\*)';
  const assignment = new RegExp('(?:^|[^\\d.])'+amount+'\\s+'+term+'|'+term+'\\s*(?:(?:of|is|was|to|=)\\s*)?'+amount,'i');
  if (!assignment.test(sentence)) return;
  return {kind:'force-role', text:'State how contact load was controlled and identify any force reference actually used.',
    reason:'The stated '+value+' is '+meaning+'. It does not identify the commanded load.',refs:[fact.ref]};
}

function parameterTransfer(sentence, cited, facts, manuscript) {
  if (!forceSymbol.test(sentence) || !hardware.test(sentence)) return;
  const definition = facts.find(f=>f.symbol && forceSymbol.test(f.symbol) && !f.platform);
  const physical = cited.find(f=>f.platform==='hardware' && f.role==='evaluation');
  const simulated = facts.find(f=>f.platform==='simulation' && f.role==='evaluation');
  if (!definition || !physical || !simulated) return;
  // A shared symbol, explicit reuse statement or equation reference can
  // establish a real cross-platform link. Leave such cases to full review.
  for (const raw of Object.values(manuscript)) {
    const text = clean(raw);
    if (hardware.test(text) && (forceSymbol.test(text) ||
        /\b(?:same|shared|identical|reused|also used) (?:force[- ]feedback |closure )?(?:law|controller|update|parameters)|\bEq\.?\s*\(/i.test(text))) return;
  }
  return {
    kind:'feedback-transfer',
    text:'Specify the feedback law used on hardware. If the cited force update was used, give its reference and gain.',
    reason:'Separate simulation and hardware evaluations do not establish that the feedback law or its settings were shared.',
    refs:[physical.ref,simulated.ref,definition.ref]
  };
}

// Only infer an omitted middle group when both end groups have identical
// component order and the printed dimension accounts for every fingertip.
function forceVectors(manuscript, valid) {
  const vectors = {sim:[], hw:[]};
  for (const [ref,raw] of Object.entries(manuscript)) {
    if (!valid(ref)) continue;
    const text = clean(raw).replace(/\s/g,'').replace(/\\(?:cdots|dots)|…/g,'...');
    for (const [,key,body,size] of text.matchAll(/f(sim|hw)=\[([^\]]+)\][⊤T]?(?:∈R(\d+))?/gi)) {
      const tokens = body.match(/F[a-z],?\d+|\.\.\./gi);
      if (!tokens || body.replace(/F[a-z],?\d+|\.\.\.|,/gi,'')) return;
      vectors[key.toLowerCase()].push({ref,size:Number(size),items:tokens.map(s=>s.replace(',','').toLowerCase())});
    }
  }
  if (vectors.sim.length!==1 || vectors.hw.length!==1) return;
  const sim=vectors.sim[0], hw=vectors.hw[0], count=hw.items.length;
  if (!count || (hw.size && hw.size!==count) || !hw.items.every((s,i)=>s==='fn'+(i+1))) return;
  const omitted = sim.items.indexOf('...');
  if (omitted<0) {
    if ((sim.size && sim.size!==sim.items.length) ||
        sim.items.filter(s=>s.startsWith('fn')).join()!==hw.items.join()) return;
  } else {
    const first=sim.items.slice(0,omitted), last=sim.items.slice(omitted+1);
    if (!sim.size || sim.size!==first.length*count || count<3 || first.length!==last.length ||
        !first.includes('fn1') || new Set(first).size!==first.length ||
        !first.every((s,i)=>/^f[a-z]1$/.test(s) && last[i]===s.slice(0,-1)+count)) return;
  }
  return {refs:[sim.ref,hw.ref],count};
}

function vectorQuestion(text, vectors, refs) {
  if (!vectors?.refs.some(ref=>refs.has(ref)) ||
      !(hardware.test(text) && /\bsimulat(?:ed|ion|or)\b/i.test(text) && /\bforce\b/i.test(text) &&
        /\b(?:components?|indices|channels?|vectors?)\b/i.test(text) || /\bfsim\b/i.test(text) && /\bfhw\b/i.test(text)) ||
      !/\b(?:map(?:s|ping)?|correspond(?:s|ence)?|match(?:es)?)\b/i.test(text)) return;
  // Index identity answers neither timestamp alignment nor how signals were
  // processed. Decline the edit if there is anything beyond a mapping request.
  const words = text.toLowerCase().match(/[a-z]+|\d+/g);
  const countWord = 'zero one two three four five six seven eight nine ten'.split(' ')[vectors.count];
  if (words.some(w=>w!==countWord && w!==String(vectors.count) &&
      !/^(?:please|describe|give|state|identify|show|specify|explain|clarify|how|which|what|do|does|are|is|the|a|an|to|onto|for|from|between|and|of|each|in|on|simulat(?:ed|ion|or)|hardware|normal|radial|tangential|axial|force|components?|indices|index|channels?|vectors?|map(?:s|ping)?|correspond(?:s|ence)?|match(?:es)?|dimensional|d|fsim|fhw|fn)$/.test(w))) return;
  return {kind:'channel-correspondence',text:'',refs:vectors.refs,
    reason:'The hardware vector lists the same indexed normal components as the simulation vector. Channel identity alone does not establish temporal alignment or equivalent signal processing.'};
}

function pairedQuestion(text, refs, manuscript) {
  const request = text.match(/^(?:please )?(?:describe how|state whether|specify whether|clarify whether) (?:the )?(\d+) paired trials(?: were constructed: whether each pair)? shared (.+?)(?:,\s+and (how .+?))?[.?!]$/i);
  if (!request) return;
  const [,count,list,tail] = request;
  const evidence = [];
  for (const ref of refs) {
    const source = clean(manuscript[ref]);
    const trials = [...source.matchAll(/\b(\d+) paired\b[^.;]*?\btrials\b/gi)];
    if (trials.length!==1 || trials[0][1]!==count) continue;
    const match = source.match(/(?:^|[.;] )([^.;]*?) were matched(?=[.;]|$)/i);
    if (!match || /\b(?:not|except|only|partially|approximately)\b/i.test(match[1])) continue;
    evidence.push({ref,items:match[1].toLowerCase().split(/,\s*(?:and )?| and /)});
  }
  if (evidence.length!==1) return;
  const [matched] = evidence;
  const normalize = s=>s.toLowerCase().replace(/s$/,'');
  const items = list.split(/,\s*(?:and )?| and /);
  const open = items.filter(item=>!/^(?:target angles?|disturbances?)$/i.test(item) ||
    !matched.items.some(name=>normalize(name)===normalize(item)));
  if (open.length===items.length || !open.length && !tail) return;
  const join = open.length<3 ? open.join(' and ') : open.slice(0,-1).join(', ')+', and '+open.at(-1);
  const question = join ? 'state whether each pair shared '+join+(tail?'. Explain '+tail:'') : 'explain '+tail;
  return {kind:'paired-conditions',refs:[matched.ref],
    text:'For the '+count+' paired trials, '+question+'.',
    reason:'The matched conditions are listed. The remaining pairing details determine how comparable the two configurations were.'};
}

function applyControllerScope({records,accepted,manuscript,blocks,unreadPages=[],coverage}) {
  coverage.scopeEdits ??= [];
  if (unreadPages.length) return;
  const valid = ref=>typeof manuscript[ref]==='string' && (!blocks || blocks.has(ref));
  const facts = (coverage.controllerFacts||controllerFacts(manuscript)).filter(f=>valid(f.ref));
  const vectors = forceVectors(manuscript,valid);
  for (const [id,hit] of accepted) {
    const record = records.get(id);
    if (record?.status!=='keep' || !hit.comment || !valid(hit.anchor) ||
        !hit.quote || !manuscript[hit.anchor].includes(hit.quote) || ['local','visual'].includes(record.source) || hit.severity==='MUST_BLOCK') continue;
    const refs = new Set([hit.anchor,...(hit.refs||[])].filter(valid));
    const cited = facts.filter(f=>refs.has(f.ref));
    const before = hit.comment, edits = [];
    const sentencesAfter = sentences(before).map(original=>{
      const text = clean(original);
      const edit = vectorQuestion(text,vectors,refs) || pairedQuestion(text,refs,manuscript) ||
        (!conditional.test(text) && (displacementQuestion(text,before,cited,facts) ||
          roleQuestion(text,cited) || parameterTransfer(text,cited,facts,manuscript)));
      if (!edit) return original;
      edits.push(edit);
      return edit.text;
    });
    if (!edits.length) continue;
    const after = [...new Set(sentencesAfter.filter(Boolean))].join(' ');
    if (before===after) continue;
    const reason = [...new Set(edits.map(e=>e.reason))].join(' ');
    for (const edit of edits) for (const ref of edit.refs) refs.add(ref);
    hit.comment = after;
    hit.refs = [...refs].filter(valid);
    hit.rationale = reason;
    Object.assign(record,{refs:hit.refs,reason});
    if (!after) {
      for(const other of records.values())if(other.status==='merge'&&other.targetId===id){
        other.status='unverified';
        other.reason='The original merge target was answered. Verify the remaining question separately.';
        delete other.targetId;
      }
      accepted.delete(id);
      record.status='drop';
      delete record.criterionId;
    }
    coverage.scopeEdits.push({id,kind:edits[0].kind,before,after,reason,refs:hit.refs});
  }
}

module.exports = {controllerFacts, applyControllerScope};
