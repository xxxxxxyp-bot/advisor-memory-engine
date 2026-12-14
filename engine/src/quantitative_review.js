'use strict';

// Work only with identified manuscript blocks. Sorted PDF text can corroborate a
// row but often interleaves columns, so it cannot create citations or new cells.
const clean = text => text.replace(/(\p{L})-\s*\r?\n\s*(?=\p{L})/gu,'$1').replace(/\s+/g,' ').trim();
const key = text => text.toLowerCase().replace(/[^a-z0-9]+/g,'');
const unique = values => [...new Set(values)];
const round = x => +x.toFixed(12);
const words = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const count = s => Number(s) || words.indexOf(s.toLowerCase());
const halfUnit = token => 0.5 * 10 ** -(token.split('.')[1]?.length || 0);

function sources(anchor, blocks) {
  return {anchor:anchor.ref,quote:anchor.raw,refs:unique([anchor,...blocks].map(b=>b.ref))};
}

// A displayed decimal stands for an interval half a unit in the last place
// either side of its face value, intersected with the physical F1 range.
function bounds(token) {
  const radius = halfUnit(token);
  return [Math.max(0,+token-radius), Math.min(1,+token+radius)];
}

function recoverF1(name,accuracy,macro,values,detailIndex,detail) {
  const n = values.length + 1;
  const cells = values.map(bounds);
  if (detailIndex >= 0) {
    const [low,high] = bounds(detail);
    const cell = cells[detailIndex];
    cell[0] = Math.max(cell[0],low);
    cell[1] = Math.min(cell[1],high);
    if (cell[0] > cell[1]) return null; // not the same series
  }
  const [min,max] = bounds(macro);
  const lower = round(n*min - cells.reduce((s,c)=>s+c[1],0));
  const upper = round(n*max - cells.reduce((s,c)=>s+c[0],0));
  const interval = lower>1 || upper<0 ? null : [Math.max(0,lower),Math.min(1,upper)];
  return {name,accuracy:+accuracy,macro:+macro,displayed:values,detail,interval};
}

function corroborated(block, numbers, layout) {
  const page = layout?.pageText?.[block.page];
  if (!page) return true;
  const pattern = new RegExp('(?:^|\\s)'+numbers.join(' ').replaceAll('.','\\.')+'(?![\\d.])');
  return page.split(/\r?\n/).some(line=>pattern.test(clean(line)));
}

function figureRows(figure, classes, axis, methods, layout) {
  const rows = [];
  let label;
  for (const b of figure) {
    if (b===axis) break;
    if (/^[a-z ]+$/i.test(b.text) && classes.some(c=>c.startsWith(key(b.text)))) label=b;
    const numbers = b.text.split(' ');
    if (numbers.length!==methods.length || !numbers.every(s=>/^(?:0?\.\d+|1\.0+|[01])$/.test(s))) continue;
    if (!label || !corroborated(b,numbers,layout)) return;
    rows.push({numbers,label,b});
    label=undefined;
  }
  if (rows.length!==classes.length || rows.some(({label},i)=>!classes[i].startsWith(key(label.text))) ||
      unique(rows.map(r=>key(r.label.text))).length!==classes.length) return;
  return rows;
}

function tableRows(table, methods, figure, layout) {
  // Accept one Accuracy (%) / Macro-F1 / optional named F1 header. Keep the
  // spelling of each decimal, including trailing zeroes used for rounding.
  const idx = table.findIndex(b=>/^accuracy\s*\(%\)/i.test(b.text));
  if (idx<0) return;
  const text = table.slice(idx).map(b=>b.text).join(' ');
  const header = text.match(/^Accuracy\s*\(%\)\s*(?:(\w+)[- ]class\s+)?macro[- ]?F1\b(?:\s+([a-z]+)\s+F1\b)?/i);
  if (!header) return;
  const legend = new Map();
  for (const b of figure) {
    for (const [,code,name] of b.text.matchAll(/(?:^|[,;]\s*)(\w+):\s*([^,;]+)/g)) legend.set(code,key(name));
  }
  const rows = new Map();
  let rest = text.slice(header[0].length);
  for (let i=0; i<methods.length; i++) {
    const m = rest.match(/^\s+([a-z][a-z\-–+ ]*?)\s+(\d+(?:\.\d+)?)%?\s+(0?\.\d+|1\.0+)(?:\s+(0?\.\d+|1\.0+))?/i);
    if (!m || +m[2]>100 || Boolean(header[2])!==Boolean(m[4]) || !corroborated(table[idx],m.slice(2).filter(Boolean),layout)) return;
    const name = key(m[1].replace(/\b(only|fusion|and)\b/ig,''));
    const matched = methods.filter(code=>[key(code), legend.get(code), code.split('+').map(c=>legend.get(c)||key(c)).join('')].includes(name));
    if (matched.length!==1 || rows.has(matched[0])) return;
    rows.set(matched[0],m.slice(1));
    rest = rest.slice(m[0].length);
  }
  const refs = [];
  let length = 0;
  for (const b of table.slice(idx)) {
    refs.push(b);
    length += b.text.length+1;
    if (length>=text.length-rest.length) break;
  }
  return {rows,refs,n:header[1] && count(header[1]),detail:header[2]};
}

function macroF1(blocks, caption, layout) {
  const omitted = caption.text.match(/\b([\w-]+) is (?:retained|included) in (?:the )?(\w+)[- ]class aggregate metrics in (Table \d+)\b/i);
  const displayed = caption.text.match(/displayed classes are ([^.]+)\./i);
  if (!omitted || !displayed || !/class[- ]?wise F1/i.test(caption.text)) return;
  const [,missing,num,tableId] = omitted, n = count(num);
  const classes = displayed[1].split(/,|\band\b/i).map(key).filter(Boolean);
  if (classes.length!==n-1 || classes.includes(key(missing))) return;
  // A separate per-class result or a different aggregation rule invalidates
  // the premise of this particular request. Leave it for full-text review.
  const existing = new RegExp('\\b(?:'+missing+' F1|F1 (?:for |of )?'+missing+')\\b[^.\\d]*(?:0?\\.\\d+|1\\.0+|\\d+%)','i');
  if (blocks.some(b=>existing.test(b.text) || /\b(?:support[- ]weighted|weighted) macro[- ]?F1|macro[- ]?F1 (?:is |was )?weighted by\b/i.test(b.text))) return;
  const before = blocks.filter(b=>b.page===caption.page && b.index<caption.index);
  const figure = before.slice(1+before.findLastIndex(b=>/^(Fig(?:ure)?\.?|Table) \d+\b/i.test(b.text)));
  const axis = figure.find(b=>/^(?:sensor |sensing )?configuration /i.test(b.text));
  if (!axis) return;
  const methods = axis.text.replace(/^.*?configuration /i,'').split(' ');
  const rows = figureRows(figure,classes,axis,methods,layout);
  const headers = blocks.filter(b=>b.text.startsWith(tableId+' '));
  if (!rows || headers.length!==1) return;
  const table = [];
  for (const b of blocks.slice(headers[0].index+1)) {
    if (b.page!==headers[0].page || /^(Fig(?:ure)?\.?|Table) \d+\b/i.test(b.text)) break;
    table.push(b);
  }
  const parsed = tableRows(table,methods,figure,layout);
  if (!parsed || parsed.n && parsed.n!==n) return;
  const detailIndex = parsed.detail ? classes.findIndex(c=>c===key(parsed.detail)) : -1;
  if (parsed.detail && detailIndex<0) return;
  const results = methods.map((code,i)=>{
    const [name,accuracy,macro,detail] = parsed.rows.get(code);
    return recoverF1(name,accuracy,macro,rows.map(r=>r.numbers[i]),detailIndex,detail);
  });
  if (results.some(r=>!r)) return;
  const evidence = sources(caption,[...rows.flatMap(r=>[r.label,r.b]),axis,...figure.filter(b=>b.text.includes(':')),headers[0],...parsed.refs]);
  const invalid = results.filter(r=>!r.interval);
  const reason = 'With the same samples and an unweighted mean of class scores, '+missing+' F1 = '+n+' × macro-F1 − sum of the displayed class scores. '+
    (parsed.detail ? 'For '+parsed.detail+' use the overlap of the figure and table intervals. ' : '')+
    'Allowing half a unit in the last printed decimal and restricting F1 to [0, 1] gives '+
    results.map(r=>r.name+' '+(r.interval?'['+r.interval.join(', ')+']':'no feasible interval')).join(', ')+'.';
  const check = {...evidence,type:'macro-f1',missing,classes,results,reason,status:'verified'};
  // Only ask for clarification when the inferred class has an actual reporting
  // consequence. Never claim a negative F1 from rounded nominal values.
  const best = results.reduce((a,b)=>b.accuracy>a.accuracy?b:a);
  const baseline = results.reduce((a,b)=>b.macro>a.macro?b:a);
  if (invalid.length) {
    check.status='review';
    check.issue='Even allowing for rounding, no feasible '+missing+' F1 reproduces the reported macro-F1 for '+invalid.map(r=>r.name).join(', ')+' under a common sample set and equal class weights.';
    check.action='Please reconcile the figure and table by specifying the sample sets, averaging method and class scores.';
  } else if (best.accuracy>baseline.accuracy && best.macro<baseline.macro && best.interval[1]<baseline.interval[0]) {
    check.status='review';
    check.issue=best.name+' has higher accuracy than '+baseline.name+' ('+best.accuracy+'% vs '+baseline.accuracy+'%) but lower macro-F1 ('+best.macro+' vs '+baseline.macro+'). If the same samples and equal class weights were used, the omitted '+missing+' F1 is at most '+best.interval[1]+' for '+best.name+' and at least '+baseline.interval[0]+' for '+baseline.name+' after rounding.';
    check.action='Please report the '+missing+' sample count and F1 for each configuration and explain the trade-off. If the figure and table use different aggregation methods, specify how each was calculated.';
  }
  return check;
}

function stiffness(blocks) {
  const geometry = blocks.filter(b=>/adjacent angular intervals of/i.test(b.text));
  const spectra = blocks.filter(b=>/equal (?:local )?contact stiffness k/i.test(b.text) && /eigenvalues/i.test(b.text));
  if (geometry.length!==1 || spectra.length!==1) return;
  const anchor = spectra[0];
  const angles = geometry[0].text.split(/adjacent angular intervals of/i)[1].split(/\.\s|;/)[0];
  const gaps = [...angles.matchAll(/(\d+(?:\.\d+)?)\s*[°◦]/g)].map(m=>+m[1]);
  if (!gaps.length || gaps.reduce((a,b)=>a+b,0)!==360) return;
  const normal = blocks.find(b=>/cos\s*β.*sin\s*β/i.test(b.text));
  const dyad = blocks.find(b=>/kinini?[⊤T]/.test(b.text.replace(/\s/g,'').replaceAll('ᵢ','i')));
  if (!normal || !dyad) return;
  const claim = [...anchor.text.matchAll(/\(([\d.]+)k,\s*([\d.]+)k\) for (\w+)/g)].find(m=>count(m[3])===gaps.length);
  if (!claim) return;
  // Sum n_i n_i^T. A common offset rotates the basis, preserving eigenvalues.
  let angle=0, xx=0, xy=0, yy=0;
  for (const gap of gaps) {
    const x=Math.cos(angle), y=Math.sin(angle);
    xx+=x*x; xy+=x*y; yy+=y*y;
    angle+=gap*Math.PI/180;
  }
  const delta=Math.hypot(xx-yy,2*xy);
  const eigenvalues=[round((xx+yy+delta)/2),round((xx+yy-delta)/2)];
  const normalizedMin=round(eigenvalues[1]/gaps.length);
  const reported=claim.slice(1,3).map(Number).sort((a,b)=>b-a);
  const consistent=claim.slice(1,3).sort((a,b)=>+b-+a).every((s,i)=>Math.abs(eigenvalues[i]-Number(s))<=halfUnit(s)+1e-9);
  const reason='For equal local contact stiffness and successive gaps of '+gaps.join('°, ')+'°, summing nᵢ nᵢᵀ gives eigenvalues '+eigenvalues.join(' and ')+' for K/k. Dividing the smaller eigenvalue by total stiffness gives '+normalizedMin+'.';
  const check={...sources(anchor,[geometry[0],normal,dyad]),type:'normal-stiffness',gaps,eigenvalues,normalizedMin,reported,reason,status:consistent?'verified':'review'};
  if (!consistent) {
    check.issue='The reported eigenvalues disagree with the reconstructed normal stiffness matrix.';
    check.action='Please reconcile the contact angles, stiffness assumptions and reported eigenvalues.';
  }
  return check;
}

function analyzeQuantities(manuscript,layout={}) {
  const blocks = Object.entries(manuscript).map(([ref,raw],index)=>({ref,raw,index,page:ref.match(/^p(\d+)#/)?.[1],text:clean(raw)}));
  const checks = [...blocks.filter(b=>/^Fig(?:ure)?\.? \d+\b/i.test(b.text)).map(b=>macroF1(blocks,b,layout)),stiffness(blocks)].filter(Boolean);
  const findings = checks.filter(c=>c.status==='review').map(({anchor,quote,refs,issue,action,reason})=>({anchor,quote,refs,issue,action,reason,category:'quantitative'}));
  return {checks,findings};
}

module.exports={analyzeQuantities};
