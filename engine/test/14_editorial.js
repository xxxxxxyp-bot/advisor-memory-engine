'use strict';
const assert = require('node:assert/strict');
const {editorialFindings} = require('../src/editorial_review');

describe('Submission checks and review triage',()=>{
  it('consolidates all eight template declarations, preserving the original PDF anchor',()=>{
    const headings = [
      'Funding', 'Ethics approval and consent to participate', 'Com-\npeting interests',
      'Data\navailability', 'Consent for pub-\nlication', 'Mate-\nrials availability',
      'Code availability', 'Author contributions'
    ];
    const paper = {
      'p12#3':'Statements and Declarations',
      'p12#4':headings.map(h=>h + ' To\nbe confirmed by the authors.').join(' '),
      'p12#5':'Appendix A'
    };
    const findings = editorialFindings(paper);
    assert.equal(findings.length,1);
    const [d] = findings;
    assert.equal(d.category,'submission');
    assert.equal(d.anchor,'p12#4');
    assert.deepEqual(d.refs,['p12#4']);
    assert.equal(d.quote,'Funding To\nbe confirmed by the authors.');
    assert.ok(paper[d.anchor].includes(d.quote));
    for (const heading of headings) assert.ok(d.action.includes(heading.replaceAll('-\n','').replaceAll('\n',' ')));
    assert.match(d.reason,/8 declaration placeholders/);
  });

  it('retains adjacent heading evidence and groups separate declaration blocks',()=>{
    const paper = {
      'p3#2':'Funding:',
      'p3#3':'To be con-\nfirmed by the authors.',
      'p3#4':'Code availability: [TBD].',
      'p4#1':'利益冲突：待作者确认。'
    };
    const [d] = editorialFindings(paper);
    assert.equal(d.anchor,'p3#3');
    assert.deepEqual(new Set(d.refs),new Set(Object.keys(paper)));
    assert.equal(d.quote,paper[d.anchor]);
    assert.match(d.reason,/3 declaration placeholders/);
  });

  it('ignores valid declarations, ordinary prose, and cross-page coincidences',()=>{
    assert.deepEqual(editorialFindings({
      'p1#1':'Ethics approval Not applicable. Funding None. Code availability Available on request.',
      'p1#2':'The funding to be confirmed by the authors. The TBD algorithm is shown in Fig. 3.',
      'p1#3':'Do not use “Fig. ??” in the manuscript.',
      'p1#4':'Funding',
      'p2#0':'To be confirmed by the authors.'
    }),[]);
  });

  it('flags explicit broken references together, separately from submission issues',()=>{
    const paper = {
      'p1#2':'See Fig.\n?? and Eq. (??).',
      'p1#3':'See Error! Reference source not found.',
      'p6#1':'Funding: TBD.'
    };
    const findings = editorialFindings(paper);
    assert.equal(findings.length,2);
    const writing = findings.find(f=>f.category==='writing');
    assert.equal(writing.quote,'Fig.\n??');
    assert.deepEqual(writing.refs,['p1#2','p1#3']);
    assert.match(writing.reason,/3 unresolved/);
    assert.ok(paper[writing.anchor].includes(writing.quote));
  });

  it('shows only unverified candidates from the current review, including legacy ID zero',async()=>{
    const {unverifiedDecisions} = await import('../../viewer/pdf-review.js');
    assert.deepEqual(unverifiedDecisions(),[]);
    assert.deepEqual(unverifiedDecisions({unverifiedCandidates:[0]}),[]);
    const decisions = [
      {id:0,issue:'Check source'},
      {id:1,status:'drop'},
      {id:2,status:'keep'},
      {id:3,status:'merge'},
      {id:4,status:'unverified',issue:'Compare classes',refs:['p8#1']}
    ];
    assert.deepEqual(unverifiedDecisions({unverifiedCandidates:[0,0,1],decisions}),[decisions[0],decisions[4]]);
    assert.deepEqual(unverifiedDecisions({decisions:[]}),[]);
  });
});
