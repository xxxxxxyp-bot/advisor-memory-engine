import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {parseArgs} from 'node:util';
import core from '../engine/src/engine.js';
import {viewerRoutes} from '../dsh/viewer-routes.mjs';
const {values}=parseArgs({options:{port:{type:'string',default:'4173'},dir:{type:'string',default:path.join(os.homedir(),'.dsh','advisor-memory')}}});
const engine=await core.MemoryEngine.open({dir:path.resolve(values.dir)});
const routes=new Map(viewerRoutes(engine.store,engine).map(r=>[r.path,r.handler]));
const server=http.createServer((req,res)=>{
  const pathname=req.url.split('?')[0];
  if(pathname==='/'){res.writeHead(302,{Location:'/advisor-memory/viewer'});return res.end();}
  const handle=routes.get(pathname);
  if(handle)return handle(req,res);
  res.writeHead(404);res.end();
});
server.listen(Number(values.port),'127.0.0.1',()=>console.log('Viewer at http://127.0.0.1:'+server.address().port+'/advisor-memory/viewer'));
server.on('error',error=>{
  console.error('Could not start the viewer on 127.0.0.1 ('+error.code+').');
  process.exitCode=1;
});
