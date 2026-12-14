'use strict';

// A citation may straddle the physical page break. Match a suffix and a
// prefix, never arbitrary fragments in separate blocks. Ignore only a footer
// that exactly equals the printed page number.
function continuation(manuscript,quote,sourceQuote) {
  if(typeof quote!=='string'||!quote.trim())return null;
  const words=quote.trim().split(/\s+/);
  if(words.length<2)return null;
  const entries=Object.entries(manuscript);
  const hits=[];
  for(let i=0;i<entries.length-1;i++){
    const [a,left]=entries[i],page=Number(/^p(\d+)#\d+$/.exec(a)?.[1]);
    if(!page||left.trim()===String(page))continue;
    let j=i+1;
    if(entries[j][0].startsWith('p'+page+'#')&&entries[j][1].trim()===String(page))j++;
    const [b,right]=entries[j]||[];
    if(!b?.startsWith('p'+(page+1)+'#'))continue;
    if(!sourceQuote(left+'\n'+right,quote))continue;
    for(let cut=1;cut<words.length;cut++){
      const l=sourceQuote(left,words.slice(0,cut).join(' '));
      if(!l||!left.trimEnd().endsWith(l))continue;
      const r=sourceQuote(right,words.slice(cut).join(' '));
      if(!r||!right.trimStart().startsWith(r))continue;
      if(![l,r].every(part=>/\p{L}/u.test(part)))continue;
      hits.push({ref:a,quote:l,originalQuote:quote,quoteParts:[{ref:a,quote:l},{ref:b,quote:r}]});
    }
  }
  return hits.length===1?hits[0]:null;
}
function answerRefs(a){
  return a.quoteParts?.map(part=>part.ref)||[a.ref];
}
module.exports={continuation,answerRefs};
