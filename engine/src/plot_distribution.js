'use strict';

// A successful link only establishes numerical agreement of the visible marks.
// A failed match says nothing about the paper: filters, denominators and other
// qualification criteria may differ even for plots on the same page.
const {fitAxis, valueAt} = require('./plot_review');

function metadata(plot) {
  if (!Number.isInteger(plot?.page) || !plot.label || plot.geometry?.source !== 'vector' ||
      !Array.isArray(plot.labels)) return;
  const {series, ticks} = plot.geometry;
  if (![ticks?.x, ticks?.y].every(axis => Array.isArray(axis) && axis.every(t =>
    Number.isFinite(t?.position) && Number.isFinite(t?.value)))) return;
  if (!Array.isArray(series) || !series.length ||
      series.some(s => !s?.color || !s.shape || !Array.isArray(s.points) || s.points.length < 3 ||
      s.points.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)))) return;
  if (new Set(series.map(s=>s.color)).size !== series.length) return;
  const text = [plot.caption, ...plot.labels].join(' ').replace(/\s+/g, ' ');
  const units = new Set([...plot.labels.join(' ').matchAll(/\(([^()]+)\)/g)]
    .map(m => m[1].trim()).filter(s => s !== '%'));
  if (units.size !== 1) return;
  const [unit] = units;
  const words = new Set((text.toLowerCase().match(/[a-z]{4,}/g) || []).filter(word =>
    !/^(?:figure|trials?|samples?|points?|paired|each|across|with|from|that|this|individual|observations?|error|maximum|percent(?:age)?|distribution|criterion|tolerance|threshold|values?)$/.test(word)));
  const y = fitAxis(ticks?.y);
  if (!y) return;
  if (!ticks.x.length && /\b(distribution|scatter|individual trials|each point)\b/i.test(text)) {
    const stated = text.match(/\b(\d+)\s+(?:paired\s+)?(?:trials|samples|observations)\s+per\b/i);
    if (stated && series.some(s => s.points.length !== Number(stated[1]))) return;
    return {plot, y, series, unit, words};
  }
  const x = fitAxis(ticks.x);
  if (x && y.scale === 'linear' && text.includes('%') &&
      /\b(tolerance|threshold|cumulative|cdf|ecdf)\b/i.test(text)) {
    return {plot, x, y, series, unit, words};
  }
}

function interval(axis, position) {
  // Tick-fit residual plus a small margin for serialized vector coordinates.
  const margin = axis.error + .001;
  const a = valueAt(axis, position-margin), b = valueAt(axis, position+margin);
  return [Math.min(a,b), Math.max(a,b)];
}

function reconstruct(source, target, sample, curve) {
  const values = sample.points.map(([,p]) => valueAt(source.y, p)).sort((a,b) => a-b);
  if (!values.every(Number.isFinite)) return;
  const count = values.length;
  const middle = Math.floor(count/2);
  const median = count%2 ? values[middle] : (values[middle-1]+values[middle])/2;
  const bounds = sample.points.map(([,p]) => interval(source.y, p));
  const points = [];
  for (const [u,v] of [...curve.points].sort((a,b)=>a[0]-b[0])) {
    const x = valueAt(target.x, u), y = valueAt(target.y, v);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const [lo,hi] = interval(target.x, u);
    // Do not classify a mark when its uncertainty straddles a threshold.
    if (bounds.some(([a,b]) => a <= hi && b >= lo)) return;
    const expected = 100 * bounds.filter(([,b]) => b <= lo).length / count;
    if (Math.abs(y-expected) > Math.min(.05, 50/count)) return;
    points.push([Number(x.toPrecision(5)), expected]);
  }
  if (points.some(([x],i) => i && x <= points[i-1][0])) return;
  if (!points.some(([,y]) => y > 0 && y < 100) || points[0][1] === points.at(-1)[1]) return;
  return {color: curve.color, shape: curve.shape, sourceShape: sample.shape, count, median, points};
}

function link(source, target) {
  if (source.plot.page !== target.plot.page || source.unit !== target.unit ||
      source.series.length !== target.series.length || ![...source.words].some(w => target.words.has(w))) return;
  const series = [];
  for (const curve of target.series) {
    const sample = source.series.find(s => s.color === curve.color);
    if (!sample) return;
    const row = reconstruct(source, target, sample, curve);
    if (!row || series.length && (row.points.length !== series[0].points.length ||
        row.points.some(([x],i) => x !== series[0].points[i][0]))) return;
    series.push(row);
  }
  return {
    page: source.plot.page, sourceLabel: source.plot.label, targetLabel: target.plot.label,
    unit: source.unit, series,
    reason: 'At every plotted threshold, the percentage of same-color source markers at or below the threshold matches the target marker. This checks visible values only. It does not establish identical trial sets or qualification rules.'
  };
}

function verifyDistributions(plots) {
  const panels = plots.map(metadata).filter(Boolean);
  const sources = panels.filter(p => !p.x);
  const links = [];
  for (const target of panels.filter(p => p.x)) {
    const matches = sources.map(source => link(source, target)).filter(Boolean);
    if (matches.length === 1) links.push(matches[0]);
  }
  return links;
}

module.exports = {verifyDistributions};
