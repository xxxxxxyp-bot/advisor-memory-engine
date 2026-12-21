import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {readFileSync,existsSync,createWriteStream,unlinkSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {reviewJobs} from './review-jobs.mjs';
import workspace from '../engine/src/review_workspace.js';
const execFileAsync=promisify(execFile);
const files=['styles.css','app.js','graph3d.js','ferris.js','pdf-review.js'];
export function viewerRoutes(store,engine,invalidate=()=>{},{callLlm,ws=workspace.ReviewWorkspace.open(store.dir)}={}) {
  const jobs=reviewJobs(ws,{store,engine,callLlm});
  const endpoints=['viewer','graph','state','proposals','papers','paper/pdf','paper/page','paper/export','paper/reveal','paper/annotations','paper/auto-review','paper/review-start','paper/review-status','paper/review-cancel','paper/finalize',...files,...files.map(f=>'assets/'+f)];
  if(ws.memory)endpoints.push('paper/recheck','paper/review-plan');
  const routes=endpoints.map(endpoint=>({kind:'exact',path:'/advisor-memory/'+endpoint,async handler(req,res){
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    try {
      const site=req.headers['sec-fetch-site'], origin=req.headers.origin;
      if(site && site!=='same-origin' && !(site==='none' && ['viewer','paper/export'].includes(endpoint) && req.method==='GET') || origin && origin!==(req.socket?.encrypted?'https://':'http://')+req.headers.host) {
        res.statusCode=403; return res.end(JSON.stringify({error:'Forbidden cross-origin request'}));
      }
      const q=new URL(req.url||'/', 'http://localhost').searchParams;
      let value;
      if(req.method==='GET') {
        const file=endpoint.replace(/^assets\//,'');
        if(files.includes(file)||endpoint==='viewer') {
          res.setHeader('Content-Type',(endpoint==='viewer'?'text/html':file.endsWith('.css')?'text/css':'text/javascript')+'; charset=utf-8');
          return res.end(readFileSync(new URL('../viewer/'+(endpoint==='viewer'?'index.html':file),import.meta.url)));
        }
        if(endpoint==='paper/pdf'){
          const paper=ws.get(q.get('id'));
          if(!paper.pdfPath) throw Error('No uploaded PDF');
          res.setHeader('Content-Type','application/pdf');
          res.setHeader('Content-Disposition','inline; filename="manuscript.pdf"');
          res.setHeader('Content-Security-Policy',"sandbox");
          return res.end(readFileSync(path.join(ws.dir,paper.pdfPath)));
        }
        if(endpoint==='paper/page') {
          const result=await ws.renderPdfPage(q.get('id'),Number(q.get('page')));
          res.setHeader('Content-Type',result.contentType); return res.end(result.buffer);
        }
        if(endpoint==='paper/export') {
          const result=await ws.exportAnnotatedPdf(q.get('id'),{baseUpdatedAt:q.has('baseUpdatedAt')?Number(q.get('baseUpdatedAt')):undefined});
          const ascii=result.filename.replace(/[^\x20-\x7E]+/g,'_').replace(/"/g,'');
          res.setHeader('Content-Type',result.contentType);
          res.setHeader('Content-Disposition',`attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(result.filename)}`);
          return res.end(result.buffer);
        }
        if(endpoint==='papers'){
          const id=q.get('id');
          const attach=p=>({...p,reviewJob:jobs.latest(p.id)});
          value=id?attach(await ws.ensureParsed(id)):ws.listSummaries().filter(p=>!p.archivedAt).map(attach);
        }
        else if(endpoint==='paper/review-status')value=jobs.status(q.get('id'),q.get('jobId'));
        else if(endpoint==='paper/review-plan') value=ws.reviewPlan(q.get('id'));
        else if(endpoint==='graph') value={nodes:store.allNodes(),edges:store.allEdges(),proposals:engine.listProposals()};
        else if(endpoint==='state') value=store.countByType();
        else if(endpoint==='proposals') value=engine.listProposals();
      } else if(req.method==='POST') {
        const ctype=String(req.headers['content-type']||'');
        const isBinaryPdf=endpoint==='papers' && /^application\/(pdf|octet-stream)\b/i.test(ctype);
        const isJson=/^application\/json\b/i.test(ctype);
        if(!isBinaryPdf && !isJson){res.statusCode=403;return res.end(JSON.stringify({error:'Unsupported Content-Type'}));}
        if(isBinaryPdf) {
          let filename=q.get('filename')||'Manuscript.pdf';
          const hdrName=req.headers['x-filename'];
          if(!q.get('filename') && typeof hdrName==='string' && hdrName) {
            try { filename=decodeURIComponent(hdrName); } catch { filename=hdrName; }
          }
          const tmpUpload=path.join(os.tmpdir(),`advisor-upload-${randomUUID()}.pdf`);
          try {
            await new Promise((resolve,reject)=>{
              const out=createWriteStream(tmpUpload,{mode:0o600});
              req.on('error',reject); out.on('error',reject); out.on('finish',resolve);
              req.pipe(out);
            });
            value=await ws.importPdf({filename,sourceFile:tmpUpload,
              previousPaperId:q.get('previousPaperId')??undefined,stage:q.get('stage')??undefined});
          } finally {
            if(existsSync(tmpUpload)) try { unlinkSync(tmpUpload); } catch {}
          }
        } else {
          const chunks=[];
          for await(const c of req) chunks.push(Buffer.isBuffer(c)?c:Buffer.from(c));
          const a=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if(endpoint==='papers') {
            const {filename,base64,title,firstAuthor,previousPaperId,stage}=a;
            value=await ws.importPdf({filename,base64,title,firstAuthor,previousPaperId,stage});
          }
          if(endpoint==='paper/auto-review')value=await jobs.start(a).done;
          if(endpoint==='paper/review-start'){
            const paper=ws.get(a.id);
            if(paper.archivedAt||paper.status==='finalized'||a.baseUpdatedAt!==paper.updatedAt)
              throw Error('Paper changed. Reload and retry.');
            value=jobs.start(a).job.snapshot();
          }
          if(endpoint==='paper/review-cancel')value=jobs.cancel(a.id,a.jobId);
          if(endpoint==='paper/recheck') value=await ws.recheckReview(a.id,{callLlm,baseUpdatedAt:a.baseUpdatedAt});
          if(endpoint==='paper/annotations') value=ws.saveAnnotations(a.id,a.annotations,{baseUpdatedAt:a.baseUpdatedAt});
          if(endpoint==='paper/finalize') value=ws.finalizeReview(a.id,{engine,baseUpdatedAt:a.baseUpdatedAt});
          if(endpoint==='paper/export') value=await ws.exportAnnotatedPdf(a.id,{saveToDisk:true,outputPath:a.outputPath,baseUpdatedAt:a.baseUpdatedAt});
          if(endpoint==='paper/reveal') {
            const target=path.resolve(String(a.savedPath||''));
            const roots=[path.resolve(os.homedir(),'Downloads'),path.resolve(ws.dir,'exports')];
            const rootOk=roots.some(r=>{
              const prefix=r+path.sep;
              return process.platform==='win32'?target.toLowerCase().startsWith(prefix.toLowerCase()):target.startsWith(prefix);
            });
            if(!target.toLowerCase().endsWith('.pdf')||!existsSync(target)||!rootOk) {
              throw Error('Reveal path must be an exported PDF inside Downloads or workspace exports');
            }
            if(process.platform==='darwin') await execFileAsync('open',[a.action==='open'?target:'-R',...(a.action==='open'?[]:[target])]);
            else if(process.platform==='win32') await execFileAsync(a.action==='open'?'cmd.exe':'explorer.exe',a.action==='open'?['/c','start','',target]:[`/select,${target}`],{windowsHide:true});
            value={ok:true,savedPath:target,action:a.action==='open'?'open':'reveal'};
          }
          if(endpoint==='proposals'){
            if(a.id && typeof a.approve!=='boolean') throw Error('approve must be boolean');
            if(!a.id && a.targetCriterionId && String(a.action).trim().toLowerCase()==='adopt')
              throw Error('Choose append for an example or revise for a replacement');
            value=a.id?(a.approve?engine.approveProposal(a.id):engine.rejectProposal(a.id)):engine.proposeEvolution(a); invalidate();
          }
        }
      }
      if(value===undefined){res.statusCode=405;return res.end(JSON.stringify({error:'Method Not Allowed'}));}
      res.end(JSON.stringify(value));
    } catch(e){res.statusCode=400;res.end(JSON.stringify({error:e.message}));}
  }}));
  Object.defineProperty(routes,'dispose',{value:jobs.close});
  return routes;
}
