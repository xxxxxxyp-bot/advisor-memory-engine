'use strict';
const assert=require('node:assert/strict');
const viewer=import('../../viewer/pdf-review.js');
const fs=require('node:fs');
const vm=require('node:vm');

function render(writingPanel,coverage,showSources,connect){
  const previous=global.document;
  global.document={createElement:tag=>({
    tag,children:[],append(...children){this.children.push(...children);},
    set innerHTML(value){throw Error('Unexpected HTML in writing review');}
  })};
  try{return writingPanel(coverage,showSources,connect);}
  finally{if(previous===undefined)delete global.document;else global.document=previous;}
}
const all=node=>[node,...node.children.flatMap(all)];
const text=node=>all(node).map(n=>n.textContent).join(' ');

describe('Writing review viewer',()=>{
  it('allows a mentor to tag or clear an overlooked writing issue on selected text',async()=>{
    const {writingChoice}=await viewer;
    const note={source:'manual',excerpt:'Original passage'};
    let edits=0;
    const previous=global.document;
    global.document={createElement:tag=>({tag,children:[],setAttribute(){},append(child){this.children.push(child);}})};
    try{
      const picker=writingChoice(note,false,()=>edits++);
      assert.equal(picker.children.length,9);
      picker.value='W03';picker.onchange();
      assert.equal(note.writingRuleId,'W03');
      assert.match(writingChoice(note,true).textContent,/W03/);
      picker.value='';picker.onchange();
      assert.equal(note.writingRuleId,undefined);
      assert.equal(edits,2);
      assert.equal(writingChoice({source:'manual'},false).tag,'small');
      assert.equal(writingChoice({source:'ai'},false),null);
    }finally{if(previous===undefined)delete global.document;else global.document=previous;}
  });
  it('labels manuscript versions and mentor reevaluations in live and offline proposal cards',()=>{
    for(const file of ['index','offline']){
      const html=fs.readFileSync(__dirname+'/../../viewer/'+file+'.html','utf8');
      const createElement=tag=>({tag,children:[],append(child){this.children.push(child);}});
      const card=vm.runInNewContext('('+html.slice(html.indexOf('function proposalCard('),html.indexOf('function useData('))+')',
        {document:{createElement}});
      for(const outcome of ['resolved','needs_revision']){
        const body=text(card({status:'pending',action:'adopt',draftCriterion:{content:'Question',writingRuleId:'W02'},
          episodes:[{paperMeta:{revisionRole:'before',precedingContext:'Prior context'}},
            {paperMeta:{revisionRole:'after',outcome}}]},[],file==='index'));
        assert.match(body,/W02.*个人写作记忆.*原稿.*Prior context.*修订稿/);
        assert.ok(body.includes(outcome==='resolved'?'已解决':'仍需修改'));
      }
    }
  });
  it('keeps the first reading separate from later decisions and links each to the source manuscript',async()=>{
    const {writingPanel}=await viewer;
    const coverage={writingReview:{
      status:'complete',rules:8,personalRules:1,
      stages:[{id:'opening',endRef:'p1#5',understanding:'<i>Initial question</i>',questions:1},
        {id:'related',endRef:'p2#8',understanding:'Comparison',questions:0}],
      decisions:[
        {id:0,status:'keep',anchor:'p1#4',quote:'<b>Quote</b>',issue:'Why this design?',reason:'Motivation unclear.',
          refs:['p1#4','p6#8','p6#8'],comment:'Explain the trade-off.'},
        {id:1,status:'resolved',anchor:'p2#8',issue:'Method details?',reason:'Addressed in Methods.',refs:['p4#0']},
        {id:2,status:'duplicate',issue:'Other wording',reason:'Same underlying question.'}
      ]}};
    const before=structuredClone(coverage),links=[];
    let redraw=0;
    const panel=render(writingPanel,coverage,(_,refs)=>links.push(refs),()=>redraw++);
    assert.equal(panel.tag,'details');
    assert.equal(panel.children[0].tag,'summary');
    const body=text(panel);
    for(const label of ['Complete','8 general','1 personal','Opening · 1 question','Related work · 0 questions',
      '<i>Initial question</i>','Retained','<b>Quote</b>','Why this design?','Explain the trade-off.',
      'Resolved','Addressed in Methods.','Duplicate','Same underlying question.'])assert.ok(body.includes(label),label);
    assert.ok(body.indexOf('Initial question')<body.indexOf('Full manuscript check'));
    assert.deepEqual(links,[['p1#5'],['p2#8'],['p1#4','p6#8'],['p2#8','p4#0']]);
    for(const node of all(panel).filter(n=>n.tag==='details'))node.ontoggle();
    assert.equal(redraw,6);
    assert.deepEqual(coverage,before);
  });

  it('shows partial coverage and unverified questions without promoting their proposed text to annotations',async()=>{
    const {writingPanel}=await viewer;
    const panel=render(writingPanel,{writingReview:{
      status:'partial',stages:[{id:'contribution',error:'Reader timeout'}],
      decisions:[{id:0,status:'unverified',issue:'Where is the gap?',reason:'No matching quote.',comment:'Unsafe draft.'}]
    }});
    assert.match(text(panel),/Partial.*1 unverified.*Contributions.*Reader timeout.*Where is the gap.*No matching quote/);
    assert.doesNotMatch(text(panel),/Unsafe draft|0 questions/);
    assert.ok(!all(panel).some(n=>n.tag==='textarea'||n.tag==='button'));
  });

  it('separates teaching material from manuscript links and shows the strongest case for allowing a passage',async()=>{
    const {writingPanel}=await viewer;
    const links=[];
    const coverage={writingReview:{status:'complete',
      layers:{l0:['W05.4','W05.1'],l1:['robotics:criterion:15'],l2:['W05.4'],variants:6,episodes:3},
      stages:[{id:'opening',ruleIds:['W05.1','W05.4'],endRef:'p2#3'}],
      decisions:[{
        status:'keep',ruleId:'W05',detailId:'W05.4',issue:'Why combine channels?',
        counterReading:'<b>The next paragraph gives a rationale.</b>',
        reason:'It still leaves the roles unclear.',anchor:'p2#0',refs:['p2#0','p5#44','W05.4','criterion:15'],
        memory:{rules:['W05.4'],domain:['robotics:criterion:15'],examples:['W05.4']}
      },{status:'resolved',ruleId:'W03',issue:'Closest baseline?',memory:{rules:['W03.1']}}]
    }};
    const before=structuredClone(coverage);
    const panel=render(writingPanel,coverage,(_,refs)=>links.push(refs));
    const body=text(panel);
    for(const label of ['Teaching material sent for review','L0 writing rules 2','L1 domain criteria 1',
      'L2 synthetic groups 1','Synthetic passages 6','Domain cases 3','L0 writing rules · W05.1, W05.4',
      'Retained · W05.4','Reason to allow the passage · <b>The next paragraph gives a rationale.</b>',
      'L1 domain criteria · robotics:criterion:15','L2 synthetic examples · W05.4','Resolved · W03',
      'L0 writing rules · W03.1'])assert.ok(body.includes(label),label);
    assert.deepEqual(links,[['p2#3'],['p2#0','p5#44']]);
    assert.deepEqual(coverage,before);
  });

  it('distinguishes zero teaching cases from unavailable counts',async()=>{
    const {writingPanel}=await viewer;
    const body=text(render(writingPanel,{writingReview:{status:'partial',layers:{l2:[],variants:0}}}));
    assert.match(body,/L2 synthetic groups 0 · Synthetic passages 0/);
    assert.doesNotMatch(body,/L0 writing rules|L1 domain criteria|Domain cases|undefined/);
  });

  it('shows the opening verdict and full-text evidence separately with role-specific passage links',async()=>{
    const {writingPanel}=await viewer,links=[];
    const coverage={writingReview:{separated:true,status:'partial',
      layers:{release:['R05','R06','R05']},
      workflow:{fullTextPasses:1,checked:1,requested:2,peer:true},
      decisions:[
        {status:'keep',issue:'Which role?',anchor:'p1#3',refs:['p1#3','p4#8','p4#9'],
          reader:{verdict:'bridge',kind:'shared_roles',reason:'Two readings are possible.',refs:['p1#3','p1#4'],releaseId:'R05'},
          fact:{status:'supported',reason:'Later methods specify both roles.',refs:['p4#8','p4#8','R05']},
          memory:{release:['R05','R06']},comment:'Name both roles.'},
        {status:'resolved',reader:{verdict:'allow',reason:'The relationship follows immediately.',refs:['p2#2']}},
        {status:'duplicate',reader:{verdict:'duplicate'}},
        {status:'unverified',fact:{status:'contradicted',reason:'Different conditions.',refs:['p6#4']},comment:'Excluded edit.'}
      ]}};
    const before=structuredClone(coverage);
    const body=text(render(writingPanel,coverage,(_,refs,label)=>links.push([label,refs])));
    for(const label of ['Full-text passes 1','Facts checked 1 / 2','Second reader','L2 pass examples 2',
      'Opening alone · Clarify here · shared roles','Two readings are possible.','Full-text evidence · Supported',
      'Later methods specify both roles.','Name both roles.','L2 pass examples · R05, R06',
      'Opening alone · Pass as written','Opening alone · Duplicate','Full-text evidence · Contradicted'])
      assert.ok(body.includes(label),label);
    assert.doesNotMatch(body,/Excluded edit|undefined/);
    assert.deepEqual(links,[['Opening passages',['p1#3','p1#4']],['Evidence passages',['p4#8']],
      ['Check source passages',['p4#9']],['Opening passages',['p2#2']],['Evidence passages',['p6#4']]]);
    assert.deepEqual(coverage,before);
  });

  it('keeps malformed audit fields and literal model markup out of links and decision labels',async()=>{
    const {writingPanel}=await viewer,links=[];
    const bad={toString:'forged'},markup='<script>alert(1)</script>';
    const body=text(render(writingPanel,{writingReview:{separated:true,status:'partial',
      workflow:{checked:-1,requested:'2',peer:'yes',fullTextPasses:bad},stages:{},layers:{release:'R05'},
      decisions:[null,3,{status:bad,anchor:bad,refs:bad,issue:bad,quote:bad,memory:{release:bad},
        reader:{verdict:'__proto__',kind:bad,reason:markup,refs:[bad,'R05','p1#4',markup]},
        fact:{status:bad,reason:bad,refs:'p2#0'}},
      {status:'unverified',fact:{status:'uncertain',reason:'No clear evidence.'}}]}},
    (_,refs)=>links.push(refs)));
    assert.ok(body.includes(markup));
    assert.match(body,/Opening alone · Unverified.*Full-text evidence · Unverified.*Full-text evidence · Uncertain/);
    assert.doesNotMatch(body,/forged|undefined|object Object|__proto__|Facts checked|Full-text passes|Second reader/);
    assert.deepEqual(links,[['p1#4']]);
  });

  it('omits legacy reviews and distinguishes skipped and failed readings from success',async()=>{
    const {writingPanel}=await viewer;
    assert.equal(writingPanel(),null);
    assert.equal(writingPanel({decisions:[]}),null);
    for(const [status,reason] of [['skipped','No introduction'],['failed','Model unavailable']]){
      const panel=render(writingPanel,{writingReview:{status,reason}});
      assert.match(text(panel),new RegExp(status,'i'));
      assert.ok(text(panel).includes(reason));
      assert.doesNotMatch(text(panel),/Complete|Retained|Full manuscript check/);
    }
  });
});
