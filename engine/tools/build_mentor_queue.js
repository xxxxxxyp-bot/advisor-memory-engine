'use strict';
// Portable, local-only review queue. Neither opening the file nor saving a
// decision edits a PDF or a graph. Keep the manifest separate from decisions.
const {createHash}=require('node:crypto');
const sha=(s,format='hex')=>createHash('sha256').update(s).digest(format);
const string=v=>typeof v==='string'&&v.trim().length>0;
function localPdf(href) {
  if(!string(href)||href!==href.trim()||!/^.+\.pdf$/iu.test(href)||
      /[:?#\\\u0000-\u001f\u007f]/u.test(href))return false;
  try{
    return href.split('/').every(part=>{
      const decoded=decodeURIComponent(part);
      return string(decoded)&&!['.','..'].includes(decoded)&&!/[/%:?#\\\u0000-\u001f\u007f]/u.test(decoded);
    });
  }catch{return false;}
}
function queueManifest({title='导师审核',documents}){
  if(!string(title)||!Array.isArray(documents)||!documents.length)throw Error('Invalid manuscript queue');
  const seen=new Set();
  const docs=documents.map(({id,title,sha256,href,start=1,pdfOffset=0,pageMap,suggestions})=>{
    if(!string(id)||seen.has(id)||!string(title)||!string(sha256)||!/^[a-f0-9]{64}$/iu.test(sha256)||
        !localPdf(href)||!Number.isSafeInteger(start)||start<1||!Number.isSafeInteger(pdfOffset)||pdfOffset<0||
        !Array.isArray(suggestions))throw Error('Invalid or duplicate manuscript');
    seen.add(id);
    if(pageMap!==undefined&&(!Array.isArray(pageMap)||!pageMap.length||
        !Array.from(pageMap).every(n=>Number.isSafeInteger(n)&&n>0)))
      throw Error('Invalid source page map');
    const ids=new Set();
    const notes=suggestions.map(({id,page,text,excerpt='',rationale='',category='',severity='',evidenceRefs=[],passages={}})=>{
      if(!string(id)||ids.has(id)||!Number.isSafeInteger(page)||page<1||!string(text)||
          !Array.isArray(evidenceRefs)||!passages||typeof passages!=='object'||Array.isArray(passages))
        throw Error('Invalid or duplicate suggestion');
      if(pageMap&&page>pageMap.length)throw Error('Unknown source page');
      ids.add(id);
      const refs=[...new Set([...evidenceRefs,...Object.keys(passages)])];
      const cited=refs.map(ref=>{
        if(!string(ref)||!/^p[1-9]\d*#\d+$/u.test(ref))throw Error('Invalid evidence address');
        if(pageMap&&Number(ref.slice(1).split('#')[0])>pageMap.length)throw Error('Unknown evidence page');
        const body=Object.hasOwn(passages,ref)?passages[ref]:'';
        if(typeof body!=='string')throw Error('Invalid evidence text');
        return [ref,body];
      });
      for(const field of [excerpt,rationale,category,severity])if(field!=null&&typeof field!=='string')throw Error('Invalid suggestion text');
      return {id,page,excerpt:excerpt||'',text,rationale:rationale||'',category:category||'',severity:severity||'',
        evidenceRefs:refs,passages:Object.fromEntries(cited)};
    });
    return {id,title,sha256,href,start,pdfOffset,...(pageMap?{pageMap:[...pageMap]}:{}),suggestions:notes};
  });
  // Bind to this precise review, including source passages and original model
  // wording. Using the PDF fingerprint alone would mix different review runs.
  return {title,documents:docs,queueId:sha(JSON.stringify(docs))};
}

// These four functions run unchanged in Node and in the exported file.
function emptyRecord(manifest){
  return {schema:'advisor-mentor-review/v1',queueId:manifest.queueId,
    documents:manifest.documents.map(({id,sha256,suggestions})=>({
      id,sha256,decisions:suggestions.map(({id,text})=>({id,text,status:'pending',reviewedAt:null}))
    }))};
}
function validateRecord(manifest,record){
  const fields=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
    Object.keys(obj).length===keys.length&&keys.every(key=>Object.hasOwn(obj,key));
  const same=(a,b)=>Array.isArray(a)&&a.length===b.length;
  const bad=()=>{throw Error('审核记录与本次稿件、建议或审核状态不匹配');};
  if(!fields(record,['schema','queueId','documents'])||record.schema!=='advisor-mentor-review/v1'||
     record.queueId!==manifest.queueId||!same(record.documents,manifest.documents))bad();
  for(const [i,doc] of manifest.documents.entries()){
    const r=record.documents[i];
    if(!fields(r,['id','sha256','decisions'])||r.id!==doc.id||r.sha256!==doc.sha256||!same(r.decisions,doc.suggestions))bad();
    for(const [j,suggestion] of doc.suggestions.entries()){
      const d=r.decisions[j];
      if(!fields(d,['id','status','text','reviewedAt'])||d.id!==suggestion.id||typeof d.text!=='string'||
          !['pending','accepted','rejected'].includes(d.status)||(d.status==='accepted'&&!d.text.trim()))bad();
      if(d.status==='pending'){
        if(d.reviewedAt!==null)bad();
      }else if(typeof d.reviewedAt!=='string'||!Number.isFinite(Date.parse(d.reviewedAt))||
                new Date(d.reviewedAt).toISOString()!==d.reviewedAt)bad();
    }
  }
  return record;
}
function decide(note,status,newText=note.text){
  if(typeof newText!=='string'||!['pending','accepted','rejected'].includes(status))throw Error('Invalid decision');
  if(newText!==note.text)status='pending';
  if(status==='accepted'&&!newText.trim())throw Error('请先填写修改意见');
  note.text=newText;
  note.status=status;
  note.reviewedAt=status==='pending'?null:new Date().toISOString();
}
function queueApp(){
  const $=id=>document.getElementById(id);
  const data=JSON.parse($('manifest').textContent);
  const docs=data.documents;
  const make=(tag,value,cls)=>{
    const item=document.createElement(tag);
    if(value!=null)item.textContent=value;
    if(cls)item.className=cls;
    return item;
  };
  const labels={accepted:'已批准',rejected:'已拒绝',pending:'待审核'};
  const categories={writing:'写作',science:'科学问题',reproducibility:'可复现性',quantitative:'定量核对',submission:'投稿检查',visual:'图表'};
  const severity={MUST_BLOCK:'关键问题',SHOULD_RAISE:'建议关注',TIER2_RADAR:'次要提示',IGNORE:'可忽略'};
  const storageKey='mentor-queue-v1/'+data.queueId;
  const persist=$('persist'),manuscript=$('doc'),status=$('status'),list=$('list');
  const purpose=$('purpose');
  const kind=s=>Object.hasOwn(categories,s.category)?categories[s.category]:(s.category||'综合');
  const rows=docs.flatMap((doc,i)=>doc.suggestions.map((s,j)=>({doc,i,j,s})));
  rows.forEach((r,i)=>r.index=i);
  let record=emptyRecord(data),active=0,visible=[],dirty=false;
  const current=r=>record.documents[r.i].decisions[r.j];
  const number=r=>'#'+String(r.index+1).padStart(2,'0');
  const orig=(r,page=r.s.page)=>r.doc.pageMap?.[page-1]??r.doc.start+page-1;
  const link=(r,page,label)=>{
    const a=make('a',label+' ↗');
    a.href=r.doc.href+'#page='+(r.doc.pdfOffset+page);
    a.target='_blank';a.rel='noopener noreferrer';a.referrerPolicy='no-referrer';
    return a;
  };
  function message(s,error=false){
    $('notice').textContent=s;
    $('notice').className=error?'error':'';
  }
  function save(){
    dirty=true;
    if(!persist.checked){message('进度仅保留在本页，请下载审核记录后再关闭。');return;}
    try{localStorage.setItem(storageKey,JSON.stringify(record));dirty=false;message('进度已保存在本机浏览器。');}
    catch{persist.checked=false;message('本机存储不可用，请下载审核记录。',true);}
  }
  persist.onchange=()=>{
    if(persist.checked)save();
    else{
      dirty=true;
      try{localStorage.removeItem(storageKey);message('已清除浏览器存档，当前页面的进度仍保留。');}
      catch{message('无法清除浏览器存档，可在浏览器中手动清除。',true);}
    }
  };
  window.addEventListener('beforeunload',event=>{
    if(dirty){event.preventDefault();event.returnValue='';}
  });
  $('download').onclick=()=>{
    const body=JSON.stringify(validateRecord(data,record),null,2);
    const href=URL.createObjectURL(new Blob([body],{type:'application/json;charset=utf-8'}));
    const a=make('a');a.download='导师审核记录-'+data.queueId+'.json';a.href=href;
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(href),30000);
    dirty=false;
    message('请保管好下载的审核记录。原稿 PDF 和导师记忆未改动。');
  };
  $('load').onclick=()=>$('file').click();
  $('file').onchange=async event=>{
    const input=event.target,file=input.files[0];if(!file)return;
    try{
      const restored=validateRecord(data,JSON.parse(await file.text()));
      const n=restored.documents.flatMap(d=>d.decisions).filter(d=>d.status!=='pending').length;
      if(!confirm('此记录包含 '+n+' 条已审核意见。确认来自本次导师审核并替换当前进度？'))return;
      record=restored;active=0;status.value='';manuscript.value='';purpose.value='';save();render();
    }catch{message('记录不匹配或格式错误，当前进度未变。',true);}
    finally{input.value='';}
  };
  function summary(){
    const count={pending:0,accepted:0,rejected:0};
    for(const r of rows)count[current(r).status]++;
    for(const k of Object.keys(count))$(k).textContent=count[k];
    const done=rows.length-count.pending;
    $('done').textContent=done+' / '+rows.length;
    $('bar').max=rows.length||1;$('bar').value=done;
    $('caption').textContent=rows.length===0?'未生成待审建议':count.pending?'审核进度':'已完成逐条审核';
  }
  function setBadge(el,d){
    el.className='badge '+d.status;el.textContent=labels[d.status];
  }
  function sidebar(){
    summary();
    visible=rows.filter(r=>(!purpose.value||kind(r.s)===purpose.value)&&(!manuscript.value||manuscript.value===r.doc.id)&&(!status.value||status.value===current(r).status));
    $('count').textContent='共 '+visible.length+' 条';
    list.replaceChildren();
    if(!visible.some(r=>r.index===active))active=visible[0]?.index??-1;
    const options=[];
    for(const r of visible){
      const button=make('button'),top=make('div',null,'line'),badge=make('span');
      setBadge(badge,current(r));top.append(make('b',number(r)+'　原稿第 '+orig(r)+' 页'),badge);
      button.append(top,make('span',r.doc.title+' · '+kind(r.s),'sub'));
      button.setAttribute('aria-current',String(r.index===active));
      button.onclick=()=>{active=r.index;render();move();};
      list.append(button);
      const opt=make('option',number(r)+'　'+r.doc.title+'　原稿第 '+orig(r)+' 页 · '+labels[current(r).status]);
      opt.value=r.index;options.push(opt);
    }
    $('jump').replaceChildren(...options);$('jump').value=active;
    $('jump').disabled=!visible.length;
    const at=visible.findIndex(r=>r.index===active);
    $('back').disabled=at<=0;$('next').disabled=at<0||at===visible.length-1;
    $('position').textContent=(at+1)+' / '+visible.length;
    const selected=list.querySelector('[aria-current=true]');
    if(selected){
      const y=selected.offsetTop;
      if(y<list.scrollTop||y+selected.offsetHeight>list.scrollTop+list.clientHeight)list.scrollTop=y;
    }else list.append(make('p','当前筛选没有建议。','sub'));
  }
  function move(){if(active>=0)$('itemTitle').focus();}
  function advance(by){
    const next=visible[visible.findIndex(r=>r.index===active)+by];
    if(next){active=next.index;render();move();}
  }
  $('back').onclick=()=>advance(-1);$('next').onclick=()=>advance(1);
  $('jump').onchange=()=>{active=Number($('jump').value);render();};
  function render(){
    sidebar();
    const r=rows[active];$('card').hidden=!r;$('empty').hidden=!!r;
    if(!r)return;
    const s=r.s,d=current(r);
    $('itemTitle').textContent=number(r)+'　'+r.doc.title;
    $('meta').textContent=[kind(s),severity[s.severity]||s.severity].filter(Boolean).join(' · ');
    $('pdf').replaceChildren(link(r,s.page,'原稿第 '+orig(r)+' 页'));
    $('excerpt').textContent=s.excerpt||'未附摘录，请查看原稿。';
    $('advice').textContent=s.text;
    // Show the full competing edits without inferring that the same
    // quoted passage means the same revision or propagating decisions.
    const clean=t=>t.replace(/\s+/gu,' ').trim().replace(/[.。]$/u,'');
    const excerpt=clean(s.excerpt);
    const nearby=excerpt?rows.filter(q=>q!==r&&q.doc.sha256===r.doc.sha256&&
      q.doc.pdfOffset+q.s.page===r.doc.pdfOffset+s.page&&clean(q.s.excerpt)===excerpt):[];
    $('related').hidden=!nearby.length;$('related').open=false;
    $('others').replaceChildren();
    for(const q of nearby){
      $('others').append(make('b',number(q)+' · '+kind(q.s)+' · '+labels[current(q).status]),
        make('blockquote',current(q).text));
    }
    $('why').textContent=s.rationale||'未单列理由，建议核对原文。';
    $('passages').replaceChildren();$('evidence').open=false;
    $('evidence').hidden=!s.evidenceRefs.length;
    $('references').textContent='引用段落 · '+s.evidenceRefs.length;
    for(const ref of s.evidenceRefs){
      const pg=Number(ref.split('#')[0].slice(1));
      $('passages').append(link(r,pg,'原稿第 '+orig(r,pg)+' 页 · '+ref),make('blockquote',s.passages[ref]||'请在原稿中核对。'));
    }
    const input=$('edit');
    input.value=d.text;
    function controls(){
      const changed=d.text!==s.text;
      $('original').disabled=!changed;
      $('undo').disabled=d.status==='pending';
      $('accept').disabled=d.status==='accepted'||!d.text.trim();
      $('accept').textContent=changed?'批准修改稿':'批准这条建议';
      $('reject').disabled=d.status==='rejected';
      setBadge($('badge'),d);
    }
    function change(value){
      decide(d,'pending',value);
      if(status.value&&status.value!=='pending')status.value='';
      save();sidebar();controls();
    }
    input.oninput=()=>change(input.value);
    $('original').onclick=()=>{input.value=s.text;change(s.text);input.focus();};
    const act=verdict=>{
      const next=visible[visible.indexOf(r)+1];
      decide(d,verdict);
      // Advance only when the current decision leaves the filtered list.
      if(status.value&&status.value!==verdict&&next)active=next.index;
      save();render();move();
    };
    $('accept').onclick=()=>act('accepted');$('reject').onclick=()=>act('rejected');$('undo').onclick=()=>act('pending');
    controls();
  }
  for(const doc of docs){
    const opt=make('option',doc.title+' · '+doc.suggestions.length);
    opt.value=doc.id;manuscript.append(opt);
  }
  for(const label of new Set(rows.map(r=>kind(r.s)))){
    const opt=make('option',label);opt.value=label;purpose.append(opt);
  }
  purpose.onchange=manuscript.onchange=status.onchange=()=>{active=-1;render();};
  function selectByNumber(){
    const target=/^#note-([1-9][0-9]*)$/u.exec(window.location?.hash||'');
    if(!target||!rows[Number(target[1])-1])return;
    status.value=manuscript.value=purpose.value='';
    active=Number(target[1])-1;
  }
  window.addEventListener('hashchange',()=>{selectByNumber();render();});
  selectByNumber();
  try{
    const saved=localStorage.getItem(storageKey);
    if(saved){record=validateRecord(data,JSON.parse(saved));persist.checked=true;message('已恢复本机上次保存的进度。');}
  }catch{message('无法恢复本机进度，请导入审核记录。',true);}
  render();
}

const styles=`
:root{--ink:#152f3d;--muted:#536978;--teal:#006855;--soft:#ebf6f2;--rule:#d4dfdf;--white:#fff;--gold:#92500e;--danger:#9d3c37}
*{box-sizing:border-box}body{margin:0;color:var(--ink);background:#f2f5f4;font:16px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
[hidden]{display:none!important}h1,h2,p,blockquote{margin:0}h1{font-size:clamp(23px,2vw,33px);line-height:1.4;font-weight:680}
a{color:var(--teal);text-decoration-thickness:1px;text-underline-offset:4px}a:hover{text-decoration-thickness:2px}
.wrap{width:min(1376px,94%);margin:auto}main{padding:24px 0 56px}
header{background:#112e3c;color:white;padding:25px 0 23px}
.hero,.line,.row,.tabs,.record,.actions,.menu{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.hero,.line,.tabs,.record,.actions{justify-content:space-between}.hero{gap:20px}
.hero>div:first-child{flex:1;min-width:270px}.eyebrow{font-size:12px;color:#99ddce;letter-spacing:.14em;margin-bottom:8px}
.hero p{color:#cddde5;margin-top:7px;font-size:14px}.progress{width:355px;max-width:100%;font-size:14px;font-variant-numeric:tabular-nums}
progress{appearance:none;display:block;width:100%;border:0;background:#3b5360;border-radius:8px;height:7px;margin:10px 0}
progress::-webkit-progress-bar{background:#3b5360;border-radius:8px}progress::-webkit-progress-value{background:#88d8c2;border-radius:8px}
progress::-moz-progress-bar{background:#88d8c2;border-radius:8px}.progress b{font-size:18px}.counts{display:flex;justify-content:space-between;color:#dbe9eb}
.record{padding:15px 0 17px;border-bottom:1px solid #c9d3d4;color:var(--muted);font-size:14px}.record p{margin-top:3px}
label{cursor:pointer}input[type=checkbox]{vertical-align:middle;accent-color:var(--teal);width:17px;height:17px;margin:0 7px 3px 0}
button,select,textarea{color:inherit;font:inherit;border:1px solid #b9cbcc;border-radius:7px;background:var(--white);max-width:100%}
button,select{padding:8px 14px;font-size:14px;min-height:42px;cursor:pointer;font-weight:550}button:hover:not(:disabled){border-color:var(--teal);background:var(--soft)}
button:disabled,select:disabled{cursor:default;opacity:.55}button.primary{background:var(--teal);color:white;border-color:var(--teal)}button.primary:hover:not(:disabled){background:#004f40}
button.no{color:var(--danger)}button.no:hover:not(:disabled){background:#ffefea;border-color:#ac5c4e}.error{color:var(--danger)}:focus-visible{outline:3px solid #1885ac;outline-offset:3px}
.grid{display:grid;grid-template-columns:minmax(275px,315px) minmax(0,1fr);gap:22px;align-items:start}
aside,article,#empty{border:1px solid var(--rule);background:white;border-radius:12px;box-shadow:0 3px 8px #0d372d05;min-width:0}
aside{position:sticky;top:12px;overflow:hidden}aside h2{font-size:17px;font-weight:620}
.filters{padding:18px;display:grid;gap:11px;border-bottom:1px solid var(--rule)}select{width:100%}#jump{display:none}
#list{position:relative;max-height:calc(100dvh - 217px);overflow:auto;padding:0 9px}#list button{display:block;border:1px solid transparent;border-bottom-color:#e4eaea;text-align:left;border-radius:0;padding:14px 10px;width:100%;font-weight:450;overflow-wrap:anywhere}
#list button[aria-current=true]{border-radius:8px;border-color:#8ecabc;background:#e9f6f0;margin:4px 0}
.sub{font-size:13px;color:var(--muted)}#list .sub{display:block;margin-top:6px}#list p{padding:10px}
.badge{font-size:13px;font-weight:550;background:#edf2f2;display:inline-block;color:var(--muted);padding:3px 10px;border-radius:30px}
.pending{background:#fff2d9;color:#84440c}.accepted{background:var(--soft);color:var(--teal)}.rejected{background:#fff0ee;color:var(--danger)}
.tabs{padding:14px 24px;background:#fafcfb;border-bottom:1px solid var(--rule);border-radius:12px 12px 0 0}.tabs button{min-height:37px;padding:6px 12px}
.body,#empty{padding:22px clamp(16px,3vw,36px)}.body h2{font-size:20px}.meta{font-size:14px;margin-top:4px;color:var(--muted)}
#itemTitle:focus{outline:none}.para{white-space:pre-wrap}.label{margin:22px 0 6px;color:var(--teal);font-size:14px;font-weight:700}
blockquote{font-family:Georgia,"Songti SC",serif;font-size:17px;line-height:1.65;white-space:pre-line;background:#f4f7f7;border-left:3px solid #70ab9e;border-radius:2px 8px 8px 2px;padding:13px 17px}
#why{color:var(--muted);font-size:15px}details{margin:14px 0;border-block:1px solid var(--rule);padding:12px 0;font-size:14px}summary{cursor:pointer;color:var(--teal);font-weight:550}details a{display:inline-block;margin:14px 0 8px}
textarea{display:block;width:100%;resize:vertical;padding:14px;margin:8px 0 5px;line-height:1.6;min-height:10em}
.editor{margin-top:20px}.editor label{font-weight:650}.editor button{padding:4px 11px;min-height:36px}
.actions{position:sticky;bottom:0;background:#fff;border-top:1px solid var(--rule);padding:16px clamp(16px,3vw,36px);border-radius:0 0 12px 12px;box-shadow:0 -5px 16px #14354708}
.actions button{min-height:46px}.actions button.primary{padding-inline:25px}
@media(max-width:830px){
  .grid{grid-template-columns:minmax(0,1fr);gap:14px}.progress{width:100%}header{padding:20px 0}
  #list{display:none}#purpose,#jump{display:block;grid-column:1/-1}.filters{padding:12px;grid-template-columns:minmax(0,1fr) minmax(0,120px);border:none;gap:8px}.filters .line{grid-column:1/-1}
  aside{position:static}.tabs{padding:11px 14px}.actions{padding:10px 12px calc(10px + env(safe-area-inset-bottom))}.actions .row{gap:8px}
  .actions button.primary,.actions button{padding-inline:11px}.actions,.row,.menu{gap:8px}
  main{padding-top:14px}.wrap{width:94%}.hero>div:first-child{min-width:0;flex-basis:100%}
}
@media(max-width:410px){.actions button,.actions button.primary{font-size:13px;padding-inline:8px}.actions .badge{padding-inline:7px}.actions{gap:6px}.tabs{gap:5px}.tabs .row{gap:4px}.tabs button{padding-inline:8px}}
`;
function buildMentorQueue(input){
  const manifest=queueManifest(input);
  const title=manifest.title.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const code=[emptyRecord,validateRecord,decide,queueApp].map(f=>f.toString()).join('\n')+'\nqueueApp();';
  const data=JSON.stringify(manifest).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${sha(code,'base64')}'; base-uri 'none'; form-action 'none'; connect-src 'none'">
<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · 导师审核</title><style>${styles}</style></head>
<body><header><div class="wrap hero"><div><div class="eyebrow">ADVISOR MEMORY　 /　 导师审核</div>
<h1>${title}</h1><p>请逐条核对原文和建议。审核只生成本地记录，不改动 PDF 或导师记忆。</p></div>
<div class="progress" role="status"><div class="line"><span id="caption">审核进度</span><b id="done"></b></div>
<progress id="bar" aria-label="已审核比例" max="1" value="0"></progress>
<div class="counts"><span>待审 <b id="pending"></b></span><span>已批准 <b id="accepted"></b></span><span>已拒绝 <b id="rejected"></b></span></div></div></div></header>
<div class="wrap record"><div><label><input type="checkbox" id="persist">在本机浏览器保存进度</label>
<p id="notice" role="status">进度仅保留在本页，下载的 JSON 可在这里重新载入。</p></div>
<div class="menu"><input type="file" accept=".json,application/json" id="file" hidden>
<button id="load">导入审核记录</button><button class="primary" id="download">下载审核记录</button></div></div>
<main class="wrap"><noscript>请在支持 JavaScript 的本地浏览器中打开。</noscript>
<div class="grid"><aside aria-label="审核队列"><div class="filters"><div class="line"><h2>意见列表</h2><span class="sub" id="count"></span></div>
<select id="doc" aria-label="按稿件筛选"><option value="">全部稿件</option></select>
<select id="status" aria-label="按状态筛选"><option value="">全部状态</option><option value="pending">待审核</option><option value="accepted">已批准</option><option value="rejected">已拒绝</option></select>
<select id="purpose" aria-label="按修改目的筛选"><option value="">全部修改目的</option></select>
<select id="jump" aria-label="选择要审核的建议"></select></div><div id="list"></div></aside>
<div id="empty" role="status" hidden>没有符合筛选条件的建议。可以切换稿件、修改目的或状态，或下载当前审核记录。</div>
<article id="card" hidden><div class="tabs"><span id="pdf"></span><div class="row">
<button id="back">上一条</button><span id="position" class="sub"></span><button id="next">下一条</button></div></div>
<div class="body"><h2 id="itemTitle" tabindex="-1"></h2><p class="meta" id="meta"></p>
<h3 class="label">原文摘录</h3><blockquote id="excerpt"></blockquote>
<h3 class="label">模型建议</h3><p id="advice" class="para"></p>
<details id="related" hidden><summary>同一处原文的其他建议 · 逐条独立审核</summary><div id="others"></div></details>
<h3 class="label">修改依据</h3><p id="why" class="para"></p>
<details id="evidence"><summary id="references"></summary><div id="passages"></div></details>
<div class="line editor"><label for="edit">给学生的意见</label><button id="original">恢复模型原文</button></div>
<textarea id="edit" rows="7" spellcheck="false" autocorrect="off" autocomplete="off" aria-describedby="help"></textarea>
<p id="help" class="sub">可直接修改。任何改动都会重置为待审核，批准时以编辑框内的文字为准。</p></div>
<div class="actions"><span id="badge" role="status"></span><div class="row">
<button id="undo">撤销决定</button><button class="no" id="reject">拒绝</button><button class="primary" id="accept">批准这条建议</button></div></div></article></div></main>
<script id="manifest" type="application/json">${data}</script><script>${code}</script></body></html>`;
}

module.exports={buildMentorQueue,queueManifest,validateRecord,emptyRecord,decide};
