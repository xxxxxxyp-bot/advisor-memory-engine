'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {extendedEnv}=require('./python_env');
const {findIngestorPython}=require('./pdf_ingest');
const {lintPaper}=require('./paper_linter');
const {policyFor}=require('./format_policy');
const {replace}=require('./mentor_memory');

async function extract(file,{pythonBin,timeout=600000}={}) {
  const child=spawn(findIngestorPython(pythonBin),[path.join(__dirname,'lint_extract.py'),file],{
    windowsHide:true,timeout,env:{...extendedEnv(),PYTHONDONTWRITEBYTECODE:'1'},
    stdio:['ignore','pipe','ignore']
  });
  const chunks=[];
  child.stdout.on('data',chunk=>chunks.push(chunk));
  await new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',(code,signal)=>code===0?resolve():reject(Error('Local PDF measurements failed: '+(signal||code))));
  });
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function auditPaper(ws,paper,{rust=ws.memory?.rust??true,...options}={}) {
  if(!paper.pdfPath)return {status:'unavailable',reason:'missing-pdf'};
  const file=path.join(ws.dir,paper.pdfPath),inputHash=sha(file);
  const {policy,origin}=policyFor(ws,paper.id);
  const start=performance.now();
  const data=await extract(file,options);
  const measured=performance.now();
  if(!data.pages?.length||data.pages.length!==paper.pageCount)throw Error('Incomplete PDF measurements');
  const result=lintPaper(data.pages,policy,{rust});
  const end=performance.now();
  const report={status:'completed',paperId:paper.id,inputHash,origin,at:Date.now(),
    measurementMs:measured-start,lintMs:end-measured,...result};
  // Never hold the mentor lock during extraction. Discard a report if its
  // input or effective policy changed while the OCR worker was running.
  const save=()=>{
    const current=policyFor(ws,paper.id);
    if(sha(file)!==inputHash||JSON.stringify([current.policy,current.origin])!==JSON.stringify([policy,origin]))
      throw Error('Format policy or PDF changed during lint');
    const dir=path.join(ws.dir,'paper-lint');
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    replace(path.join(dir,paper.id+'.json'),JSON.stringify(report));
    return report;
  };
  return ws.memory?ws.memory.exclusive(save):save();
}
module.exports={extract,auditPaper};
