'use strict';
const check = require('node:assert/strict');
const {controlFindings} = require('../src/control_review');

const controller = {
  'p2#4': 'The feedback update uses contact\ngating before projection.',
  'p2#5': 'The command is updated by force feedback.',
  'p2#6': 'κF denotes the feedback gain. F ∗is the force reference. We clip the command to [u−',
  'p2#7': 's,t, u+',
  'p2#8': 's,t].',
  'p6#1': 'The protection limit is 13 N. The comparison controller uses a 6 N load. Travel is 0–9 mm.',
  'p6#2': 'Supplementary Table 2 presents trial success rates.'
};

describe('Full-text feedback reproducibility', () => {
  it('keeps symbolic requirements distinct from safety thresholds, actuator travel and unrelated supplementary tables', () => {
    const findings = controlFindings(controller);
    check.equal(findings.length, 2);
    for (const f of findings) {
      check.equal(f.category, 'reproducibility');
      check.ok(controller[f.anchor].includes(f.quote));
      check.ok(f.refs.every(ref => ref in controller));
    }
    const update = findings.find(f => f.anchor === 'p2#6');
    check.deepEqual(update.refs, ['p2#6','p2#7','p2#8']);
    check.match(update.action, /κF/);
    check.match(update.action, /F\*/);
    check.match(update.action, /clipping bounds/);
    check.match(findings.find(f => f.anchor === 'p2#4').action, /condition activates the contact gate/);
  });

  it('accepts reported values and an explicit gate and bound rule anywhere in the full text or reconstructed table', () => {
    const complete = {...controller,
      'p9#1':'The contact gate suppresses projection when contact confidence is below 0.7.',
      'p9#2':'The clipping bounds are computed from the travel limits and the maximum rate per cycle.'};
    const layout = {pageText:{9:'Control settings\nκ_F   0.15 mm/N\nF^*   3 N'}};
    check.deepEqual(controlFindings(complete,layout), []);
  });

  it('requests only the unknown bound and the choice inside a tuning range', () => {
    const partial = {...controller,
      'p4#1':'κF ∈ [0.1, 0.8]. F* was set to 3 N. u−s,t = 0.',
      'p4#2':'The contact gate freezes the command if the sensor reports slip.'};
    const result = controlFindings(partial);
    check.equal(result.length,1);
    check.match(result[0].action,/within the reported range/);
    check.match(result[0].action,/upper clipping bound/);
    check.doesNotMatch(result[0].action,/reference force|lower clipping bound/);
  });

  it('does not infer omissions from inaccessible supplements or mere mentions of feedback', () => {
    const external = {...controller, 'p3#1':'The controller parameters and contact gating rule are in the Supplementary Material.'};
    check.deepEqual(controlFindings(external),[]);
    check.deepEqual(controlFindings({'p1#1':'Prior work uses force feedback. The feedback gain was tuned.'}),[]);
  });

  it('recognizes different symbols and asks only for the remaining parameter and gate effect', () => {
    const manuscript = {'p1#1':'K_p denotes the proportional gain and F_ref denotes the reference force.',
      'p1#2':'The contact gate is active when the force exceeds 2 N during the control update.',
      'p5#1':'In this setup Kp = 0.23.'};
    const findings = controlFindings(manuscript);
    check.equal(findings.length,2);
    check.match(findings[0].action,/Fref/);
    check.doesNotMatch(findings[0].action,/Kp/);
    check.match(findings[1].action,/changes the control update/);
    check.doesNotMatch(findings[1].action,/condition activates/);
  });
});
