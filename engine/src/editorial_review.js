'use strict';

// These checks need a literal editing defect in the extracted text. Missing
// fields, venue requirements and scientific judgments are outside their scope.
const field = /^(?:funding|competing interests?|conflicts? of interest|ethics approval(?: and consent to participate)?|consent for publication|(?:data|materials?|code) availability(?: statement)?|author(?:s['’])? contributions?|基金资助|利益冲突|伦理审批|数据可用性|作者贡献)$/iu;
const placeholder = /(?:^|[\s:：])\[?(?:to be (?:confirmed|completed|provided) by the authors|TBD|TODO|待作者确认|待填写)\]?$/iu;
const brokenReference = /(?<!["“‘'])\b(?:(?:fig(?:ure)?s?|tables?|eq(?:uation)?s?|sec(?:tion)?s?|appendix)\.?\s*(?:\?\?|\(\?\?\))|error!\s*(?:reference source not found|bookmark not defined))|错误[!！]\s*未找到引用源/giu;

function clean(text) {
  return text.replace(/(\p{L})-[ \t]*\r?\n\s*(?=\p{L})/gu, '$1').replace(/\s+/gu, ' ').trim();
}

function editorialFindings(manuscript) {
  const declarations = [], references = [];
  for (const [anchor, text] of Object.entries(manuscript)) {
    if (typeof text !== 'string') continue;
    // Match a complete field and its value. A discussion of pending work,
    // a standalone acronym, or a valid "not applicable" is not a template.
    for (const part of text.split(/(?<=[.;。；])/u)) {
      const value = clean(part).replace(/[.;。；]$/u, '').trim();
      const match = placeholder.exec(value);
      if (!match) continue;
      let label = value.slice(0, match.index).replace(/[:：]$/u, '').trim()
        .replace(/^(?:statements and declarations|declarations)\s+/iu,'');
      let heading;
      if (!label) {
        // Some PDF extractors put the heading in its own text block.
        const [page, index] = anchor.split('#');
        heading = page + '#' + (Number(index) - 1);
        label = clean(manuscript[heading] || '').replace(/[:：]$/u, '').trim();
      }
      if (field.test(label)) declarations.push({anchor, heading, quote:part.trim(), label});
    }
    for (const [quote] of text.matchAll(brokenReference)) references.push({anchor, quote});
  }

  // Repeated template entries constitute one submission task. Keep all
  // supporting block IDs, and a contiguous original quote for the PDF pin.
  const findings = [];
  if (declarations.length) {
    const {anchor,quote} = declarations[0];
    const fields = new Intl.ListFormat('en').format([...new Set(declarations.map(d=>d.label))]);
    findings.push({
      category:'submission', anchor, quote,
      refs:[...new Set(declarations.flatMap(d=>[d.anchor,d.heading]).filter(Boolean))],
      issue:'Incomplete declarations for ' + fields + '.',
      action:'Before submission, replace the template text for ' + fields + ' with verified statements. Indicate when a field does not apply.',
      reason:'The draft still contains ' + declarations.length + ' declaration placeholder' + (declarations.length===1?'':'s') + '. Readers cannot tell what the authors have confirmed.'
    });
  }
  if (references.length) {
    const {anchor,quote} = references[0];
    findings.push({
      category:'writing', anchor, quote, refs:[...new Set(references.map(r=>r.anchor))],
      issue:'Unresolved cross-references in the manuscript.',
      action:'Repair the unresolved cross-references, including “' + clean(quote) + '”, and check the links in the regenerated PDF.',
      reason:'The PDF displays ' + references.length + ' unresolved reference marker' + (references.length===1?'':'s') + ' in place of a destination.'
    });
  }
  return findings;
}

module.exports = {editorialFindings};
