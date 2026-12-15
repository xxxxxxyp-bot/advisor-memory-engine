'use strict';
const assert=require('node:assert/strict');
const {readingStages}=require('../src/writing_sections');

function manuscript(...pages){
  return Object.fromEntries(pages.flatMap((page,i)=>page.map((text,j)=>['p'+(i+1)+'#'+j,text])));
}
const split=rows=>readingStages(manuscript(rows));

describe('First-reading boundaries',()=>{
  it('preserves every original block exactly once through a cross-page contribution lead-in',()=>{
    const m=manuscript(['Title','Abstract','A summary.','1 Introduction','A challenge.',
      '1.1 Related\nWork','Previous approaches.','Our evaluation covers','1'],
      ['two designs. The contributions are:','1. A small design.\n2. An updated test.',
        '2 Problem\nFormulation','Unseen equation.','Results','Unseen result.']);
    const before=structuredClone(m);
    assert.deepEqual(readingStages(m),[
      {id:'opening',refs:['p1#0','p1#1','p1#2','p1#3','p1#4']},
      {id:'related',refs:['p1#5','p1#6']},
      {id:'contribution',refs:['p1#7','p1#8','p2#0','p2#1']}
    ]);
    assert.deepEqual(m,before);
  });

  it('reads adjacent standalone related work in print order but never seeks it past methods',()=>{
    const rows=['Title','I. INTRODUCTION\nMotivation.','Our main contributions are as follows.',
      'A detector.','II. RELATED WORK','Previous techniques.','III. METHODS','Secret.',
      'IV. RELATED WORK','A later survey.'];
    assert.deepEqual(split(rows),[
      {id:'opening',refs:['p1#0','p1#1']},
      {id:'contribution',refs:['p1#2','p1#3']},
      {id:'related',refs:['p1#4','p1#5']}
    ]);
  });

  it('recognizes Chinese headings, spaced chapter titles and adjacent subsections without mistaking TOC entries for text',()=>{
    const rows=['目录','第一章 绪论……1','第二章 方法……6','摘 要','第 一 章　绪 论',
      '本文研究多个目标。','1.1 国内外研究现状','已有系统仅支持单目标。','本文主要贡献如下。','增加多目标检测。','第二章 新算法','不在首读范围。'];
    const stages=split(rows);
    assert.deepEqual(stages.map(r=>[r.id,r.refs[0],r.refs.at(-1)]),
      [['opening','p1#0','p1#5'],['related','p1#6','p1#7'],['contribution','p1#8','p1#9']]);
    assert.deepEqual(split(['前言','研究动机。','研究方法','只在后文可见。']),
      [{id:'introduction',refs:['p1#0','p1#1']}]);
  });

  it('stops before methods, results, references or appendices and leaves the preceding text intact',()=>{
    for(const end of ['2 Materials and Methods','III. Proposed Method','2 Sensor Design','RESULTS',
      '实验结果','Conclusion','Methods: configuration follows.','References','参考文献','Appendix A','附录 B',
      '2. Custom Research Protocol','2.1 Training Details','第 二 章 控制策略','Experimental Results and Discussion']){
      assert.deepEqual(split(['Introduction','The results depend on timing.',end,'Future detail.']),
        [{id:'introduction',refs:['p1#0','p1#1']}],end);
    }
  });

  it('allows split heading numbers, affiliations and ordinary prose about later sections',()=>{
    const rows=['Title','1 School of Science','1\nIntroduction','Our evaluation reports errors.',
      '1.1 Background','Methods are compared in Section 2.','1.2 Contributions','We release a benchmark.',
      '2. Methods\nThis text must not appear.'];
    assert.deepEqual(split(rows),[
      {id:'opening',refs:['p1#0','p1#1','p1#2','p1#3','p1#4','p1#5']},
      {id:'contribution',refs:['p1#6','p1#7']}
    ]);
  });

  it('abstains on absent, ambiguous, empty and mixed-block boundaries',()=>{
    for(const rows of [[],['Methods','A study.'],['Introduction','No identifiable end.'],
      ['Introduction','1','Results'],['Introduction','Some text.','Introduction','Duplicate.','Methods'],
      ['Introduction','Context.','Text of the introduction.\n2 Methods\nSecret.','3 Results'],
      ['Introduction','Context.','A sentence.\nRelated Work\nSurvey.','Methods'],
      ['Contents','Introduction .... 1','Methods .... 4'],['References','Introduction','Article title.','Appendix'],
      ['Title','Introduction',null,'Results']]){
      assert.deepEqual(split(rows),[]);
    }
  });
});
