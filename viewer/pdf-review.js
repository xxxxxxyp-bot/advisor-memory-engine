import {edition} from './ferris.js';
const robot='<svg viewBox="0 0 32 32"><path d="M16 10V5m-2 0h4" fill="none" stroke="currentColor" stroke-width="2"/><rect x="4" y="10" width="24" height="18" rx="6" fill="currentColor"/><path d="M10 16v4m12-4v4m-9 3h6" stroke="white" stroke-width="2"/></svg>';
const face='<svg viewBox="0 0 32 32"><circle cx="16" cy="17" r="13" fill="#f4ce8c"/><path d="M4 14Q4 -3 21 4Q28 4 29 14L21 9 10 12Z" fill="#443532"/><g fill="none" stroke="#433"><circle cx="10" cy="16" r="4"/><circle cx="21" cy="16" r="4"/><path d="M14 16h3m-5 7q4 3 8-1"/></g></svg>';
function el(tag,text,cls){const n=document.createElement(tag);n.textContent=text||'';if(cls)n.className=cls;return n;}
const categories={science:'Science',quantitative:'Quantitative',reproducibility:'Reproducibility',submission:'Submission',writing:'Writing',visual:'Visual evidence',organization:'Organization'};
const severities={MUST_BLOCK:'Blocker',SHOULD_RAISE:'Should raise',TIER2_RADAR:'Tier 2 radar'};
const writingNames={W01:'Motivation',W02:'Research question',W03:'Prior work',W04:'Research gap',
  W05:'Design rationale',W06:'Contributions',W07:'Transitions and terms',W08:'Claim scope'};

export function writingChoice(note,locked,onEdit){
  if(note.writingRuleId && (locked||note.source==='ai'))
    return el('small',note.writingRuleId+' · '+writingNames[note.writingRuleId],'writing-choice');
  if(note.source!=='manual'||locked)return null;
  if(!note.excerpt?.trim())return el('small','Select a passage before adding a note to teach a writing preference.','writing-choice');
  const field=el('select','','writing-choice');
  field.setAttribute('aria-label','Personal writing memory');
  for(const [id,name] of Object.entries({'':'General note',...writingNames})){
    const option=el('option',id?id+' · '+name:name);
    option.value=id;
    field.append(option);
  }
  field.value=note.writingRuleId||'';
  field.onclick=e=>e.stopPropagation();
  field.onchange=()=>{
    if(field.value)note.writingRuleId=field.value;
    else delete note.writingRuleId;
    onEdit();
  };
  return field;
}

export function sharedExcerpts(annotations){
  const groups=new Map();
  for(const a of annotations){
    if(a.source!=='ai'||a.status==='rejected'||!a.excerpt)continue;
    const key=a.page+' '+a.excerpt.replace(/\s+/gu,' ').trim().replace(/[.。]$/u,'');
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(a.id);
  }
  return new Set([...groups.values()].filter(g=>g.length>1).flat());
}

export function unverifiedDecisions(coverage){
  const ids=new Set(coverage?.unverifiedCandidates||[]);
  const rows=new Map();
  for(const row of coverage?.decisions||[]){
    // A kept comment can have a separate, unanswered sibling. Show only
    // the affected request, never the rejected model draft as a finding.
    const pending=[...(row.answerAudit||[]),row.peerReview].filter(a=>a?.auditError);
    if(pending.length){
      for(const [index,a] of pending.entries()){
        const reason=[...new Set([a.auditRetry,a.auditError].filter(Boolean))].join(' ');
        rows.set(row.id+'#'+index,{id:row.id,issue:a.request,anchor:row.anchor,refs:row.refs,auditError:reason});
      }
    } else if(row.status==='unverified'||(!row.status&&ids.has(row.id)))rows.set(row.id,row);
  }
  return [...rows.values()];
}

export function visualReviewSummary(coverage){
  const rows=coverage?.vision?.pages||[];
  const active=coverage?.visualReview===true;
  const plots=coverage?.vision?.plots||[];
  const audit=plots.length?'Plot crops '+plots.length+' · '+plots.filter(p=>p.calibration).length+' calibrated · '+plots.filter(hasBothReads).length+' read by both models.':'';
  if(!rows.length&&audit)return audit;
  if(!rows.length)return active?'Visual review enabled. Page details unavailable.':'Figures were not visually reviewed.';
  const reviewed=rows.filter(r=>r.status==='reviewed').length;
  const empty=rows.filter(r=>r.status==='empty').length;
  const failed=rows.filter(r=>r.status==='failed').length;
  const total=coverage.totalPages||rows.length;
  const stats=['Images processed '+(reviewed+empty)+'/'+total];
  if(empty)stats.push(empty+' without observations');
  if(failed)stats.push(failed+' failed');
  if(total>rows.length)stats.push((total-rows.length)+' unprocessed');
  return (active?'Visual review. ':plots.length?'Page review. ':'Text-only review. ')+stats.join(' · ')+'.'+(audit?' '+audit:'');
}

// PDF crop bounds are page points, independent of both the model raster and preview DPI.
export function plotBox(clip,page){
  if(!Array.isArray(clip)||clip.length!==4||!clip.every(Number.isFinite)||!(page?.width>0&&page?.height>0))return;
  const [x0,y0,x1,y1]=clip;
  if(x0<0||y0<0||x1>page.width||y1>page.height||x1<=x0||y1<=y0)return;
  return {x:x0/page.width,y:y0/page.height,w:(x1-x0)/page.width,h:(y1-y0)/page.height};
}

function hasBothReads({dual,reads}){
  return dual===true&&reads?.length===2&&reads.every(r=>r?.model&&!r.error&&r.reading)&&reads[0].model!==reads[1].model;
}

const numberText=value=>Number.isFinite(value)?String(Number(value.toPrecision(6))):'—';

function showSeries(parent,series,connect){
  if(!Array.isArray(series))return;
  for(const row of series){
    if(!Array.isArray(row?.points))continue;
    const points=row.points.filter(p=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1]));
    if(!points.length)continue;
    const group=el('details','','plot-points');
    const name=[row.color,row.shape].filter(v=>typeof v==='string').join(' ')||'Series';
    group.append(el('summary',name+' · '+points.length+' points'),
      el('p',points.map(([x,y])=>'('+numberText(x)+', '+numberText(y)+')').join('  ')));
    group.ontoggle=connect;
    parent.append(group);
  }
}

function plotMeasurements(plot,connect){
  const {calibration:c,geometry}=plot;
  const section=el('div','','plot-measured');
  section.append(el('strong','Measured from PDF vectors'));
  if(!c){
    section.append(el('p','Axes could not be calibrated. Coordinates below are PDF page points.','vision-warning'));
  }else{
    for(const k of ['x','y']){
      const labels=(geometry?.ticks?.[k]||[]).map(t=>t.label??numberText(t.value));
      section.append(el('p',k.toUpperCase()+' · '+c[k].scale+(labels.length?' · ticks '+labels.join(', '):'')));
    }
    const s=c.summary;
    if(s){
      const table=el('table','','plot-stats');
      table.append(el('caption','Visible markers (n = '+s.count+') and printed labels'));
      const unit=s.unit||'';
      for(const [i,cells] of [
        ['Metric','Visible ≈','Printed'],
        ['RMSE',numberText(s.rmse)+unit,numberText(s.printedRmse)+unit],
        ['Max |error|',numberText(s.max)+unit,numberText(s.printedMax)+unit]
      ].entries()){
        const row=el('tr');
        cells.forEach((v,j)=>row.append(el(i&&j?'td':'th',v)));
        table.append(row);
      }
      section.append(table,el('p','Visible maximum near x = '+numberText(s.at)+'. Tolerance ±'+numberText(s.tolerance)+unit+'.'));
      if(s.separated)section.append(el('p','The maximum differs beyond tolerance. Check whether the marks show a subset or aggregates before inferring a calculation error.','vision-warning'));
    }
    for(const aligned of c.aligned||[]){
      section.append(el('p','Table match by value set · '+aligned.text+'\nMeasured '+aligned.observed.map(numberText).join(', ')+'. Series identities remain unconfirmed.'));
    }
  }
  showSeries(section,c?c.curves:geometry?.series,connect);
  return section;
}

function plotReading(read,index,summary,connect){
  const section=el('div','','plot-reading');
  section.append(el('strong',index?'Peer reading':'Primary reading'));
  if(read?.model)section.append(el('small',read.model,'vision-model'));
  if(read?.error||!read?.reading){
    section.append(el('p',read?.error?'Failed · '+read.error:'No reading recorded','vision-error'));
    return section;
  }
  const checks=[['Axis scales and ticks',read.axesVerified],['Printed statistics',read.summaryVerified]];
  if(summary?.separated)checks.push(['Marker count and direction of gap',read.separationVerified]);
  for(const [label,matched] of checks){
    const status=matched===true?'match':matched===false?'mismatch':'not checked';
    section.append(el('span',label+' · '+status,matched===false?'plot-check vision-error':'plot-check'));
  }
  for(const k of ['x','y']){
    const ticks=Array.isArray(read[k+'Ticks'])?read[k+'Ticks'].filter(Number.isFinite).map(numberText):[];
    const title=typeof read[k+'Title']==='string'?read[k+'Title']:'';
    if(read[k+'Scale'])section.append(el('p',[k.toUpperCase(),title,read[k+'Scale'],ticks.join(', ')].filter(Boolean).join(' · ')));
  }
  if(Number.isFinite(read.printedRmse)||Number.isFinite(read.printedMax))
    section.append(el('p','Printed RMSE '+numberText(read.printedRmse)+' · maximum '+numberText(read.printedMax)));
  if(Number.isFinite(read.markerMax))
    section.append(el('p','Visible markers '+read.markerCount+' · maximum ≈ '+numberText(read.markerMax)));
  section.append(el('p',read.reading));
  showSeries(section,read.series,connect);
  return section;
}

function distributionAudit(link,connect){
  const group=el('details','','plot-distribution');
  group.append(el('summary',link.sourceLabel+' → '+link.targetLabel+' · Threshold check'),
    el('p','At each plotted threshold, the percentage of same-color source markers at or below the threshold matches the target.'));
  for(const row of link.series){
    const points=row.points.map(([x,y])=>'≤ '+numberText(x)+' '+link.unit+' → '+numberText(y)+'%');
    group.append(el('p',row.color+' · '+row.count+' source markers · '+points.length+' plotted matches\n'+points.join('  ·  ')));
  }
  group.append(el('p','Agreement of visible points does not establish that the underlying samples or qualification rules are the same.','vision-caution'));
  group.ontoggle=connect;
  return group;
}

function plotAudit(plot,status,openPage,connect,distributions){
  const audit=el('details','','plot-audit');
  const both=hasBothReads(plot);
  const label=plot.label||'Plot';
  const heading=el('div','','vision-heading');
  const link=el('button','View on page '+plot.page);
  link.setAttribute('aria-label','View '+label+' on PDF page '+plot.page);
  link.onclick=()=>openPage(plot.page,plot.clip);
  heading.append(link);
  if(plot.width&&plot.height)heading.append(el('span','Model crop · '+plot.width+' × '+plot.height+' px'));
  const summary=el('summary',label+' · '+(both?'Both models read the crop':'Paired reading incomplete'));
  if(plot.calibration?.summary?.separated)summary.append(el('span',' · Check maximum','vision-error'));
  if(status)summary.append(el('span',' · Full review — '+status));
  audit.append(summary,heading,plotMeasurements(plot,connect));
  for(const link of distributions){
    if(link.page===plot.page&&link.targetLabel===plot.label&&link.series?.length)
      audit.append(distributionAudit(link,connect));
  }
  audit.append(plotReading(plot.reads?.[0],0,plot.calibration?.summary,connect),
    plotReading(plot.reads?.[1],1,plot.calibration?.summary,connect));
  audit.ontoggle=connect;
  return audit;
}

function observationPages(items){
  const byPage=new Map();
  for(const item of items){
    if(!byPage.has(item.page))byPage.set(item.page,{page:item.page,status:'reviewed',observations:[]});
    byPage.get(item.page).observations.push(item);
  }
  return [...byPage.values()];
}

// Keep model interpretations distinct from the verbatim manuscript sources.
export function visualPanel({reviewCoverage,visualEvidence,visualConflict},openPage,connect){
  const linked=Array.isArray(visualEvidence);
  const vision=reviewCoverage?.vision;
  const rows=linked?observationPages(visualEvidence):(vision?.pages||[]);
  const plots=linked?[]:(vision?.plots||[]);
  const checks=new Map();
  const decisions=new Map((reviewCoverage?.decisions||[]).map(r=>[r.id,r.status]));
  for(const check of vision?.links||[]){
    if(!checks.has(check.visualId))checks.set(check.visualId,[]);
    checks.get(check.visualId).push(check);
  }
  const warnings=Array.isArray(vision?.warnings)?vision.warnings.filter(w=>typeof w==='string'&&w.trim()):[];
  const alert=visualConflict===true?'Visual conflict. The page may already answer this request. Check the original PDF before accepting.':'';
  if(!rows.length&&!warnings.length&&!plots.length)return alert?el('p',alert,'vision-conflict'):null;
  const count=rows.reduce((n,row)=>n+(row.status==='reviewed'?row.observations?.length||0:0),0);
  const panel=el('details','','vision-panel'+(linked?' vision-linked':''));
  const title=linked?'Check model observations ('+count+')':'Visual review · '+count+' model observation'+(count===1?'':'s');
  const summary=el('summary',alert||title,alert?'vision-conflict':'');
  if(plots.length)summary.append(el('span',' · Plot audits ('+plots.length+')'));
  if(warnings.length)summary.append(el('span',' · '+warnings.length+' warning'+(warnings.length===1?'':'s'),'vision-error'));
  if(vision?.model)summary.append(el('small',vision.model,'vision-model'));
  panel.append(summary);
  for(const warning of warnings)panel.append(el('p',warning,'vision-warning'));
  if(count)panel.append(el('p','Model observations may misread labels, numbers or symbols. Verify them against the original PDF before using them as evidence.','vision-caution'));
  panel.onclick=e=>e.stopPropagation();
  panel.ontoggle=connect;
  if(plots.length){
    panel.append(el('p','Compare each model reading with the PDF measurements. Two completed readings can disagree.','vision-caution'));
    for(const plot of plots)panel.append(plotAudit(plot,decisions.get(plot.decisionId),openPage,connect,vision.distributions||[]));
  }
  for(const row of rows){
    const section=el('div','','vision-page'),heading=el('div','','vision-heading');
    const link=el('button','Page '+row.page);
    link.setAttribute('aria-label','View PDF page '+row.page);
    link.onclick=()=>openPage(row.page);
    heading.append(link);
    section.append(heading);
    if(row.status==='failed'){
      heading.append(el('span','Failed','vision-error'));
      if(row.error)section.append(el('p',row.error,'vision-error'));
    }else if(row.status==='empty'){
      heading.append(el('span','Processed · no observations'));
    }else{
      heading.append(el('span','Reviewed'));
      for(const obs of row.observations||[]){
        const observation=el('div','','vision-observation');
        observation.append(el('small',obs.kind||'other'),el('strong',obs.label));
        if(obs.region)observation.append(el('span',obs.region));
        observation.append(el('p',obs.detail));
        for(const check of checks.get(obs.id)||[]){
          const final=decisions.get(check.decisionId);
          const status=final?' · Full review — '+final:'';
          const audit=el('details','','vision-recheck');
          audit.append(el('summary','Image recheck — '+check.status+status));
          if(check.issue)audit.append(el('p','Hypothesis — '+check.issue));
          audit.append(el('p',check.reason));
          observation.append(audit);
        }
        section.append(observation);
      }
    }
    panel.append(section);
  }
  return panel;
}

// Keep the first reading separate from the decisions made with the full paper.
export function writingPanel(coverage,showSources,connect){
  const audit=coverage?.writingReview;
  const record=value=>value&&typeof value==='object'&&!Array.isArray(value);
  if(!record(audit))return null;
  const rows=list=>Array.isArray(list)?list.filter(record):[];
  const string=value=>typeof value==='string'?value:'';
  const countable=n=>Number.isSafeInteger(n)&&n>=0;
  const label=(labels,value,fallback)=>typeof value==='string'&&Object.hasOwn(labels,value)?labels[value]:fallback;
  const stages=rows(audit.stages),decisions=rows(audit.decisions),separated=audit.separated===true;
  const states={complete:'Complete',partial:'Partial',skipped:'Skipped',failed:'Failed'};
  const sections={opening:'Opening',related:'Related work',contribution:'Contributions',introduction:'Introduction'};
  const outcomes={keep:'Retained',resolved:'Resolved',duplicate:'Duplicate',unverified:'Unverified'};
  const panel=el('details','','peer-audit writing-review');
  const status=label(states,audit.status,'Unknown');
  const summary=el('summary','Writing review · '+status);
  const pending=decisions.filter(d=>d.status==='unverified').length;
  if(pending)summary.append(el('span',' · '+pending+' unverified','vision-error'));
  panel.append(summary);
  if(string(audit.reason))panel.append(el('p',audit.reason,audit.status==='complete'?'':'vision-warning'));
  if(countable(audit.rules))panel.append(el('p','Criteria · '+audit.rules+' general · '+(countable(audit.personalRules)?audit.personalRules:0)+' personal'));
  if(separated){
    panel.append(el('p','The opening reader decides where clarification is needed. The full paper supplies evidence for the proposed edit.'));
    const w=audit.workflow,stats=[];
    if(countable(w?.fullTextPasses))stats.push('Full-text passes '+w.fullTextPasses);
    if(countable(w?.checked)&&countable(w?.requested)&&w.checked<=w.requested)
      stats.push('Facts checked '+w.checked+' / '+w.requested);
    if(typeof w?.peer==='boolean')stats.push(w.peer?'Second reader':'Single reader');
    if(stats.length)panel.append(el('p',stats.join(' · ')));
  }
  const ids=list=>Array.isArray(list)?[...new Set(list.filter(id=>typeof id==='string'&&id.trim()))]:[];
  const manuscriptRef=ref=>typeof ref==='string'&&/^p[1-9]\d*#\d+$/.test(ref);
  const layers=audit.layers;
  if(layers){
    const counts=[];
    for(const [field,label] of [['l0','L0 writing rules'],['l1','L1 domain criteria'],['l2','L2 synthetic groups'],['release','L2 pass examples'],['transfer','L2 transfer contrasts']]){
      if(Array.isArray(layers[field]))counts.push(label+' '+ids(layers[field]).length);
    }
    for(const [field,label] of [['variants','Synthetic passages'],['episodes','Domain cases']]){
      if(Number.isInteger(layers[field])&&layers[field]>=0)counts.push(label+' '+layers[field]);
    }
    if(counts.length)panel.append(el('h4','Teaching material sent for review'),el('p',counts.join(' · ')));
  }
  function showIds(item,label,list){
    const values=ids(list);
    if(values.length)item.append(el('p',label+' · '+values.join(', ')));
  }
  function row(title){
    const item=el('details','','peer-question');
    item.append(el('summary',title));
    item.ontoggle=connect;
    panel.append(item);
    return item;
  }
  if(stages.length)panel.append(el('h4','First reading'));
  for(const s of stages){
    const name=label(sections,s.id,'Section');
    const count=Number.isInteger(s.questions)?' · '+s.questions+(s.questions===1?' question':' questions'):'';
    const item=row(name+(s.error?' · Incomplete':count));
    if(string(s.understanding))item.append(el('p',s.understanding));
    showIds(item,'L0 writing rules',s.ruleIds);
    if(string(s.error))item.append(el('p',s.error,'vision-warning'));
    if(manuscriptRef(s.endRef))showSources?.(item,[s.endRef],'Read through');
  }
  if(audit.outline){
    const s=audit.outline;
    const item=row(['Independent outline',string(s.model)].filter(Boolean).join(' · '));
    if(string(s.understanding))item.append(el('p',s.understanding));
    if(string(s.error))item.append(el('p',s.error,'vision-warning'));
    if(manuscriptRef(s.endRef))showSources?.(item,[s.endRef],'Read through');
  }
  if(decisions.length)panel.append(el('h4',separated?'Reading and evidence decisions':'Full manuscript check'));
  if(record(audit.counterReview)&&countable(audit.counterReview.requested)){
    const {model,verified,requested}=audit.counterReview;
    const count=Array.isArray(verified)?verified.length:0;
    panel.append(el('p',(string(model)||'Peer')+' · Counter-readings with verified excerpts · '+count+' / '+requested,
      count===requested?'':'vision-warning'));
  }
  const reading={bridge:'Clarify here',allow:'Pass as written',duplicate:'Duplicate'};
  const facts={supported:'Supported',uncertain:'Uncertain',contradicted:'Contradicted',unverified:'Unverified'};
  for(const d of decisions){
    const outcome=label(outcomes,d.status,'Unverified');
    const item=row([outcome,string(d.detailId)||string(d.ruleId),string(d.issue)||string(d.anchor)].filter(Boolean).join(' · '));
    if(string(d.quote))item.append(el('blockquote',d.quote));
    if(manuscriptRef(d.originalAnchor)&&manuscriptRef(d.anchor))item.append(el('p','Unique passage located at '+d.anchor+' (original address '+d.originalAnchor+')'));
    if(string(d.expectation))item.append(el('p','Reader expectation · '+d.expectation));
    const linked=new Set();
    function sources(title,values){
      const refs=ids(values).filter(manuscriptRef);
      if(refs.length)showSources?.(item,refs,title);
      for(const ref of refs)linked.add(ref);
    }
    if(separated&&record(d.reader)){
      const r=d.reader;
      item.append(el('p',['Opening alone',label(reading,r.verdict,'Unverified'),string(r.kind).replaceAll('_',' ')].filter(Boolean).join(' · '),'peer-outcome'));
      if(string(r.reason))item.append(el('p',r.reason));
      if(r.explicitPass&&string(r.originalReason))item.append(el('p','Before local evidence check · '+r.originalReason));
      if(manuscriptRef(r.location?.anchor))item.append(el('p','Merged edit at '+r.location.anchor));
      if(record(r.benefit)){
        if(string(r.benefit.known))item.append(el('p','Already stated'),el('blockquote',r.benefit.known));
        if(string(r.benefit.gain))item.append(el('p','Missing inference · '+r.benefit.gain));
        sources('Existing explanation',[r.benefit.knownRef]);
      }
      if(string(r.explicitCheck))item.append(el('p','Local evidence check · '+r.explicitCheck));
      sources('Opening passages',[d.anchor,...ids(r.refs)]);
    }
    if(separated&&record(d.consistency)){
      const links=rows(d.consistency.links);
      if(links.length){
        item.append(el('p','Related scientific questions · '+links.length));
        sources('Shared evidence',links.flatMap(link=>ids(link.refs)));
      }
      for(const [i,check] of rows(d.consistency.checks).entries()){
        for(const risk of rows(check.risks)){
          if(string(risk.reason))item.append(el('p','Draft '+(i+1)+' held · '+risk.reason,'vision-warning'));
        }
      }
      if(string(d.addition))item.append(el('p','What the edit adds · '+d.addition));

    }
    if(separated&&record(d.proof)){
      const v=d.proof;
      item.append(el('p','Independent wording check · '+(string(v.verdict)||'unverified'),v.verdict==='supported'?'peer-outcome':'vision-warning'));
      if(string(v.draft))item.append(el('blockquote',v.draft));
      if(string(v.reason))item.append(el('p',v.reason));
      sources('Checked wording against',v.refs);
    }
    if(separated&&record(d.fact)){
      const f=d.fact;
      item.append(el('p','Full-text evidence · '+label(facts,f.status,'Unverified'),f.status==='supported'?'peer-outcome':'vision-warning'));
      if(string(f.reason))item.append(el('p',f.reason));
      sources('Evidence passages',f.refs);
    }
    if(string(d.counterReading))item.append(el('p','Reason to allow the passage · '+d.counterReading));
    if(string(d.reason)&&(!separated||d.reason!==d.reader?.reason&&d.reason!==d.fact?.reason))item.append(el('p',d.reason));
    if(string(d.warning))item.append(el('p',d.warning,'vision-warning'));
    if(Array.isArray(d.conflict))for(const v of d.conflict){
      if(!v||typeof v.reason!=='string')continue;
      item.append(el('p',label(outcomes,v.status,'Unverified')+' · '+v.reason,'vision-warning'));
      const evidence=Array.isArray(v.evidence)?v.evidence:[];
      for(const e of evidence)if(manuscriptRef(e?.ref)&&typeof e.quote==='string')
        item.append(el('blockquote',e.ref+' · '+e.quote));
    }
    if(d.status==='keep'&&string(d.comment))item.append(el('p',d.comment,'peer-outcome'));
    showIds(item,'L0 writing rules',d.memory?.rules);
    showIds(item,'L1 domain criteria',d.memory?.domain);
    showIds(item,'L2 synthetic examples',d.memory?.examples);
    if(separated)showIds(item,'L2 pass examples',[d.reader?.releaseId,...ids(d.memory?.release)]);
    sources('Check source passages',[d.anchor,...ids(d.refs)].filter(ref=>!linked.has(ref)));
  }
  panel.ontoggle=connect;
  return panel;
}

// Render source text and model replies as text nodes even in live mode.
export function protocolPanel(coverage,showSources,connect){
  const audit=coverage?.protocolReview;
  const facts=coverage?.controllerFacts||[];
  const edits=coverage?.scopeEdits||[];
  const reviews=[coverage?.protocolResolution,coverage?.roleReview].filter(Boolean);
  if(!audit&&!facts.length&&!edits.length&&!reviews.length)return null;
  const panel=el('details','','peer-audit');
  panel.append(el('summary','Experimental scope · '+facts.length+' source facts · '+edits.length+' edits'));
  function item(title,lines,refs){
    const row=el('details','','peer-question');
    row.append(el('summary',title));
    for(const line of lines.filter(Boolean))row.append(el('p',line));
    showSources?.(row,[...new Set(refs.filter(Boolean))],'Locate evidence');
    row.ontoggle=connect;panel.append(row);
  }
  if(audit){
    for(const reader of audit.readers)if(reader.error)panel.append(el('p',reader.model+' · '+reader.error,'vision-warning'));
    for(const [key,lead] of Object.entries(audit.leads)){
      const lines=audit.readers.map(({model,checks})=>model+' · '+(checks[key]?checks[key].status+' · '+checks[key].reason:'Unverified'));
      const status=audit.unresolved.includes(key)?'Check manually':audit.covered.includes(key)?'Covered by another note':
        audit.added.some(a=>a.fields.includes(key))?'Drafted':'No new note';
      item(status+' · '+lead.question,lines,[...lead.refs,...audit.readers.map(r=>r.checks[key]?.ref)]);
    }
  }
  for(const review of reviews){
    if(review.error)panel.append(el('p',review.error,'vision-warning'));
    for(const check of review.checks){
      item(check.key+' · '+(check.verified?check.status:'Unverified')+
        (check.restored!=null?' · Restored':check.added!=null?' · Drafted':''),
        [check.reason,check.residual&&'Local qualification · '+check.residual,check.quote],[check.ref]);
    }
  }
  for(const edit of edits)item(edit.kind,[edit.before,edit.mergedComment,edit.reason,edit.after||'Removed'],edit.refs);
  for(const f of facts)item([f.platform,f.controller,f.symbol,f.quantity,f.value!=null?f.value+' '+f.unit:null,f.role].filter(Boolean).join(' · '),[f.quote],[f.ref]);
  panel.ontoggle=connect;
  return panel;
}

// A successful audit can dismiss a request. Count restorations separately.
export function peerPanel(coverage,showSources,connect){
  const peer=coverage?.peerReview;
  const requests=new Set(peer?.requests||[]);
  const rows=(coverage?.decisions||[]).filter(r=>r.pendingRestore||r.peerReview||requests.has(r.id));
  if(!peer&&!rows.length&&!coverage?.peerChallenge)return null;
  const restored=r=>(r.pendingRestore||r.restoreEvidence)&&r.status==='keep'&&r.peerReview?.verified;
  const panel=el('details','','peer-audit');
  const summary=el('summary','Peer review · '+rows.filter(restored).length+' restored');
  const pending=rows.filter(r=>r.pendingRestore&&r.status==='unverified').length;
  if(pending)summary.append(el('span',' · '+pending+' pending'));
  if(peer?.error)summary.append(el('span',' · Failed','vision-error'));
  else if(requests.size)summary.append(el('span',' · '+(peer.verified?.length||0)+'/'+requests.size+' verified'));
  if(peer?.model)summary.append(el('small',peer.model,'vision-model'));
  panel.append(summary);
  if(peer?.error)panel.append(el('p',peer.error,'vision-warning'));
  if(rows.length)panel.append(el('p','This check covers selected questions only. Verified answers can also dismiss a request.'));
  const finalCheck=coverage?.peerChallenge;
  if(finalCheck){
    if(finalCheck.error)panel.append(el('p','Cross-batch check failed · '+finalCheck.error,'vision-warning'));
    else panel.append(el('p','Cross-batch check · '+finalCheck.checked+' drafts reviewed · '+finalCheck.changes.length+' verified challenges'));
    for(const r of coverage.decisions||[]){
      if(!r.challenge)continue;
      const item=el('details','','peer-question');
      item.append(el('summary',r.challenge.applied?'Applied revision':'Check this request'),el('p',r.challenge.before.comment),
        el('p',r.challenge.reason),el('blockquote',r.challenge.quote));
      showSources?.(item,[r.challenge.ref],'Check source passages');
      panel.append(item);
    }
  }
  for(const r of rows){
    const item=el('details','','peer-question');
    const proof=r.restoreEvidence,check=r.peerReview;
    const outcome=restored(r)?'Restored for review':r.status==='drop'?'Dismissed':r.status==='merge'?'Merged with another finding':
      r.status==='keep'?'Kept for review':r.pendingRestore?'Restoration pending':'Awaiting verification';
    const request=proof?.request||check?.request||r.issue||'Review question';
    item.append(el('summary',outcome+' · '+request));
    if(proof?.previousStatus)item.append(el('p','Earlier decision · '+proof.previousStatus+(proof.previousReason?' — '+proof.previousReason:'')));
    if(proof?.reason)item.append(el('p','Reason to revisit · '+proof.reason));
    if(proof?.quote)item.append(el('blockquote',proof.quote));
    if(check){
      item.append(el('p',[check.model,check.verified?'Verified':'Unverified',check.status].filter(Boolean).join(' · '),'peer-outcome'));
      if(check.answer)item.append(el('p',check.answer));
      if(check.quote)item.append(el('blockquote',check.quote));
      if(check.impact)item.append(el('p',check.impact));
    }else item.append(el('p','No independent answer recorded.','vision-warning'));
    const refs=[...new Set([proof?.ref,check?.ref,r.anchor,...(r.refs||[])].filter(Boolean))];
    showSources?.(item,refs,'Check source passages');
    item.ontoggle=connect;
    panel.append(item);
  }
  panel.ontoggle=connect;
  return panel;
}

const purposes={mechanism:'Physical assumptions',alternative:'Design choice',structure:'Chapter sequence',
  'figure-duplication':'Artwork reuse','figure-readability':'Legibility','figure-layout':'Panel grouping',
  interface:'Information flow',logic:'Rationale',comparison:'Comparison',scope:'Scope'};
function addClassification(card,{category,severity,purpose}){
  const tags=el('div','','classification');
  if(Object.hasOwn(severities,severity)){
    const badge=el('span',severities[severity],'severity '+severity);
    badge.title=severity;
    tags.append(badge);
  }
  if(Object.hasOwn(categories,category))tags.append(el('span',categories[category]));
  if(Object.hasOwn(purposes,purpose))tags.append(el('span',purposes[purpose]));
  if(tags.childElementCount)card.append(tags);
}

// Only persisted advisor decisions can appear on the manuscript. A
// rejected suggestion stays in the list so the advisor can revisit it.
function approved(a){
  return (a.source==='ai'&&a.status==='accepted'||a.source==='manual'&&a.status==='saved')&&
    typeof a.text==='string'&&!!a.text.trim();
}
function reviewed(a){
  return approved(a)||a.source==='ai'&&a.status==='rejected';
}

// Keep the local editor responsive while serializing whole-list writes.
// A failed save or an out-of-date revision must never enable export.
export function reviewSession(p,api,onChange=()=>{}){
  let revision=p.updatedAt,writing=false,error='',busy=false,disposed=false;
  const queue=[];
  const snapshot=items=>new Map(items.map(a=>[a.id,{...a}]));
  let confirmed=snapshot(p.annotations);
  const isNewer=next=>next?.id===p.id&&Number.isFinite(next.updatedAt)&&
    (!Number.isFinite(revision)||next.updatedAt>revision);
  function state(){
    const total=p.annotations.length,done=p.annotations.filter(reviewed).length;
    const waiting=p.status==='waiting_for_check',finalized=p.status==='finalized';
    const ready=!disposed&&!busy&&!writing&&!error;
    const complete=ready&&total===done&&confirmed.size===total&&p.annotations.every(matchesSaved);
    const kept=p.annotations.filter(approved).length;
    return {busy,writing,error,done,total,kept,pending:total-done,
      canExport:complete&&(waiting||finalized)&&kept>0,
      canFinish:complete&&waiting,
      canReview:ready&&(waiting||p.status==='todo')};
  }
  function matchesSaved(a){
    const saved=confirmed.get(a.id);
    return !!saved&&saved.source===a.source&&saved.status===a.status&&saved.text===a.text&&
      saved.page===a.page&&saved.x===a.x&&saved.y===a.y&&saved.excerpt===a.excerpt&&saved.writingRuleId===a.writingRuleId;
  }
  const visible=a=>approved(a)&&matchesSaved(a);
  const changed=()=>{if(!disposed)onChange();};
  async function save(){
    if(disposed||busy||p.status!=='waiting_for_check')return;
    // Coalesce keystrokes only. A pending edit must reach the server before
    // a later approval, even when another save is still in flight.
    const tail=queue.at(-1);
    if(tail?.length===p.annotations.length&&tail.every((a,i)=>
      a.id===p.annotations[i].id&&a.status===p.annotations[i].status))queue.pop();
    queue.push(structuredClone(p.annotations));
    if(writing)return;
    writing=true;
    error='';
    changed();
    try{
      while(queue.length){
        const annotations=queue.shift();
        const next=await api('paper/annotations',{id:p.id,baseUpdatedAt:revision,annotations});
        if(!isNewer(next)||!Array.isArray(next.annotations))
          throw Error('Invalid save response. Reload the paper.');
        revision=p.updatedAt=next.updatedAt;
        confirmed=snapshot(next.annotations);
        if(!queue.length&&(confirmed.size!==p.annotations.length||!p.annotations.every(matchesSaved)))
          throw Error('The saved review differs from your edits. Reload the paper.');
      }
    }catch(e){
      queue.length=0;
      error=e?.message||'Reload the paper and retry.';
    }finally{writing=false;changed();}
  }
  async function run(action,force=false){
    const {canExport,canReview,canFinish}=state();
    if(!(action==='export'&&canExport||action==='auto-review'&&canReview||action==='finalize'&&canFinish))return;
    busy=true;
    changed();
    try{
      const next=await api('paper/'+action,{id:p.id,baseUpdatedAt:revision,...(action==='auto-review'?{force}:{})});
      if(disposed)return;
      if(action==='auto-review'){
        if(!isNewer(next)||!Array.isArray(next.annotations))
          throw Error('Invalid review response. Reload the paper.');
        p=next;
        revision=p.updatedAt;
        confirmed=snapshot(p.annotations);
      }
      if(action==='finalize'){
        if(!isNewer(next)||next.status!=='finalized')throw Error('Finalization could not be verified. Reload the paper.');
        p.status=next.status;
        p.updatedAt=revision=next.updatedAt;
      }
      return next;
    }finally{busy=false;changed();}
  }
  return {state,visible,matchesSaved,save,run,dispose(){disposed=true;}};
}

export function workspace(p,api){
  review.innerHTML='<div class="reviewhead"><a href="#">← Overview</a><div><h2></h2><small></small></div><output></output><button id="rerun" hidden>Re-run Auto Review</button><button id="exportPdf" hidden>Export Reviewed PDF</button><button class="dark" id="finish">Finalize &amp; Propose Memory</button></div><div id="textWarn" class="warnbar" hidden></div><div id="saveError" role="alert" class="warnbar" hidden></div><div id="exportBar" class="exportbar" hidden></div><div class="panes"><div class="left"><div class="tools"><button>−</button><output></output><button>+</button><button>Fit Width</button><button>Drag Pan</button></div><div class="sheets"></div></div><div class="notes"></div><svg class="leader"><path fill="none" stroke-width="2"/></svg></div>';
  const $=s=>review.querySelector(s), sheets=$('.sheets'),notes=$('.notes'),panes=$('.panes'),line=$('.leader path'),finish=$('#finish'),rerun=$('#rerun'),exportBtn=$('#exportPdf'),exportBar=$('#exportBar'),textWarn=$('#textWarn');
  function renderCoverage(){
    const details=[p.textWarning];
    if(p.reviewCoverage){
      const {textPages,totalPages,unreadPages=[]}=p.reviewCoverage;
      if(totalPages)details.push('Manuscript text reviewed: '+textPages+'/'+totalPages+' pages.');
      if(p.reviewCoverage.scienceWarning)details.push(p.reviewCoverage.scienceWarning);
      details.push(visualReviewSummary(p.reviewCoverage));
      const {chapters,inquiry,figureReview}=p.reviewCoverage;
      if(chapters?.length)details.push(chapters.length+' chapters reviewed separately.');
      if(p.reviewCoverage.disputes?.length)details.push('Disputed or unverified suggestions for the advisor: '+p.reviewCoverage.disputes.length+'.');
      if(p.reviewCoverage.secondReview?.figures?.status==='partial')details.push('Some independent figure checks were incomplete.');
      if(inquiry?.status==='partial')details.push('Some design or structural checks were incomplete.');
      if(figureReview)details.push('Figure organization: '+figureReview.status+' · '+(figureReview.pairs?.length||0)+' image pairs checked.');
      const pending=unverifiedDecisions(p.reviewCoverage);
      if(pending.length) details.push('Findings awaiting verification: '+pending.length+'.');
      if(p.reviewCoverage.incompleteRequests) details.push('Review incomplete. Check the unanswered requests under Unverified candidates or re-run Auto Review.');
      if(unreadPages.length) details.push('Pages without extractable text: '+unreadPages.join(', ')+'.');
    }
    textWarn.textContent=details.filter(Boolean).join(' ');
    textWarn.hidden=!textWarn.textContent;
  }
  const inner=el('div','','sheets-inner');sheets.append(inner);
  $('.reviewhead h2').textContent=p.title;$('.reviewhead small').append(edition(p),' · '+p.firstAuthor);
  const pages=[],markers=new Map(),cards=new Map(),sourceBlocks=new Map();
  let selected,editing,layoutZoom=1,liveZoom=1,tx=0,ty=0,raf=0,commitTimer=0,gestureBase=1,touchState=null,lastFocal=null,pan=false,space=false,drag,menu;
  let lock=p.status==='finalized';
  const saveError=$('#saveError');
  const session=reviewSession(p,api,()=>{progress();syncMarkers();});
  const next=el('button','Next pending');
  next.onclick=()=>{
    const pos=p.annotations.findIndex(a=>a.id===selected);
    const target=[...p.annotations.slice(pos+1),...p.annotations.slice(0,pos+1)].find(a=>!reviewed(a));
    if(!target)return;
    cards.get(target.id)?.scrollIntoView({block:'center'});
    select(target.id,'card');
  };
  function syncMarkers(){
    const {error}=session.state();
    p.annotations.forEach((a,i)=>{
      const badge=cards.get(a.id)?.querySelector('.decision-state');
      if(badge)badge.textContent=!session.matchesSaved(a)?(error?'Unsaved':'Saving…'):
        a.status==='accepted'?'Approved':a.status==='saved'?'Saved':a.status==='rejected'?'Rejected':'Pending review';
      if(!session.visible(a)){
        markers.get(a.id)?.remove();
        markers.delete(a.id);
        return;
      }
      if(markers.has(a.id))return;
      const marker=el('button',String(i+1),'pin '+a.source);
      marker.style.left=a.x*100+'%';marker.style.top=a.y*100+'%';
      marker.onclick=()=>select(a.id,'marker');
      marker.classList.toggle('selected',selected===a.id);
      markers.set(a.id,marker);
      pages[a.page-1].append(marker);
    });
    connect();
  }
  function progress(){
    const {done,total,pending,writing,busy,error,canExport,canReview,canFinish,kept}=session.state();
    $('.reviewhead output').textContent=error?'Save failed':writing?'Saving…':lock?'Finalized':done+' / '+total+' reviewed';
    saveError.hidden=!error;
    if(error){
      const retry=el('button','Retry save');
      retry.onclick=session.save;
      saveError.replaceChildren(el('span','Unsaved changes. '+error+' '),retry);
    }
    if(busy||writing||error)exportBar.hidden=true;
    notes.inert=busy||!lock&&p.status==='finalized';
    next.textContent='Next pending ('+pending+')';
    next.hidden=!pending;
    rerun.hidden=p.status!=='waiting_for_check';
    rerun.disabled=!canReview;
    exportBtn.hidden=p.status==='todo';
    exportBtn.disabled=!canExport;
    exportBtn.title=canExport?'Export approved comments only':pending?'Review every suggestion before exporting':
      !kept?'Approve a suggestion or save an advisor note before exporting':'Wait for all changes to be saved';
    exportBtn.classList.toggle('dark',canExport);
    finish.hidden=p.status!=='waiting_for_check'||!!pending;
    finish.disabled=!canFinish;
  }
  exportBtn.onclick=async()=>{
    close();
    const out=await session.run('export');
    if(!out)return;
    const openBtn=el('button','Open PDF','dark');
    const finderBtn=el('button','Reveal in Finder');
    const dlLink=el('a','Download Copy');
    dlLink.href='/advisor-memory/paper/export?id='+encodeURIComponent(p.id)+'&baseUpdatedAt='+encodeURIComponent(p.updatedAt);
    dlLink.download=out.filename||'Reviewed.pdf';
    const closeBar=el('button','×');
    openBtn.onclick=()=>api('paper/reveal',{savedPath:out.savedPath,action:'open'});
    finderBtn.onclick=()=>api('paper/reveal',{savedPath:out.savedPath,action:'reveal'});
    closeBar.onclick=()=>{exportBar.hidden=true;};
    exportBar.replaceChildren(el('span',`Exported ${out.annotationCount} advisor comment(s) → ${out.savedPath}`),openBtn,finderBtn,dlLink,closeBar);
    exportBar.hidden=false;
  };
  async function runReview(button,force){
    if(!session.state().canReview)return;
    if(force&&p.annotations.some(a=>a.source==='ai')&&
      !window.confirm('Re-running keeps approved comments and manual notes. It replaces pending and rejected suggestions, including unsaved edits. Review new suggestions individually. Continue?'))return;
    close();
    button.disabled=true;
    textWarn.textContent='Reviewing the manuscript…';
    textWarn.hidden=false;
    try{
      const reviewedPaper=await session.run('auto-review',force);
      if(!reviewedPaper)return;
      p=reviewedPaper;
      selected=editing=null;
      renderNotes();
    }catch(error){
      textWarn.textContent='Auto review failed. '+error.message;
      textWarn.hidden=false;
    }finally{button.disabled=!session.state().canReview;}
  }
  rerun.onclick=()=>runReview(rerun,true);
  finish.onclick=async()=>{
    close();
    if(await session.run('finalize')){
      lock=true;
      renderNotes();
      await window.boot();
    }
  };
  function connect(){
    const m=markers.get(selected),c=cards.get(selected);line.setAttribute('d','');if(!m||!c)return;
    const a=m.getBoundingClientRect(),b=c.getBoundingClientRect(),r=panes.getBoundingClientRect();
    const x=a.left+a.width/2-r.left,y=a.top+a.height/2-r.top,xx=b.left-r.left,yy=b.top+b.height/2-r.top;
    if(y<40||y>r.height||yy<0||yy>r.height)return;
    line.setAttribute('d','M'+x+' '+y+' C'+(x+90)+' '+y+' '+(xx-90)+' '+yy+' '+xx+' '+yy);
    line.setAttribute('stroke',m.classList.contains('manual')?'#ca8a04':'#2563eb');
  }
  function select(id,from){selected=id;
    for(const map of [markers,cards])for(const [k,n] of map)n.classList.toggle('selected',k===id);
    const item=p.annotations.find(a=>a.id===id);
    const anchor=item?.evidenceRefs?.map(ref=>sourceBlocks.get(ref)).find(block=>block&&pages[item.page-1]?.contains(block));
    const target=from==='marker'?cards.get(id):markers.get(id)||anchor||pages[item?.page-1];
    target?.scrollIntoView({block:'center',behavior:'smooth'});connect();}
  function openPage(page,clip){
    const sheet=pages[page-1],box=plotBox(clip,p.pages[page-1]);
    if(!sheet||!box)return sheet?.scrollIntoView({block:'start',inline:'nearest'});
    const rect=sheet.getBoundingClientRect();
    const fit=liveZoom*Math.min((sheets.clientWidth-48)/(box.w*rect.width),(sheets.clientHeight-48)/(box.h*rect.height));
    zoomAt(fit,undefined,undefined,true);
    // A temporary, invisible scroll target, never a mark on the page.
    const focus=el('span');
    focus.setAttribute('aria-hidden','true');
    Object.assign(focus.style,{position:'absolute',visibility:'hidden',left:box.x*100+'%',top:box.y*100+'%',width:box.w*100+'%',height:box.h*100+'%'});
    sheet.append(focus);
    focus.scrollIntoView({block:'center',inline:'center'});
    focus.remove();
    connect();
  }
  function showSources(container,refs,label){
    if(!refs?.length)return;
    const links=el('div','','source-links');
    links.append(el('small',label));
    for(const ref of refs){
      const block=sourceBlocks.get(ref);
      if(!block){links.append(el('small',ref));continue;}
      const button=el('button',ref);
      button.title='Locate manuscript block '+ref;
      button.onclick=e=>{
        e.stopPropagation();
        block.scrollIntoView({block:'center',inline:'nearest'});
      };
      links.append(button);
    }
    container.append(links);
  }
  function showUnverified(){
    const rows=unverifiedDecisions(p.reviewCoverage);
    if(!rows.length)return;
    const panel=el('details','','unverified');
    panel.open=!!p.reviewCoverage?.incompleteRequests && !p.annotations.length;
    panel.append(el('summary','Unverified candidates ('+rows.length+')'),
      el('p','These leads from the latest review failed verification. Check the manuscript before adding a manual note. They are excluded from the PDF and memory.'));
    const list=el('ol');
    for(const row of rows){
      const item=el('li',row.issue||'Candidate '+row.id);
      if(row.auditError)item.append(el('p','Model reply still incomplete after retry. '+row.auditError));
      const refs=[...new Set([row.anchor,...(row.refs||[])])].filter(ref=>sourceBlocks.has(ref));
      showSources(item,refs,'Blocks to check');
      list.append(item);
    }
    panel.append(list);
    panel.ontoggle=connect;
    notes.append(panel);
  }
  function renderNotes(focus){
    renderCoverage();
    notes.replaceChildren();cards.clear();for(const m of markers.values())m.remove();markers.clear();
    if(p.status==='todo'){const start=el('button','Start Auto Review','dark');notes.append(start);start.onclick=()=>runReview(start,false);progress();return;}
    if(!lock){
      const queue=el('section','','mentor-queue');
      queue.append(el('strong','Advisor review'),next,
        el('p','Review every suggestion. Only approved comments and saved notes appear on the page. Editing reopens a decision.'));
      notes.append(queue);
    }
    const writing=writingPanel(p.reviewCoverage,showSources,connect);
    if(writing)notes.append(writing);
    const overview=visualPanel(p,openPage,connect);
    if(overview)notes.append(overview);
    const peer=peerPanel(p.reviewCoverage,showSources,connect);
    if(peer)notes.append(peer);
    const protocol=protocolPanel(p.reviewCoverage,showSources,connect);
    if(protocol)notes.append(protocol);
    showUnverified();
    p.annotations.sort((a,b)=>a.page-b.page||a.y-b.y);
    if(!p.annotations.length)notes.append(el('p',p.reviewCoverage?.incompleteRequests
      ?'No comments were verified. Review the pending requests above or re-run Auto Review.'
      :'No annotations. Right-click a page to add a note.'));
    const overlaps=sharedExcerpts(p.annotations);
    p.annotations.forEach((a,i)=>{
      const manual=a.source==='manual',card=el('article','','note '+a.source+' '+a.status);
      cards.set(a.id,card);notes.append(card);
      card.onclick=()=>{select(a.id,'card');if(manual&&!lock){
        for(const [id,n] of cards){if(n.classList.contains('manual')){n.querySelector('textarea').readOnly=id!==a.id;n.querySelector('.decisions').hidden=id!==a.id;}}
        editing=a.id;input.focus({preventScroll:true});
      }};
      const head=el('div','','notehead');head.innerHTML=manual?face:robot;head.append(el('strong',manual?'Advisor note':'AI suggestion'),el('small','P.'+a.page+' · '+(i+1)));
      card.append(head);
      if(a.reviewTrack==='unverified')card.append(el('strong','Incomplete evidence · Advisor verification needed','vision-warning'));
      if(a.reviewTrack==='disputed')card.append(el('strong','Reviewers disagree · Advisor decision needed','vision-warning'));
      if(!manual)addClassification(card,a);
      if(a.excerpt)card.append(el('blockquote',a.excerpt,'note-source'));
      if(a.peerWarning)card.append(el('p',a.peerWarning,'vision-warning'));
      if(overlaps.has(a.id))card.append(el('small','Another note cites this passage. Check for overlapping requests.','vision-warning'));
      const input=el('textarea');input.value=a.text;input.placeholder='Write your annotation…';input.readOnly=lock||(manual&&editing!==a.id);input.setAttribute('aria-label','Annotation text');
      card.append(input);const size=()=>{input.style.height='auto';input.style.height=input.scrollHeight+3+'px';};size();
      if(a.rationale){
        const why=el('details','','rationale');
        why.append(el('summary','Why this was flagged'),el('p',a.rationale));
        why.onclick=e=>e.stopPropagation();
        why.ontoggle=connect;
        card.append(why);
      }
      const linked=visualPanel(a,openPage,connect);
      if(linked)card.append(linked);
      showSources(card,a.evidenceRefs,linked?'Text sources':'Evidence');
      input.oninput=()=>{
        if(lock||session.state().busy)return;
        card.lastElementChild.textContent='Pending review';
        a.text=input.value;size();a.status='pending';
        card.className='note '+a.source+' pending selected';
        for(const button of actions.children)button.disabled=false;
        markers.get(a.id)?.remove();markers.delete(a.id);connect();
        session.save();
        progress();
      };
      const choice=writingChoice(a,lock,()=>{card.click();input.oninput();});
      if(choice)card.append(choice);
      const actions=el('div','','decisions');actions.hidden=lock||manual&&editing!==a.id;
      card.append(actions,el('small','','decision-state'));
      if(!lock)for(const [label,status] of manual?[['Save','saved'],['Remove','remove']]:[['Approve','accepted'],['Reject','rejected'],['Reset','pending']]){
        const b=el('button',label);
        b.setAttribute('aria-label',label+' '+(manual?'note ':'suggestion ')+(i+1));
        b.title=status==='pending'?'Restore the original wording and return to pending review':label;
        b.disabled=status!=='pending'&&status===a.status;
        actions.append(b);
        b.onclick=e=>{e.stopPropagation();if(session.state().busy)return;if(!a.text.trim()&&['saved','accepted'].includes(status)){input.focus();return;}
          if(status==='remove')p.annotations=p.annotations.filter(v=>v!==a);else {a.status=status;if(status==='pending')a.text=a.originalAiText;}
          editing=null;session.save();renderNotes();};
      }
    });
    progress();syncMarkers();for(const m of [markers,cards])m.get(selected)?.classList.add('selected');connect();
    if(focus){select(focus,'marker');cards.get(focus).querySelector('textarea').focus({preventScroll:true});}
  }
  function close(){menu?.remove();menu=null;}
  for(const page of p.pages){
    const sheet=el('section','','sheet');pages.push(sheet);inner.append(sheet);sheet.style.aspectRatio=page.width+'/'+page.height;
    if(p.pdfPath){const src='/advisor-memory/paper/page?id='+encodeURIComponent(p.id)+'&page='+page.pageNumber;
      const img=el('img');img.loading='lazy';img.alt='Page '+page.pageNumber;img.src=src;sheet.append(img);
      img.onerror=async()=>{img.remove();sheet.classList.add('fallback');if(!page.textBlocks.length){
        let detail=p.parseError||'';
        if(!detail){try{const r=await fetch(src);if(!r.ok){const d=await r.json();detail=d.error||'';}}catch{}}
        const retry=el('button','Retry Render');retry.onclick=()=>window.boot();
        const link=el('a','Open original PDF');link.href='/advisor-memory/paper/pdf?id='+encodeURIComponent(p.id);link.target='_blank';link.rel='noopener';
        sheet.append(el('p','Page preview unavailable'),detail?el('pre',detail):el('small','请在 DSH 对话中让 Agent 执行 advisor_install_pack({ setupPython: true })，或终端运行 npm run setup:advisor -- --setup-python'),retry,link);
      }};
      for(const [i,b] of page.textBlocks.entries()){
        const t=el('span',b.text,'block');
        Object.assign(t.style,{left:b.x*100+'%',top:b.y*100+'%',width:b.w*100+'%',height:b.h*100+'%'});
        sourceBlocks.set('p'+page.pageNumber+'#'+i,t);
        sheet.append(t);
      }
    }else{
      sheet.classList.add('demo');sheet.append(el('small','ROBOTICS RESEARCH  /  MANUSCRIPT'),el('h2',page.pageNumber===1?p.title:page.title),el('i',p.firstAuthor));
      page.sections.forEach((s,i)=>{
        const block=page.textBlocks[i],section=el('div','','manuscript-section');
        sourceBlocks.set('p'+page.pageNumber+'#'+i,section);
        section.style.top=block.y*100+'%';section.style.left=block.x*100+'%';
        section.style.width=block.w*100+'%';section.append(el('h3',s.heading),el('p',s.text));sheet.append(section);
      });
      const fig=el('figure');fig.innerHTML='<svg viewBox="0 0 320 64"><g fill="#dbe5e3" stroke="#547066"><rect x="8" y="15" width="78" height="32" rx="5"/><rect x="119" y="15" width="80" height="32" rx="5"/><rect x="234" y="15" width="78" height="32" rx="5"/><path d="M86 31h33m80 0h35"/></g><g text-anchor="middle" font-size="12"><text x="47" y="35">Sensor</text><text x="159" y="35">Encoder</text><text x="273" y="35">Policy</text></g></svg>';fig.append(el('figcaption','Figure '+page.pageNumber+'. Contact feedback pathway.'));sheet.append(fig);
    }
    sheet.oncontextmenu=e=>{if(p.status!=='waiting_for_check'||session.state().busy)return;e.preventDefault();close();const r=sheet.getBoundingClientRect(),excerpt=getSelection().toString(),x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;
      menu=el('div','','menu');const add=el('button','+ Add Annotation'),copy=el('button','Copy Excerpt');menu.append(add,copy);document.body.append(menu);
      menu.style.left=Math.min(innerWidth-menu.offsetWidth,e.clientX)+'px';menu.style.top=Math.min(innerHeight-menu.offsetHeight,e.clientY)+'px';
      add.onclick=()=>{if(session.state().busy)return;exportBar.hidden=true;const id=crypto.randomUUID();editing=id;p.annotations.push({id,source:'manual',page:page.pageNumber,x,y,excerpt,text:'',status:'pending'});session.save();renderNotes(id);close();};
      copy.onclick=()=>{navigator.clipboard.writeText(excerpt);close();};};
  }
  const tools=$('.tools').querySelectorAll('button'), zoomOut=$('.tools output');
  const clampZoom=n=>Math.max(.5,Math.min(3.5,n));
  function centerFocal(){const r=sheets.getBoundingClientRect();return {clientX:r.left+r.width/2,clientY:r.top+r.height/2};}
  function syncBaseWidth(){sheets.style.setProperty('--base-w',Math.max(240,sheets.clientWidth-32)+'px');connect();}
  function findAnchorSheet(fx,fy){
    const hit=document.elementFromPoint(fx,fy)?.closest?.('.sheet');
    if(hit && inner.contains(hit)) return hit;
    let best=pages[0],bestDist=Infinity;
    for(const pg of pages){const r=pg.getBoundingClientRect();const cy=r.top+r.height/2;const d=Math.abs(cy-fy);if(d<bestDist){bestDist=d;best=pg;}}
    return best;
  }
  function flushTransform(){
    raf=0;
    const s=liveZoom/layoutZoom;
    inner.style.transform=Math.abs(s-1)<1e-4 && Math.abs(tx)<.25 && Math.abs(ty)<.25?'':`translate3d(${tx}px,${ty}px,0) scale(${s})`;
    zoomOut.textContent=Math.round(liveZoom*100)+'%';
    connect();
  }
  function commitZoom(){
    clearTimeout(commitTimer);commitTimer=0;
    if(raf){cancelAnimationFrame(raf);raf=0;}
    const focal=lastFocal||centerFocal(),rView=sheets.getBoundingClientRect();
    const fx=Math.max(rView.left,Math.min(rView.right,focal.clientX));
    const fy=Math.max(rView.top,Math.min(rView.bottom,focal.clientY));
    const anchor=findAnchorSheet(fx,fy),rBefore=anchor?.getBoundingClientRect();
    const u=rBefore&&rBefore.width?(fx-rBefore.left)/rBefore.width:.5;
    const v=rBefore&&rBefore.height?(fy-rBefore.top)/rBefore.height:.5;
    layoutZoom=liveZoom;tx=0;ty=0;
    sheets.style.setProperty('--pdf-zoom',String(layoutZoom));
    inner.style.transform='';
    if(anchor){
      const rAfter=anchor.getBoundingClientRect();
      sheets.scrollLeft+=(rAfter.left+u*rAfter.width)-fx;
      sheets.scrollTop+=(rAfter.top+v*rAfter.height)-fy;
    }
    zoomOut.textContent=Math.round(layoutZoom*100)+'%';
    connect();
  }
  function zoomAt(target,clientX,clientY,immediate=false){
    const r=sheets.getBoundingClientRect(),fx=clientX??r.left+r.width/2,fy=clientY??r.top+r.height/2;
    lastFocal={clientX:fx,clientY:fy};
    const mx=fx-r.left,my=fy-r.top,sCur=liveZoom/layoutZoom;
    const ox=(sheets.scrollLeft+mx-tx)/sCur,oy=(sheets.scrollTop+my-ty)/sCur;
    liveZoom=clampZoom(target);
    const sNext=liveZoom/layoutZoom;
    tx=sheets.scrollLeft+mx-ox*sNext;ty=sheets.scrollTop+my-oy*sNext;
    if(immediate){commitZoom();return;}
    if(!raf)raf=requestAnimationFrame(flushTransform);
    clearTimeout(commitTimer);commitTimer=setTimeout(commitZoom,120);
  }
  tools[0].onclick=()=>{const c=centerFocal();zoomAt(liveZoom-.15,c.clientX,c.clientY,true);};
  tools[1].onclick=()=>{const c=centerFocal();zoomAt(liveZoom+.15,c.clientX,c.clientY,true);};
  tools[2].onclick=()=>{const c=centerFocal();zoomAt(1,c.clientX,c.clientY,true);};
  tools[3].onclick=()=>{pan=!pan;tools[3].classList.toggle('active',pan);};
  function onWheel(e){
    if(!e.ctrlKey && !e.metaKey)return;
    e.preventDefault();
    const scaleStep=e.deltaMode===1?.08:.006;
    const factor=Math.max(.75,Math.min(1.35,Math.exp(-e.deltaY*scaleStep)));
    zoomAt(liveZoom*factor,e.clientX,e.clientY);
  }
  function onGestureStart(e){e.preventDefault();gestureBase=liveZoom;lastFocal={clientX:e.clientX,clientY:e.clientY};}
  function onGestureChange(e){e.preventDefault();zoomAt(gestureBase*e.scale,e.clientX,e.clientY);}
  function onGestureEnd(e){e.preventDefault();commitZoom();}
  function touchPair(t){const dx=t[0].clientX-t[1].clientX,dy=t[0].clientY-t[1].clientY;return{dist:Math.hypot(dx,dy),x:(t[0].clientX+t[1].clientX)/2,y:(t[0].clientY+t[1].clientY)/2};}
  function onTouchStart(e){if(e.touches.length===2){e.preventDefault();const p=touchPair(e.touches);touchState={dist:p.dist,base:liveZoom};}}
  function onTouchMove(e){if(e.touches.length===2&&touchState){e.preventDefault();const p=touchPair(e.touches);zoomAt(touchState.base*(p.dist/Math.max(1,touchState.dist)),p.x,p.y);}}
  function onTouchEnd(e){if(touchState&&e.touches.length<2){touchState=null;commitZoom();}}
  function key(e){
    if(['TEXTAREA','INPUT','BUTTON','SUMMARY'].includes(e.target.tagName))return;
    if(e.code==='Space'){space=e.type==='keydown';e.preventDefault();return;}
    if(e.type==='keydown'&&(e.metaKey||e.ctrlKey)){
      const c=centerFocal();
      if(e.key==='='||e.key==='+'){e.preventDefault();zoomAt(liveZoom+.15,c.clientX,c.clientY,true);}
      else if(e.key==='-'||e.key==='_'){e.preventDefault();zoomAt(liveZoom-.15,c.clientX,c.clientY,true);}
      else if(e.key==='0'){e.preventDefault();zoomAt(1,c.clientX,c.clientY,true);}
    }
  }
  sheets.addEventListener('wheel',onWheel,{passive:false});
  sheets.addEventListener('gesturestart',onGestureStart,{passive:false});
  sheets.addEventListener('gesturechange',onGestureChange,{passive:false});
  sheets.addEventListener('gestureend',onGestureEnd,{passive:false});
  sheets.addEventListener('touchstart',onTouchStart,{passive:false});
  sheets.addEventListener('touchmove',onTouchMove,{passive:false});
  sheets.addEventListener('touchend',onTouchEnd,{passive:false});
  sheets.onpointerdown=e=>{if((pan||space)&&e.button===0){drag=[e.clientX,e.clientY,sheets.scrollLeft,sheets.scrollTop];sheets.setPointerCapture(e.pointerId);e.preventDefault();}};
  sheets.onpointermove=e=>{if(drag){sheets.scrollLeft=drag[2]+drag[0]-e.clientX;sheets.scrollTop=drag[3]+drag[1]-e.clientY;}};
  sheets.onpointerup=()=>drag=null;const outside=e=>{if(!menu?.contains(e.target))close();};
  document.addEventListener('pointerdown',outside);onkeydown=onkeyup=key;notes.onscroll=sheets.onscroll=connect;
  const observer=new ResizeObserver(syncBaseWidth);observer.observe(sheets);observer.observe(panes);
  sheets.style.setProperty('--pdf-zoom','1');syncBaseWidth();zoomOut.textContent='100%';renderNotes();
  return ()=>{session.dispose();clearTimeout(commitTimer);if(raf)cancelAnimationFrame(raf);observer.disconnect();sheets.removeEventListener('wheel',onWheel);sheets.removeEventListener('gesturestart',onGestureStart);sheets.removeEventListener('gesturechange',onGestureChange);sheets.removeEventListener('gestureend',onGestureEnd);sheets.removeEventListener('touchstart',onTouchStart);sheets.removeEventListener('touchmove',onTouchMove);sheets.removeEventListener('touchend',onTouchEnd);document.removeEventListener('pointerdown',outside);onkeyup=onkeydown=null;close();};
}
