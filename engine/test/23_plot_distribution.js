'use strict';

const check = require('node:assert/strict');
const {verifyDistributions} = require('../src/plot_distribution');

function panels() {
  const rows = [
    {color:'#116688', values:[1.2,2.2,3.2,5.2], percents:[0,25,75,100]},
    {color:'#aa2266', values:[1.5,3.5,5.5,6.5], percents:[0,25,50,100]}
  ];
  const logTicks = [1,10,100].map((value,i) => ({value,position: 40+i*50}));
  return [
    {
      label:'Fig. 3', page:6, caption:'Distribution of displacement across 4 paired trials per device',
      labels:['Displacement (mm)'], geometry:{
        source:'vector', ticks:{x:[], y:logTicks.map(t => ({value:t.value,position:180-t.position}))},
        series: rows.map(({color,values},i) => ({
          color, shape:'circle', points:values.map(v => [60+i*20,140-50*Math.log10(v)])
        }))
      }
    },
    {
      label:'Fig. 5', page:6, caption:'Displacement tolerance and success rates',
      labels:['Tolerance (mm)','Success (%)'], geometry:{
        source:'vector', ticks:{x:logTicks,y:[0,50,100].map(value => ({value,position:130-value}))},
        series: rows.map(({color,percents},j) => ({
          color, shape:j ? 'square' : 'circle',
          points:[1,2,4,8].map((x,i) => [40+50*Math.log10(x),130-percents[i]])
        })).reverse()
      }
    }
  ];
}

describe('Cross-check plotted distributions against empirical percentages',()=>{
  it('links by color independent of series order and reconstructs the median in data units',()=>{
    const [source,target] = panels();
    const links = verifyDistributions([target,source]);
    check.equal(links.length,1);
    const [link] = links;
    check.equal(link.sourceLabel,source.label);
    check.equal(link.targetLabel,target.label);
    check.equal(link.unit,'mm');
    check.equal(link.series[0].shape,'square');
    check.equal(link.series[0].sourceShape,'circle');
    check.equal(link.series[0].count,4);
    check.ok(Math.abs(link.series[0].median-4.5) < 1e-10);
    check.ok(Math.abs(link.series[1].median-2.7) < 1e-10);
    check.deepEqual(link.series[0].points,[[1,0],[2,25],[4,50],[8,100]]);
    check.deepEqual(link.series[1].points,[[1,0],[2,25],[4,75],[8,100]]);
  });

  it('abstains on a single discrepant point or threshold-boundary ambiguity',()=>{
    const [s,t] = panels();
    t.geometry.series[1].points[2][1] += 1;
    check.deepEqual(verifyDistributions([s,t]),[]);
    t.geometry.series[1].points[2][1] -= 1;
    s.geometry.series[0].points[0][1] = 140-50*Math.log10(2);
    check.deepEqual(verifyDistributions([s,t]),[]);
  });

  it('rejects unrelated quantities, ambiguous identity, inconsistent trial counts and broken axes',()=>{
    const changes = [
      (s,t) => {t.labels[0]='Tolerance (cm)';},
      (s,t) => {t.caption='Pressure as the threshold varies';},
      (s,t) => {t.page++;},
      s => {s.caption=s.caption.replace('4 paired','8 paired');},
      s => {s.geometry.series[0].color=s.geometry.series[1].color;},
      s => {s.geometry.source='raster';},
      (s,t) => {t.geometry.ticks.x[1].position+=6;},
      (s,t) => {t.geometry.series[0].points.pop();},
      (s,t) => {t.geometry.series[0].points[0][1]=NaN;}
    ];
    for (const change of changes) {
      const [s,t] = panels();
      change(s,t);
      check.deepEqual(verifyDistributions([s,t]),[]);
    }
    const [s,t] = panels();
    check.deepEqual(verifyDistributions([s,{...s,label:'Fig. 4'},t]),[]);
    check.deepEqual(verifyDistributions([{},null,t]),[]);
  });
});
