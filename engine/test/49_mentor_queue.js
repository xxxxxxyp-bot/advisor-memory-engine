'use strict';
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {createHash}=require('node:crypto');
const {buildMentorQueue,queueManifest,validateRecord,emptyRecord,decide}=require('../tools/build_mentor_queue');
function input(){
  return {title:'<Risk> & "checks"',documents:[{
    id:'chapter',title:'第一章',sha256:'a'.repeat(64),href:'pdf/sample.pdf',start:20,pdfOffset:4,
    suggestions:[{
      id:'first',page:3,text:'A'.repeat(10000)+'尾',excerpt:'</script><script>alert("no")</script>',
      rationale:'A complete rationale.',category:'writing',severity:'SHOULD_RAISE',
      evidenceRefs:['p4#9'],passages:{'p4#9':'Evidence </script> remains literal.'}
    },{id:'second',page:4,text:'Second.'}]
  },{id:'article',title:'Another paper',sha256:'b'.repeat(64),href:'clean.pdf',suggestions:[]}]};
}

// Exercise the exact script shipped in the download. The DOM double permits
// only text and elements, and the test never opens a PDF or a socket.
function openFile(markup,local=new Map(),hash=''){
  class Element{
    constructor(tag){this.tag=tag;this.value='';this.textContent='';this.children=[];this.checked=false;}
    append(...items){this.children.push(...items);}
    replaceChildren(...items){this.children=items;}
    setAttribute(k,v){this[k]=v;}
    querySelector(){return this.children.find(c=>c['aria-current']==='true');}
    focus(){}
    click(){this.onclick?.();}
    remove(){}
    set innerHTML(_){throw Error('No untrusted markup');}
  }
  const names=[...markup.matchAll(/\bid="([\w-]+)"/gu)].map(m=>m[1]);
  assert.equal(new Set(names).size,names.length);
  const el=Object.fromEntries(names.map(id=>[id,new Element(id)]));
  el.manifest.textContent=markup.match(/type="application\/json">([\s\S]*?)<\/script>/u)[1];
  const script=markup.match(/<script>([\s\S]*?)<\/script>/u)[1];
  assert.ok(markup.includes("script-src 'sha256-"+createHash('sha256').update(script).digest('base64')+"'"));
  const context={
    window:{location:{hash},addEventListener(){}},confirm:()=>true,document:{
      getElementById:id=>el[id],createElement:t=>new Element(t),body:new Element('body')
    },
    localStorage:{getItem:k=>local.get(k),setItem:(k,v)=>local.set(k,v),removeItem:k=>local.delete(k)}
  };
  vm.runInNewContext(script,context,{timeout:3000});
  return el;
}

describe('Portable mentor review',()=>{
  it('filters by purpose and opens an item by number without pre-approving a related edit',()=>{
    const src=input(),[first,second]=src.documents[0].suggestions;
    Object.assign(second,{page:first.page,excerpt:first.excerpt+'.',category:'science'});
    const page=buildMentorQueue(src);
    const ui=openFile(page,new Map(),'#note-2');
    assert.equal(ui.advice.textContent,second.text);
    assert.equal(ui.related.hidden,false);
    assert.equal(ui.others.children[1].textContent,first.text);
    ui.purpose.value='写作';ui.purpose.onchange();
    assert.equal(ui.advice.textContent,first.text);
    assert.equal(ui.list.children.length,1);
    assert.equal(ui.pending.textContent,2);
    assert.equal(openFile(page,new Map(),'#note-9').advice.textContent,first.text);
  });
  it('maps discontinuous excerpts to original pages for the anchor and all cited passages',()=>{
    const source=input(),doc=source.documents[0];
    doc.pageMap=[30,31,87,118];
    const ui=openFile(buildMentorQueue(source));
    assert.match(ui.pdf.children[0].textContent,/原稿第 87 页/);
    assert.equal(ui.pdf.children[0].href,'pdf/sample.pdf#page=7');
    assert.match(ui.passages.children[0].textContent,/原稿第 118 页/);
    assert.equal(ui.passages.children[0].href,'pdf/sample.pdf#page=8');
    for(const invalid of [[1,2,3],[0,2,3,4],['1',2,3,4],null]){
      doc.pageMap=invalid;
      assert.throws(()=>queueManifest(source));
    }
  });
  it('binds every manuscript and ordered decision to the exact suggestion set',()=>{
    const manifest=queueManifest(input()),record=emptyRecord(manifest);
    assert.equal(validateRecord(manifest,record),record);
    const original=structuredClone(record);
    for(const mutate of [
      r=>r.documents.reverse(),r=>r.documents[0].decisions.pop(),r=>r.documents[0].sha256='f'.repeat(64),
      r=>r.documents[0].decisions.reverse(),r=>r.documents[0].decisions[0].id='second',
      r=>r.documents[0].decisions[0].status='accepted',r=>r.documents[0].decisions[0].status='saved',
      r=>r.documents[1].extra='unknown',r=>r.documents[0].decisions[0].text=3,
      r=>r.documents[0].decisions[0].reviewedAt='pretend'
    ]){
      const draft=structuredClone(record);mutate(draft);
      assert.throws(()=>validateRecord(manifest,draft));
    }
    const changed=input();changed.documents[0].suggestions[0].text='Different advice';
    assert.throws(()=>validateRecord(queueManifest(changed),record));
    assert.deepEqual(record,original);
  });

  it('starts pending and invalidates a prior decision on every edit',()=>{
    const manifest=queueManifest(input()),record=emptyRecord(manifest);
    const [first,second]=record.documents[0].decisions;
    assert.equal(first.status,'pending');assert.equal(first.reviewedAt,null);
    decide(first,'accepted');assert.equal(first.status,'accepted');
    decide(first,'accepted','A new instruction');
    assert.equal(first.status,'pending');assert.equal(first.reviewedAt,null);
    decide(first,'rejected');assert.equal(first.status,'rejected');
    decide(first,'pending');assert.equal(first.text,'A new instruction');
    decide(first,'pending',' ');assert.throws(()=>decide(first,'accepted'));
    assert.equal(second.status,'pending');
    assert.equal(validateRecord(manifest,record),record);
  });

  it('accepts only relative PDF links, unique IDs and literal untruncated manuscript data',()=>{
    const base=input(),copy=structuredClone(base),html=buildMentorQueue(base);
    assert.deepEqual(base,copy);
    assert.equal(html.match(/<script\b/gu).length,2);
    assert.ok(html.includes("connect-src 'none'"));
    assert.ok(!html.includes('<Risk>'));assert.ok(!html.includes('<script>alert'));
    assert.ok(html.includes('A'.repeat(10000)+'尾'));
    for(const href of ['javascript:alert(1).pdf','//example.org/sample.pdf','https://x.org/book.pdf',
      '../unsafe.pdf','a%2Ffile.pdf','x/%2e%2e/y.pdf','book.pdf#page=2','file:///a.pdf','file.pdf?x=.pdf']){
      const src=input();src.documents[0].href=href;assert.throws(()=>buildMentorQueue(src),href);
    }
    const bad=input();bad.documents[0].suggestions[1].id='first';assert.throws(()=>queueManifest(bad));
    const empty=input();empty.documents[0].suggestions=[];
    assert.equal(openFile(buildMentorQueue(empty)).card.hidden,true);
  });

  it('navigates clean source pages, filters and restores only matching explicit progress',async()=>{
    const local=new Map(),html=buildMentorQueue(input()),ui=openFile(html,local);
    assert.equal(ui.card.hidden,false);
    assert.equal(ui.pdf.children[0].href,'pdf/sample.pdf#page=7');
    assert.match(ui.pdf.children[0].textContent,/22/);
    assert.equal(ui.passages.children[0].href,'pdf/sample.pdf#page=8');
    assert.equal(ui.excerpt.textContent,input().documents[0].suggestions[0].excerpt);
    ui.accept.click();assert.equal(ui.accepted.textContent,1);assert.equal(local.size,0);
    ui.edit.value='Updated feedback.';ui.edit.oninput();assert.equal(ui.pending.textContent,2);
    ui.persist.checked=true;ui.persist.onchange();assert.equal(local.size,1);
    ui.status.value='pending';ui.status.onchange();ui.accept.click();
    assert.equal(ui.edit.value,'Second.');ui.reject.click();assert.equal(ui.card.hidden,true);
    const next=openFile(html,local);
    assert.equal(next.edit.value,'Updated feedback.');
    assert.equal(next.accepted.textContent,1);assert.equal(next.rejected.textContent,1);
    next.undo.click();assert.equal(next.pending.textContent,1);
    const other=JSON.parse([...local.values()][0]);other.queueId='wrong';
    await next.file.onchange({target:{files:[{text:async()=>JSON.stringify(other)}]}});
    assert.equal(next.pending.textContent,1);assert.equal(next.notice.className,'error');
    next.doc.value='article';next.doc.onchange();assert.equal(next.card.hidden,true);
    next.persist.checked=false;next.persist.onchange();assert.equal(local.size,0);
  });
});
