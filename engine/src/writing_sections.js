'use strict';

// The first reader gets an ordered prefix of the original PDF blocks. Only
// heading recognition uses normalized text. Never cut a block in two and
// then pass a ref which would expose the rest of it to the reader.
const number=/^(?:chapter\s+\d+|section\s+\d+|[IVXLCDM]+|\d+(?:\.\d+)*)(?:[.、:)]?\s+|[.、:)]?(?=\p{Script=Han}))|^第[零〇一二三四五六七八九十百\d]+[章节篇][、.:]?\s*|^(?:[A-Z]\.|[一二三四五六七八九十]+、|\([一二三四五六七八九十]+\))\s*/iu;
const introduction=/^(?:introduction(?: (?:and|&) (?:motivation|background|related work))?|引言|绪论|前言|绪言)$/iu;
const related=/^(?:(?:background (?:and|&) )?(?:related (?:work|works|research)|prior work|literature review)|(?:国内外)?(?:研究现状|相关工作|相关研究|文献综述))$/iu;
const contributions=/^(?:(?:(?:our|the) )?(?:(?:key|main|primary|major) )?contributions?(?: of this (?:paper|work))?|(?:本(?:文|研究)的?)?(?:主要)?(?:贡献|创新点|研究内容与创新点))$/iu;
const boundaries=[
  /^(?:preliminaries|background|problem (?:statement|formulation|definition|setup))$/iu,
  /^(?:(?:our|proposed) )?(?:methods?|methodology|approach|framework|model|architecture|system|network|algorithm|implementation|training|simulation|datasets?)(?: (?:overview|details|setup|design))?$/iu,
  /^(?:materials? (?:and|&) methods?|methods? (?:and|&) (?:materials?|experiments)|datasets? (?:and|&) evaluation)$/iu,
  /^(?:experiments?(?: [IVX\d]+)?|experimental (?:setup|design|evaluation|results|analysis)|evaluation|results?)(?: (?:and|&) (?:results|discussion|analysis))?$/iu,
  /^(?:discussion|limitations|conclusions?(?: and future work)?|acknowledg(?:e)?ments|references|bibliography|appendi(?:x|ces)(?: [A-Z\d])?|supplementary (?:materials?|information))$/iu,
  /^(?:问题(?:描述|定义|建模)|(?:研究|实验|分析)?方法(?:和过程)?|(?:材料|数据)(?:与|和)方法|技术路线|系统设计|算法设计|实验(?:设置|设计|结果|与分析)?|仿真(?:分析|结果)?|结果(?:与讨论|分析)?|讨论|结论(?:与展望)?|致谢|参考文献|附录[A-Z\d]?|补充材料)$/iu
];
const cue=/(?:^|[.!?。！？]\s*)(?:(?:our|the) (?:(?:main|key|primary|major) )?contributions? (?:of this (?:work|paper) )?(?:are|is|can be|include)\b|we (?:make|summarize) (?:the following |our |\w+ )?contributions?\b|本(?:文|研究)(?:的)?(?:主要)?(?:贡献|创新点|创新之处|工作)(?:包括|如下|有|为|是|在于|可以概括))/iu;
const normalize=t=>t.normalize('NFKC').replace(/\s+/gu,' ').trim();

function heading(line){
  if(/(?:\.{2,}|…|·{2,}|_{2,})\s*(?:\d+|[ivx]+)$/iu.test(line))return 'toc';
  const spaced=/\p{Script=Han}/u.test(line)?line.replace(/\s/g,''):line;
  const compact=spaced.replace(number,'').replace(/[.:]$/u,'').trim();
  if(introduction.test(compact))return 'intro';
  if(related.test(compact))return 'related';
  if(contributions.test(compact))return 'contribution';
  if(compact.toLowerCase()==='background'&&/^\d+\.\d+/.test(line))return;
  if(boundaries.some(pattern=>pattern.test(compact)))return 'end';
}

function major(line){
  if(/^\d+\s+(?:[kMG]?Hz|[kM]?Pa|[kM]?W|N|V|°C|[cm]?m|ms|s|[mµ]?A|[kMG]?B|[kM]?bps)(?:\s|$)/u.test(line))return false;
  // Unfamiliar chapter titles are stop signals, too. Do not interpret
  // numbered prose (especially contribution lists) as a new section.
  const compact=line.replace(/\s+/g,'');
  return /^(?:chapter|section)\s+\d+/iu.test(line)||
    /^第[零〇一二三四五六七八九十百\d]+[章篇]/u.test(compact)||
    /^(?:[IVXLCDM]+\.|\d+)\s+\p{Lu}/u.test(line)||
    /^(?:\d+[.、:]|[一二三四五六七八九十]+、)\s*\p{L}[^.?!。！？,，;；]*$/u.test(line);
}

function inspect(text){
  const full=normalize(text);
  const exact=heading(full);
  if(exact&&exact!=='toc')return {kind:exact,full,body:false};
  const lines=text.split(/\r?\n/).map(normalize).filter(Boolean);
  // Two-column PDFs can wrap a title or combine a title and its body.
  // Never expose a block straddling the start of a later section.
  const lineKind=line=>heading(line)||(line.includes(':')?heading(line.split(':')[0]):undefined);
  if(lines.slice(1).some(line=>['intro','related','contribution','end'].includes(lineKind(line))))
    return {kind:'ambiguous'};
  if(exact)return {kind:exact,full,body:false};
  const kind=lineKind(lines[0]||'')||(major(full)?'chapter':undefined);
  return {kind,full,body:/\p{L}/u.test(full)};
}

// Chapter extracts often have a numbered running head on both recto and
// verso pages. Keep those blocks in the source order, but do not treat
// them as a section cut. Require a standalone chapter marker and matching
// numbering so ordinary articles still use the conservative parser below.
function chapterStages(entries){
  const start=entries.findIndex(([,t])=>!/^(?:\d+|[ivxlcdm]+)$/iu.test(normalize(t)));
  const label=/^chapter (\d+)$/iu.exec(normalize(entries[start]?.[1]||''));
  if(!label)return;
  const n=label[1];
  const cuts=[{id:'opening',start:0}];
  let intro=false,section=0,body=false;
  for(let i=start+1;i<entries.length;i++){
    const [ref,t]=entries[i],s=normalize(t);
    if(/#0$/.test(ref)&&(/^(?:\d+ Chapter \d+\. |\d+\.\d+\. .+ \d+$)/iu.test(s)))continue;
    const m=/^(\d+)\.(\d+)\.?\s+(.+)$/u.exec(s);
    const title=m?.[3]||s;
    const type=heading(title);
    if(m&&m[1]!==n||type==='toc')return [];
    if(!intro){
      if(type==='intro'){
        intro=true;
        section=m?Number(m[2]):0;
      }else if(m||type==='end')return [];
      continue;
    }
    if(type==='intro'||/\n\s*\d+\.\d+\s+\p{Lu}/u.test(t)&&!m)return [];
    const chapter=/^chapter \d+(?:[.: ]|$)/iu.test(s)&&!/^chapter \d+(?: chapter \d+)+$/iu.test(s);
    const contribution=type==='contribution'||/^(?:research (?:problems|questions) and )?(?:main )?contributions$/iu.test(title);
    const background=/^(?:motivation|background|problem motivation)$/iu.test(title);
    if(m){
      if(Number(m[2])<=section)return [];
      section=Number(m[2]);
    }
    if(!m&&!chapter&&!['end','related','contribution'].includes(type)){
      if(/\p{L}/u.test(s))body=true;
      continue;
    }
    if(!body&&!background)return [];
    if(!chapter&&(type==='related'||contribution)){
      const id=contribution?'contribution':'related';
      if(cuts.some(c=>c.id===id))return [];
      cuts.push({id,start:i});body=false;
    }else if(!background){
      return cuts.map(({id,start},j)=>({id:cuts.length===1?'introduction':id,
        refs:entries.slice(start,cuts[j+1]?.start??i).map(([key])=>key)}));
    }
  }
  return [];
}

function readingStages(manuscript,{chapters=true}={}){
  const entries=Object.entries(manuscript);
  if(chapters&&entries.every(([,t])=>typeof t==='string')){
    const stages=chapterStages(entries);
    if(stages)return stages;
  }
  const cuts=[{id:'opening',start:0}];
  const blocks=[];
  let intro=-1,end=-1;
  for(const [i,[ref,text]] of entries.entries()){
    if(typeof text!=='string')return [];
    const block=inspect(text),{kind,full}=block;
    blocks.push({...block,ref});
    if(kind==='ambiguous')return [];
    if(kind==='intro'){
      if(intro!==-1)return [];
      intro=i;
      continue;
    }
    if(intro<0){
      if(kind==='end')return [];
      continue;
    }
    if(kind==='end'||kind==='chapter'){end=i;break;}
    if(kind==='toc')return [];
    if(kind==='related'){
      if(cuts.some(c=>c.id==='related'))return [];
      cuts.push({id:'related',start:i});
    }else if((kind==='contribution'||cue.test(full)) && !cuts.some(c=>c.id==='contribution')){
      let start=i,prior=i-1;
      // A contribution lead-in can start on one page and finish on the
      // next. Keep the entire sentence, including any intervening footer.
      while(prior>intro && /^\d+$/.test(blocks[prior].full))prior--;
      if(!kind && /^\p{Ll}/u.test(full) && prior>cuts.at(-1).start &&
          !blocks[prior].kind && !/[.!?。！？:]$/u.test(blocks[prior].full))start=prior;
      cuts.push({id:'contribution',start});
    }
  }
  if(intro<0||end<0)return [];
  const stages=[];
  for(const [i,{id,start}] of cuts.entries()){
    const until=cuts[i+1]?.start??end;
    if(!blocks.slice(Math.max(start,intro),until).some(b=>b.body))return [];
    stages.push({id:cuts.length===1?'introduction':id,refs:blocks.slice(start,until).map(b=>b.ref)});
  }
  return stages;
}
module.exports={readingStages};
