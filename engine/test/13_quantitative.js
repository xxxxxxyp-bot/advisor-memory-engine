'use strict';

const check = require('node:assert/strict');
const {analyzeQuantities} = require('../src/quantitative_review');

// Synthetic rows use a different class count, class names, methods and page
// numbers. Table methods deliberately run in reverse figure order.
function experiment() {
  const manuscript = {
    'p12#4':'Idle', 'p12#5':'97.0 3.0', 'p12#6':'0.70\n0.90',
    'p12#7':'Active', 'p12#8':'0.60 0.90',
    'p12#9':'Sensor configuration\nC\nR',
    'p12#10':'C: camera, R: radar',
    'p12#11':'Fig. 13 Class-\nwise F1 by configuration. The displayed classes are idle and active. Fault\nis retained in the three-class aggregate metrics in Table 21',
    'p14#7':'Table 21 Scores',
    'p14#8':'Accuracy (%)', 'p14#9':'Three-class\nmacro-F1', 'p14#10':'Active F1',
    'p14#11':'Radar only 91.0 0.600 0.900 Camera',
    'p14#12':'only 80.0 0.700 0.600'
  };
  const layout={pageText:{
    12:'Idle   0.70   0.90\nActive   0.60   0.90',
    14:'Radar only  91.0   0.600  0.900\nCamera only 80.0  0.700  0.600'
  }};
  return {manuscript,layout};
}

describe('Independent quantitative checks',()=>{
  it('infers four missing terrain scores without mistaking rounded cells for negative F1',()=>{
    // A fictional terrain survey combines four instruments in the figure.
    // The Water scores in the table carry an extra decimal of precision.
    const cells=[
      'Road', '0.85 0.47 0.89 0.91', 'Grass', '0.71 0.31 0.78 0.89',
      'Water', '0.74 0.26 0.73 0.81', 'Shadow', '0.78 0.51 0.66 0.77',
      'Sensor configuration C R C+R T','C: camera, R: radar, T: thermal',
      'Fig. 4 Class-wise F1. The displayed classes are road, grass, water and shadow. Snow is included in five-class aggregate metrics in Table 7',
      'Table 7 Classification', 'Accuracy (%)', 'Five-class macro-F1', 'Water F1',
      'Camera only 75.9 0.698 0.736 Radar only 60.7 0.311 0.257 Camera and radar',
      '80.4 0.613 0.729', 'Thermal fusion 88.2 0.675 0.813'
    ];
    const {checks,findings}=analyzeQuantities(Object.fromEntries(cells.map((cell,i)=>['p17#'+i,cell])));
    check.deepEqual(checks[0].results.map(row=>row.interval),[[0.396,0.432],[0,0.026],[0,0.024],[0,0.010]]);
    check.equal(findings.length,1);
    check.match(findings[0].issue,/Snow F1 is at most 0.01/);
    check.match(findings[0].issue,/at least 0.396 for Camera only/);
  });

  it('matches named columns across pages, keeps rounding uncertainty and exact block citations',()=>{
    const {manuscript,layout}=experiment();
    const {findings,checks}=analyzeQuantities(manuscript,layout);
    check.equal(findings.length,1);
    check.equal(checks[0].missing,'Fault');
    check.deepEqual(checks[0].results.map(r=>[r.name,r.interval]),[
      ['Camera only',[0.793,0.807]],['Radar only',[0,0.007]]
    ]);
    check.equal(findings[0].category,'quantitative');
    check.equal(findings[0].quote,manuscript[findings[0].anchor]);
    check.ok(findings[0].refs.every(ref=>Object.hasOwn(manuscript,ref)));
    check.ok(findings[0].refs.includes('p14#12'));
    check.ok(!findings[0].refs.includes('p12#5'));
    check.match(findings[0].issue,/at most 0.007/);
  });

  it('declines mixed column order, unmatched legends, inconsistent class counts or ambiguous source rows',()=>{
    const {manuscript,layout}=experiment();
    layout.pageText[14]=layout.pageText[14].replace('0.600  0.900','0.900  0.600');
    check.deepEqual(analyzeQuantities(manuscript,layout).checks,[]);
    for (const patch of [
      {'p12#9':'Sensor configuration C X'},
      {'p14#9':'Five-class macro-F1'},
      {'p14#12':'only 80.0 0.700 0.770'},
      {'p15#1':'Table 21 Other results'}
    ]) check.deepEqual(analyzeQuantities({...manuscript,...patch}).checks,[]);
  });

  it('does not claim a missing score where another passage reports it or defines a different average',()=>{
    const {manuscript}=experiment();
    for (const answer of ['Fault F1 was 0.001 for radar and 0.80 for camera.','Macro-F1 was weighted by sample count.']) {
      check.deepEqual(analyzeQuantities({...manuscript,'p19#3':answer}).findings,[]);
    }
  });

  it('distinguishes an impossible mean from a rounded low score and a consistent ranking',()=>{
    const {manuscript}=experiment();
    const change=score=>analyzeQuantities({...manuscript,'p14#11':manuscript['p14#11'].replace('0.600',score)});
    check.match(change('0.450').findings[0].issue,/no feasible Fault F1/);
    check.equal(change('0.850').checks[0].status,'verified');
    check.deepEqual(change('0.850').findings,[]);
  });

  it('computes planar stiffness from successive angles and checks a different geometry independently',()=>{
    const paper={
      'p2#3':'Our fixture has adjacent angular intervals of 90°, 135°, and 135°.',
      'p9#4':'ni = [cos βi, sin βi]⊤', 'p9#8':'K = ∑ ki ni ni⊤',
      'p9#9':'With equal contact stiffness k, the eigenvalues of the fixture are (2.0k, 1.0k) for three.'
    };
    const {checks,findings}=analyzeQuantities(paper);
    check.deepEqual(checks[0].eigenvalues,[2,1]);
    check.ok(Math.abs(checks[0].normalizedMin-1/3)<1e-10);
    check.deepEqual(findings,[]);
    paper['p2#3']='Adjacent angular intervals of 120°, 120°, and 120°.';
    const other=analyzeQuantities(paper);
    check.deepEqual(other.checks[0].eigenvalues,[1.5,1.5]);
    check.equal(other.findings.length,1);
    delete paper['p9#8'];
    check.deepEqual(analyzeQuantities(paper).checks,[]);
  });
});
