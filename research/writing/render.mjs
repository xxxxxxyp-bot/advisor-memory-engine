import {readFileSync} from 'node:fs';
const names={W01:'研究动机',W02:'问题界定',W03:'相关工作',W04:'研究空白',W05:'方法动机',W06:'贡献界定',W07:'论证衔接',W08:'证据范围'};
const variants={problem:'初稿',repair:'针对性修订',cosmetic:'只改措辞',alternative:'替代写法',verboseGap:'长版对照',concisePass:'短版对照'};
const judgements={RAISE:'建议批注',ALLOW:'可放行',UNSURE:'不确定'};
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const cell=(title,text)=>'<section class="cell"><h3>'+esc(title)+'</h3><p>'+esc(text)+'</p></section>';

export function render({report,rules,links,groups,sources}){
  function card(r){
    const g=groups.find(x=>x.group===r.id);
    const held=g.status==='needs_review';
    const related=links.filter(x=>x.id===r.id);
    const refs=r.sourceIds.map(id=>{
      const src=sources.find(s=>s.id===id);
      return '<a rel="noopener noreferrer" target="_blank" href="'+esc(src.url)+'">'+esc(src.credit)+'</a>';
    });
    const examples=Object.entries(variants).map(([k,name])=>{
      const v=g.variants.find(x=>x.kind===k);
      if(!v)return '';
      return '<section class="cell"><h3>'+esc(name)+'</h3><p>'+esc(v.passage)+'</p><small>预期'+judgements[v.expected]+'　<span class="'+(v.expected===v.blindDecision?'':'warn')+'">盲读'+judgements[v.blindDecision]+'</span></small><p class="muted">'+esc(v.readerReason)+'</p></section>';
    }).join('');
    const domain=related.map(x=>'<p class="line">'+esc(x.focus)+'<br><small>'+esc(x.pack)+' · '+esc(x.criterionId)+' · 阻塞 '+x.TRIGGERS_BLOCK+' / 放行 '+x.SATISFIES_PASS+' / 豁免 '+x.IGNORED_WHEN+'</small></p>').join('');
    return '<details data-id="'+r.id+'" data-subset="'+(held?'hold':'keep')+'"'+(r.id==='W08.3'?' open':'')+'>'+
      '<summary><small>'+r.id+'</small>'+esc(r.title)+'<span class="tag'+(held?' warn':'')+'">'+(held?'需复核':'初筛候选')+'</span></summary>'+
      '<div class="body"><h2>L0　'+names[r.parent]+'</h2><p>'+esc(r.principle)+'</p>'+
      '<div class="grid">'+cell('什么时候提问',r.trigger)+cell('什么时候放行',r.pass)+'</div><p>'+esc(r.check)+'</p>'+
      (related.length?'<h2>L1　关联的领域判据</h2>'+domain:'')+
      '<h2>L2　合成对照</h2><p>'+esc(g.context)+'</p>'+
      (held?'<div class="note warn">暂缓使用　'+esc(g.flags.join(' ')||'盲读存在分歧。')+'</div>':'')+
      '<div class="grid">'+examples+'</div><h2>生成时的判断依据</h2><p>'+esc(g.reason)+'</p>'+
      (g.controlReason?'<p>'+esc(g.controlReason)+'</p>':'')+
      '<div class="actions"><label>这组案例是否值得保留？ <select><option value="">尚未选择</option><option value="retain">建议保留</option><option value="revise">需要重写</option><option value="exclude">建议排除</option></select></label></div>'+
      '<div class="sources">提炼参考　'+refs.join('　')+'</div></div></details>';
  }
  const {domain,synthetic,evaluation:e}=report;
  const sub={
    metrics:[[rules.length,'L0 通用判据候选'],[domain.criteria,'L1 既有领域判据'],[domain.examples,'L2 既有领域案例'],[e.combined.total,'L2 新编合成段落']].map(([n,s])=>'<div><b>'+n+'</b><span>'+s+'</span></div>').join(''),
    summary:synthetic.groups+' 组中 '+synthetic.candidates+' 组列为初筛候选，'+synthetic.held.length+' 组需复核。六次独立会话使用同一模型，每段只判一次。基础对照与预期一致 '+e.main.agree+'/'+e.main.total+'，篇幅反向对照 '+e.controls.agree+'/'+e.controls.total+'。这些数字仅检查样本标签，不能推算真实审稿准确率。',
    parents:Object.entries(names).map(([id,name])=>'<option value="'+id+'">'+id+' '+name+'</option>').join(''),
    cards:rules.map(card).join('\n'),digest:report.digest
  };
  return readFileSync(new URL('./template.html',import.meta.url),'utf8').replace(/{{(\w+)}}/g,(_,k)=>sub[k]);
}
