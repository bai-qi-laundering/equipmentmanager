import http from 'node:http';
import {createHash,timingSafeEqual} from 'node:crypto';

const keys=(process.env.API_ACCESS_KEYS||'').split(',').map(x=>x.trim())
  .filter(x=>/^[a-f0-9]{64}$/i.test(x))
  .map(x=>createHash('sha256').update(x.toLowerCase()).digest());
if(!keys.length)throw Error('API_ACCESS_KEYS is required');
const allowedOrigin='https://bai-qi-laundering.github.io';
const maxBody=2*1024*1024;
// Photo uploads: 25 MiB each, up to 8 per request, plus multipart overhead.
const photoBody=25*1024*1024*8+1024*1024;
const videoBody=50*1024*1024;

http.createServer(async(req,res)=>{
 const origin=req.headers.origin;
 if(origin===allowedOrigin){res.setHeader('Access-Control-Allow-Origin',allowedOrigin);res.setHeader('Vary','Origin');}
 res.setHeader('Access-Control-Allow-Methods','GET,PUT,POST,DELETE,OPTIONS');
 res.setHeader('Access-Control-Allow-Headers','Content-Type,Authorization');
 res.setHeader('X-Content-Type-Options','nosniff');
 if(origin&&origin!==allowedOrigin){res.writeHead(403);return res.end();}
 if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}
 const url=new URL(req.url,'http://gateway');
 const repairDelete=req.method==='DELETE'&&(/^\/api\/repairs\/[^/]+\/[^/]+$/.test(url.pathname)||/^\/api\/editor-repairs\/[^/]+\/[^/]+$/.test(url.pathname));
 const photoUpload=req.method==='POST'&&/^\/api\/(?:editor-)?repairs\/[^/]+\/[^/]+\/photos$/.test(url.pathname);
 const sharedPhoto=req.method==='GET'&&/^\/api\/repair-photos\/[^/]+\/(?:image|thumbnail)$/.test(url.pathname)&&/^[a-f0-9]{64}$/i.test(url.searchParams.get('access')||'');
 const videoUpload=req.method==='POST'&&/^\/api\/(?:editor-)?repairs\/[^/]+\/[^/]+\/videos$/.test(url.pathname);
 const sharedVideo=req.method==='GET'&&/^\/api\/repair-videos\/[^/]+\/(?:video|watch)$/.test(url.pathname)&&/^[a-f0-9]{64}$/i.test(url.searchParams.get('access')||'');
 const bodyLimit=photoUpload?photoBody:videoUpload?videoBody:maxBody;
 if(!url.pathname.startsWith('/api/')||!(['GET','PUT','POST'].includes(req.method)||repairDelete)){
  res.writeHead(404);return res.end();
 }
 const pushPublicRoute=(req.method==='GET'&&url.pathname==='/api/push-config')||
  (req.method==='POST'&&['/api/push-enrollments','/api/push-enrollments/redeem','/api/push-test'].includes(url.pathname));
 // Device credentials are forwarded only to the explicitly scoped device API routes.
 const deviceReadRoute=req.method==='GET'&&(
  ['/api/device-layout','/api/device-inspection-sync','/api/device-parts'].includes(url.pathname)||
  /^\/api\/device-checklists\/[^/]+$/.test(url.pathname)||
  /^\/api\/device-checklist-photos\/[^/]+\/(?:image|thumbnail)$/.test(url.pathname)||
  /^\/api\/device-repair-photos\/[^/]+\/(?:image|thumbnail)$/.test(url.pathname)
 );
 const editorRepairWrite=(req.method==='POST'&&/^\/api\/editor-repairs\/[^/]+$/.test(url.pathname))||((req.method==='PUT'||req.method==='DELETE')&&/^\/api\/editor-repairs\/[^/]+\/[^/]+$/.test(url.pathname));
 const editorPhotoUpload=req.method==='POST'&&/^\/api\/editor-repairs\/[^/]+\/[^/]+\/(?:photos|videos)$/.test(url.pathname);
 const deviceWriteRoute=(req.method==='POST'&&['/api/device-inspection-sync','/api/device-checklist-photos','/api/editor-inspection-sync'].includes(url.pathname))||editorRepairWrite||editorPhotoUpload||(req.method==='PUT'&&(url.pathname==='/api/editor-layout'||/^\/api\/editor-parts\/[^/]+$/.test(url.pathname)));
 if(url.pathname!=='/api/health'&&!pushPublicRoute&&!deviceReadRoute&&!deviceWriteRoute&&!sharedPhoto&&!sharedVideo){
  const match=/^Bearer ([a-f0-9]{64})$/i.exec(req.headers.authorization||'');
  if(!match){res.writeHead(401);return res.end(JSON.stringify({error:'access_required'}));}
  const digest=createHash('sha256').update(match[1].toLowerCase()).digest();
  if(!keys.some(key=>timingSafeEqual(key,digest))){res.writeHead(401);return res.end(JSON.stringify({error:'access_required'}));}
 }
 if(Number(req.headers['content-length']||0)>bodyLimit){res.writeHead(413);return res.end();}
 try{
  const chunks=[];let total=0;
  for await(const chunk of req){total+=chunk.length;if(total>bodyLimit){res.writeHead(413);return res.end();}chunks.push(chunk);}
  const headers={'Content-Type':req.headers['content-type']||'application/json',...((pushPublicRoute||deviceReadRoute||deviceWriteRoute)&&req.headers.authorization?{'Authorization':req.headers.authorization}:{})};
  for(const name of ['x-photo-id','x-photo-by','x-photo-source','range'])if(req.headers[name])headers[name]=req.headers[name];
  const upstream=http.request({hostname:process.env.API_HOST||'api',port:Number(process.env.API_PORT||3000),path:url.pathname+url.search,method:req.method,headers,timeout:photoUpload||videoUpload||sharedVideo||url.pathname.includes('/repair-photos/')?120000:30000},response=>{
   res.setHeader('Content-Type',response.headers['content-type']||'application/octet-stream');
   res.setHeader('Cache-Control',response.headers['cache-control']||'no-store');
   for(const name of ['content-length','content-range','accept-ranges'])if(sharedVideo&&response.headers[name])res.setHeader(name,response.headers[name]);
   res.writeHead(response.statusCode||502);response.pipe(res);
   response.on('error',()=>res.destroy());
  });
  // A viewer who closes or seeks a video must not leave the upstream read running.
  res.on('close',()=>{if(!res.writableFinished)upstream.destroy();});
  upstream.on('timeout',()=>upstream.destroy(Error('upstream_timeout')));
  upstream.on('error',()=>{if(!res.headersSent){res.writeHead(502);res.end(JSON.stringify({error:'api_unavailable'}));}else res.destroy();});
  upstream.end(Buffer.concat(chunks));
 }catch{if(!res.headersSent){res.writeHead(400);res.end();}}
}).listen(Number(process.env.GATEWAY_PORT||3001),'0.0.0.0');
