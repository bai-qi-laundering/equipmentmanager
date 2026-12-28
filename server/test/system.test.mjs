import {test, mock, after} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {createHash, randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {REPAIR_PHOTO_MAX_BYTES,REPAIR_VIDEO_MAX_BYTES,sniffVideo,parseByteRange} from '../repair-photos.mjs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {startReminderWorker, taipeiClock, dueMachines} from '../reminders.mjs';
import {addMonths,taskDue,machineTasks} from '../inspection-rules.mjs';
const db=new PGlite();
await db.exec(await readFile(new URL('../../db/init.sql',import.meta.url),'utf8'));
const query=async(sql,args)=>{const result=await db.query(sql,args);for(const row of result.rows)for(const [k,v]of Object.entries(row))if(v instanceof Uint8Array)row[k]=Buffer.from(v);return {...result,rowCount:result.rows.length||result.affectedRows||0};};
class Pool{query=query;async connect(){return {query,release(){}};}}
mock.module('pg',{defaultExport:{Pool}});
// 假的庫存系統（Apps Script ?api=stock）
const inventoryStub=createServer((_req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true,inventoryVersion:1,items:{'blt-52':{code:'BLT-52',name:'皮帶',remaining:-2,machine:'洗衣機 NEO-100',location:'二樓貨架',safeQty:1},'6205':{code:'6205',name:'軸承',remaining:3,machine:'電料'},'a-1':{code:'A-1',name:'時歸皮帶',remaining:3,machine:'撐開機ES3'}}}));}).listen(0,'127.0.0.1');
await once(inventoryStub,'listening');
process.env.INVENTORY_STOCK_URL='http://127.0.0.1:'+inventoryStub.address().port+'/exec?api=stock';
process.env.NODE_ENV='test';process.env.PUSH_ADMIN_TOKEN='a'.repeat(64);
const {app,ready,migrateLegacyRepairs}=await import('../server.js');
await ready;
const api=app.listen(0,'127.0.0.1');await once(api,'listening');
const base='http://127.0.0.1:'+api.address().port;
const key='a'.repeat(64),device='b'.repeat(64),other='c'.repeat(64);
const digest=t=>createHash('sha256').update(t).digest('hex');
await query("INSERT INTO equipment(id,name,type,kind)VALUES('VERT-01','直式洗衣機 #8','洗衣設備','vertical')");
await query('INSERT INTO push_members(id,name,device_token_hash)VALUES($1,$2,$3),($4,$5,$6)', ['memberone','簡通延',digest(device),'membertwo','其他員工',digest(other)]);
const today=taipeiClock().date;
function record(){return {id:randomUUID(),machineId:'VERT-01',machineName:'直式洗衣機 #8',date:today,operator:'測試人員',createdAt:new Date().toISOString(),items:[{taskId:'CUSTOM-CLEAN',item:'機台清潔',period:'custom',cleaning:true,result:'normal',photos:[]}]};}
async function call(path,body,token=device,method='POST',root=base){const r=await fetch(root+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json()};}
let gateway;
after(async()=>{gateway?.kill();inventoryStub.close();await new Promise(resolve=>api.close(resolve));await db.close();});

test('device writes are authenticated, append-only and retry-safe',async()=>{
 const data=record(),c={inspectionVersion:1,kind:'record',id:data.id,data,expectedRevision:null};
 assert.equal((await call('/api/device-inspection-sync',c,'d'.repeat(64))).status,403);
 const first=await call('/api/device-inspection-sync',c);assert.equal(first.status,200);assert.equal(first.body.entity.revision,'1');
 const retry=await call('/api/device-inspection-sync',c);assert.equal(retry.status,200);assert.equal(retry.body.entity.revision,'1');
 assert.equal((await query("SELECT count(*)::int AS n FROM inspection_sync_entities WHERE kind='record'")).rows[0].n,1);
 assert.equal((await call('/api/device-inspection-sync',c,other)).status,403);
 const changed={...c,expectedRevision:'1',data:{...data,operator:'改名字'}};
 assert.equal((await call('/api/device-inspection-sync',changed)).status,403);
 const setting={inspectionVersion:1,kind:'setting',id:'VERT-01',data:{dues:{weekly:today}},expectedRevision:null};
 assert.equal((await call('/api/device-inspection-sync',setting)).status,403);
 assert.equal((await call('/api/inspection-sync',setting)).status,200);
 const clean=(await query("SELECT cleaning_last_date::text AS date FROM equipment WHERE id='VERT-01'")).rows[0].date;
 assert.equal(clean,today);
 const read=await call('/api/device-inspection-sync',undefined,other,'GET');assert.equal(read.status,200);assert.ok(read.body.entities.some(e=>e.id===data.id));
});

test('photos: device upload, duplicate, another device read and unauthorized write',async()=>{
 const photo={id:randomUUID(),machineId:'VERT-01',taskId:'CUSTOM-CLEAN',name:'測試',width:1,height:1,full:Buffer.from([255,216,255,217]).toString('base64'),thumbnail:Buffer.from([255,216,255,217]).toString('base64')};
 assert.equal((await call('/api/device-checklist-photos',photo)).status,200);
 assert.equal((await call('/api/device-checklist-photos',photo)).status,200);
 assert.equal((await call('/api/device-checklist-photos',photo,other)).status,409);
 const r=await fetch(base+'/api/device-checklist-photos/'+photo.id+'/image',{headers:{Authorization:'Bearer '+other}});assert.equal(r.status,200);assert.deepEqual(Buffer.from(await r.arrayBuffer()),Buffer.from([255,216,255,217]));
});

test('repairs migrate without changing notes and append independently',async()=>{
 const legacy={id:'legacy-1',date:today,issue:'舊維修',cost:0};
 const notes='FACTORY_EQUIPMENT_METADATA_V1\n'+JSON.stringify({version:1,notes:'原備註',vendor:'原廠商',repairs:[legacy]});
 await query("UPDATE equipment SET notes=$1 WHERE id='VERT-01'",[notes]);await migrateLegacyRepairs();await migrateLegacyRepairs();
 const repair=()=>({id:randomUUID(),date:today,issue:'更換皮帶',parts:'皮帶',notes:'',vendor:'廠商',recorder:'管理員',cost:0,currency:'TWD',createdAt:new Date().toISOString()});
 const a=repair(),b=repair();
 const replies=await Promise.all([call('/api/repairs/VERT-01',a),call('/api/repairs/VERT-01',b)]);assert.ok(replies.every(r=>r.status===200));
 assert.equal((await call('/api/repairs/VERT-01',a)).status,200);assert.equal((await call('/api/repairs/VERT-01',{...a,cost:10})).status,409);
 const layout=await call('/api/device-layout',undefined,device,'GET');assert.equal(layout.body.positions[0].repairs.length,3);assert.equal(layout.body.positions[0].notes,notes);
});

test('fault records stay in equipment_repairs and can be edited or deleted',async()=>{
 const id=randomUUID();
 const fault={id,date:today,issue:'皮帶斷掉',parts:'',notes:'',cost:null,currency:'TWD',vendor:'南亞皮帶',recorder:'王小明',reporter:'王小明',type:'故障',status:'待修',createdAt:new Date().toISOString()};
 assert.equal((await call('/api/repairs/VERT-01',{...fault,type:'壞了'})).status,400);
 assert.equal((await call('/api/repairs/NO-SUCH',fault)).status,404);
 const created=await call('/api/repairs/VERT-01',fault);assert.equal(created.status,200);
 assert.equal((await call('/api/repairs/VERT-01',fault)).status,200);
 assert.equal((await call('/api/repairs/VERT-01',{...fault,issue:'另一種內容'})).status,409);
 const layout=await call('/api/layout',undefined,key,'GET');
 const machine=layout.body.positions.find(row=>row.id==='VERT-01');
 const saved=machine.repairs.find(row=>row.id===id);
 assert.equal(saved.vendor,'南亞皮帶');assert.equal(saved.type,'故障');assert.equal(saved.status,'待修');assert.equal(saved.issue,'皮帶斷掉');
 assert.equal(machine.status,'正常');assert.equal(machine.repairs.some(row=>row.type==null),true);
 const edited={...fault,issue:'皮帶已換',status:'已修復',parts:'皮帶',updatedAt:new Date().toISOString()};
 assert.equal((await call('/api/repairs/VERT-01/'+id,{...edited,id:randomUUID()},key,'PUT')).status,400);
 const missing=randomUUID();
 assert.equal((await call('/api/repairs/VERT-01/'+missing,{...edited,id:missing},key,'PUT')).status,404);
 assert.equal((await call('/api/repairs/NO-SUCH/'+id,edited,key,'PUT')).status,404);
 const put=await call('/api/repairs/VERT-01/'+id,edited,key,'PUT');assert.equal(put.status,200);assert.equal(put.body.repair.status,'已修復');
 assert.equal((await call('/api/repairs/VERT-01/'+id,edited,key,'PUT')).status,200);
 const again=(await call('/api/layout',undefined,key,'GET')).body.positions.find(row=>row.id==='VERT-01');
 assert.equal(again.status,'正常');
 assert.equal(again.repairs.find(row=>row.id===id).vendor,'南亞皮帶');
 assert.equal(again.repairs.find(row=>row.id===id).parts,'皮帶');
 const removed=await call('/api/repairs/VERT-01/'+id,undefined,key,'DELETE');
 assert.equal(removed.status,200);assert.equal(removed.body.deleted,true);
 const againDeleted=await call('/api/repairs/VERT-01/'+id,undefined,key,'DELETE');
 assert.equal(againDeleted.status,200);assert.equal(againDeleted.body.deleted,false);
 assert.equal((await call('/api/layout',undefined,key,'GET')).body.positions.find(row=>row.id==='VERT-01').repairs.some(row=>row.id===id),false);
 const legacy={id:'legacy-1',date:today,issue:'舊維修已改',parts:'',notes:'',vendor:'原廠商',recorder:'管理員',cost:0,currency:'TWD',createdAt:new Date().toISOString()};
 assert.equal((await call('/api/repairs/VERT-01/legacy-1',legacy,key,'PUT')).status,200);
 assert.equal((await call('/api/repairs/VERT-01/legacy-1',undefined,key,'DELETE')).body.deleted,true);
});

test('shared schedule rules preserve month end, actual cleaning date and disabled machines',()=>{
 assert.equal(addMonths('2026-01-31',1),'2026-02-28');
 const state={baseline:'2026-10-01',settings:{},records:[{machineId:'VERT-01',date:'2026-10-16',createdAt:'2026-10-16T01:00:00Z',items:[{taskId:'CUSTOM-CLEAN',due:'2026-10-20'}]}],reminder:{lead:1}};
 const m={id:'VERT-01',name:'洗衣機',cleaningCycleDays:7};
 const custom=machineTasks(m,state).find(t=>t.id==='CUSTOM-CLEAN');assert.equal(taskDue(m,custom,state),'2026-10-23');
 assert.equal(dueMachines([{...m,status:'停用'}],state,'2026-10-30').length,0);
 assert.deepEqual(taipeiClock(new Date('2026-10-15T16:01:00Z')),{date:'2026-10-16',time:'00:01'});
});

test('reminders go only to leader, after configured time, once per day',async()=>{
 await query("INSERT INTO inspection_sync_entities(kind,id,data)VALUES('meta','baseline',$1::jsonb),('meta','reminder',$2::jsonb)",[JSON.stringify({date:'2026-10-01'}),JSON.stringify({time:'08:00',lead:1,recipient:'簡通延'})]);
 await query('INSERT INTO push_subscriptions(endpoint,member_id,subscription)VALUES($1,$2,$3::jsonb),($4,$5,$6::jsonb)',['https://push.example/leader','memberone',JSON.stringify({endpoint:'leader'}),'https://push.example/other','membertwo',JSON.stringify({endpoint:'other'})]);
 const sent=[];const worker=startReminderWorker({pool:{query},webpush:{sendNotification:async(s,payload)=>sent.push({s,payload:JSON.parse(payload)})},enabled:true,startImmediately:false});
 try{
  await worker.tick(new Date('2026-11-01T23:00:00Z'));assert.equal(sent.length,0);
  await worker.tick(new Date('2026-11-02T00:00:00Z'));await worker.tick(new Date('2026-11-02T00:01:00Z'));
  assert.equal(sent.length,1);assert.equal(sent[0].s.endpoint,'leader');assert.match(sent[0].payload.body,/設備/);
  await worker.tick(new Date('2026-11-03T00:00:00Z'));assert.equal(sent.length,2);
 }finally{worker.stop();}
});

let enrolledEditor;
const subscription=()=>({endpoint:'https://push.example/'+randomUUID(),keys:{p256dh:'test',auth:'test'}});
async function invitation(password='654321'){const r=await call('/api/push-enrollments',{editPassword:password},key);assert.equal(r.status,200);return r.body;}
function redeem(token,password,sub=subscription()){return call('/api/push-enrollments/redeem',{token,memberName:'手機主管',editPassword:password,subscription:sub});}

test('QR password is hashed and a correct password issues a persistent editor token',async()=>{
 const invite=await invitation();assert.equal(invite.editPasswordEnabled,true);assert.equal(invite.registrationUrl.includes('654321'),false);
 const saved=(await query('SELECT edit_password_hash FROM push_enrollment_tokens WHERE token_hash=$1',[digest(invite.token)])).rows[0].edit_password_hash;assert.ok(saved);assert.equal(saved.includes('654321'),false);
 const wrong=await redeem(invite.token,'wrongpass');assert.equal(wrong.status,403);
 const valid=await redeem(invite.token,'654321');assert.equal(valid.status,200);assert.equal(valid.body.canEdit,true);assert.equal(valid.body.accessKey,undefined);enrolledEditor=valid.body;
 assert.equal((await redeem(invite.token,'654321')).status,410);
 const layout=await call('/api/device-layout',undefined,enrolledEditor.deviceToken,'GET');assert.equal(layout.body.canEdit,true);
 assert.equal((await call('/api/editor-inspection-sync',{inspectionVersion:1,kind:'setting',id:'VERT-01',data:{dues:{weekly:today}},expectedRevision:'1'},enrolledEditor.deviceToken)).status,200);
});

test('blank password cannot grant edit rights; failed attempts do not consume the invitation',async()=>{
 const blank=await redeem((await invitation()).token,'');assert.equal(blank.status,200);assert.equal(blank.body.canEdit,false);
 const req={syncVersion:2,positions:[],expectedVersions:{}};
 assert.equal((await call('/api/editor-layout',req,blank.body.deviceToken,'PUT')).status,403);
 const capped=await invitation();for(let n=0;n<5;n++)assert.equal((await redeem(capped.token,'badpass')).status,403);
 assert.equal((await redeem(capped.token,'654321')).status,429);
 const disabled=await invitation('');assert.equal(disabled.editPasswordEnabled,false);
 assert.equal((await redeem(disabled.token,'654321')).status,403);
 assert.equal((await redeem(disabled.token,'')).body.canEdit,false);
});

test('re-registering the same push endpoint revokes the old editor token',async()=>{
 const sub=subscription();const a=await redeem((await invitation()).token,'654321',sub);assert.equal(a.body.canEdit,true);
 const b=await redeem((await invitation()).token,'',sub);assert.equal(b.body.canEdit,false);
 assert.equal((await call('/api/device-layout',undefined,a.body.deviceToken,'GET')).status,403);
 assert.equal((await call('/api/device-layout',undefined,b.body.deviceToken,'GET')).status,200);
});

async function tinyJpeg(width=24,height=16,color='#245'){return sharp({create:{width,height,channels:3,background:color}}).jpeg().toBuffer();}
async function postPhoto(repairId,bytes,{token=key,source,id,by,root=base,editor=false,type='image/jpeg'}={}){
 const headers={'Content-Type':type,Authorization:'Bearer '+token};
 if(source)headers['X-Photo-Source']=source;
 if(id)headers['X-Photo-Id']=id;
 if(by)headers['X-Photo-By']=by;
 const path=(editor?'/api/editor-repairs/':'/api/repairs/')+'VERT-01/'+repairId+'/photos';
 const r=await fetch(root+path,{method:'POST',headers,body:bytes});
 const raw=Buffer.from(await r.arrayBuffer());
 let body={};try{body=JSON.parse(raw.toString());}catch{}
 return {status:r.status,body,raw};
}

test('repair photos append under concurrency, survive edits, and are not world-guessable',async()=>{
 const health=await fetch(base+'/api/health');assert.equal((await health.json()).repairPhotoVersion,1);
 const fault={id:randomUUID(),date:today,issue:'漏水',parts:'',notes:'',cost:null,currency:'TWD',vendor:'',recorder:'王小明',reporter:'王小明',type:'故障',status:'待修',createdAt:new Date().toISOString()};
 assert.equal((await call('/api/repairs/VERT-01',fault)).status,200);
 const jpeg=await tinyJpeg();
 const first=await postPhoto(fault.id,jpeg,{source:'line-m1',by:encodeURIComponent('王小明')});
 assert.equal(first.status,200,JSON.stringify(first.body));
 assert.equal(first.body.added.length,1);assert.equal(first.body.photos.length,1);assert.equal(first.body.added[0].by,'王小明');
 assert.match(first.body.added[0].url,/\/api\/repair-photos\/[0-9a-f-]{36}\/image\?access=[a-f0-9]{64}$/);
 const again=await postPhoto(fault.id,jpeg,{source:'line-m1'});
 assert.equal(again.status,200);assert.equal(again.body.added.length,0);assert.equal(again.body.photos.length,1);
 const form=new FormData();
 form.append('file',new Blob([await tinyJpeg(20,20,'#123')],{type:'image/jpeg'}),'a.jpg');
 form.append('file',new Blob([await tinyJpeg(20,18,'#321')],{type:'image/jpeg'}),'b.jpg');
 form.append('by','現場');
 const batch=await fetch(base+'/api/repairs/VERT-01/'+fault.id+'/photos',{method:'POST',body:form});
 const batchBody=await batch.json();
 assert.equal(batch.status,200,JSON.stringify(batchBody));assert.equal(batchBody.added.length,2);assert.equal(batchBody.photos.length,3);
 const [left,right]=await Promise.all([
  postPhoto(fault.id,await tinyJpeg(12,12,'#400'),{source:'line-left'}),
  postPhoto(fault.id,await tinyJpeg(12,14,'#004'),{source:'line-right'})
 ]);
 assert.equal(left.status,200);assert.equal(right.status,200);
 assert.equal(left.body.photos.length+right.body.photos.length>left.body.added.length,true);
 const layout=await call('/api/layout',undefined,key,'GET');
 const saved=layout.body.positions.find(row=>row.id==='VERT-01').repairs.find(row=>row.id===fault.id);
 assert.equal(saved.photos.length,5);
 assert.equal(saved.photos.every(photo=>photo.url&&photo.thumbnailUrl),true);
 const photo=saved.photos[0];
 const access=new URL(photo.url).searchParams.get('access');
 const open=await fetch(base+'/api/repair-photos/'+photo.id+'/image?access='+access);
 assert.equal(open.status,200);assert.equal(open.headers.get('content-type'),'image/jpeg');
 assert.equal(Buffer.from(await open.arrayBuffer()).subarray(0,3).toString('hex'),'ffd8ff');
 assert.equal((await fetch(base+'/api/repair-photos/'+photo.id+'/image?access='+'0'.repeat(64))).status,404);
 assert.equal((await fetch(base+'/api/repair-photos/'+photo.id+'/thumbnail')).status,200);
 assert.equal((await fetch(base+'/api/device-repair-photos/'+photo.id+'/thumbnail',{headers:{Authorization:'Bearer '+other}})).status,200);
 assert.equal((await postPhoto(fault.id,jpeg,{token:other,editor:true})).status,403);
 assert.equal((await postPhoto(fault.id,jpeg,{token:enrolledEditor.deviceToken,editor:true,source:'line-editor'})).status,200);
 const noisy=Buffer.alloc(1400*900*3);for(let i=0;i<noisy.length;i+=97)noisy[i]=i&255;
 const large=await sharp(noisy,{raw:{width:1400,height:900,channels:3}}).jpeg({quality:100}).toBuffer();
 assert.ok(large.length>512*1024);
 const stored=await postPhoto(fault.id,large,{source:'line-large'});
 assert.equal(stored.status,200,JSON.stringify(stored.body));
 const full=await fetch(base+'/api/repair-photos/'+stored.body.added[0].id+'/image?access='+new URL(stored.body.added[0].url).searchParams.get('access'));
 const storedBytes=Buffer.from(await full.arrayBuffer());
 const meta=await sharp(storedBytes).metadata();
 assert.ok(storedBytes.length<large.length);assert.ok(Math.max(meta.width,meta.height)<=2000);
 const tooBig=await postPhoto(fault.id,Buffer.alloc(REPAIR_PHOTO_MAX_BYTES+1),{source:'line-huge'});
 assert.equal(tooBig.status,413);assert.equal(tooBig.body.error,'photo_too_large');
 const otherFault={...fault,id:randomUUID(),issue:'另一筆'};
 assert.equal((await call('/api/repairs/VERT-01',otherFault)).status,200);
 assert.equal((await postPhoto(otherFault.id,jpeg,{id:photo.id})).status,409);
 const beforeFill=(await call('/api/layout',undefined,key,'GET')).body.positions.find(row=>row.id==='VERT-01').repairs.find(row=>row.id===fault.id);
 for(let n=beforeFill.photos.length;n<30;n++){
  const extra=await postPhoto(fault.id,jpeg,{source:'line-fill-'+n});
  assert.equal(extra.status,200,JSON.stringify(extra.body));
 }
 const capped=await postPhoto(fault.id,jpeg,{source:'line-fill-over'});
 assert.equal(capped.status,409);assert.equal(capped.body.error,'repair_photo_limit');assert.equal(capped.body.limit,30);
 assert.equal((await call('/api/repairs/VERT-01',fault)).status,200);
 const edited={...fault,issue:'漏水已處理',status:'已修復',updatedAt:new Date().toISOString()};
 const put=await call('/api/repairs/VERT-01/'+fault.id,edited,key,'PUT');
 assert.equal(put.status,200);assert.equal(put.body.repair.photos.length,30);assert.equal(put.body.repair.issue,'漏水已處理');
 const kept=(await call('/api/layout',undefined,key,'GET')).body.positions.find(row=>row.id==='VERT-01').repairs.find(row=>row.id===fault.id);
 assert.equal(kept.photos.length,30);assert.equal(kept.issue,'漏水已處理');
 assert.equal((await call('/api/repairs/VERT-01/'+fault.id,undefined,key,'DELETE')).body.deleted,true);
 assert.equal((await query('SELECT count(*)::int AS n FROM repair_photos WHERE repair_id=$1',[fault.id])).rows[0].n,0);
 assert.equal((await fetch(base+'/api/repair-photos/'+photo.id+'/image?access='+access)).status,404);
});

function box(type,body){const head=Buffer.alloc(8);head.writeUInt32BE(8+body.length);head.write(type,4,'ascii');return Buffer.concat([head,body]);}
function fakeMp4(bytes=3000,brand='isom'){const media=Buffer.alloc(bytes);for(let i=0;i<bytes;i++)media[i]=i%251;return Buffer.concat([box('ftyp',Buffer.from(brand+'\0\0\0\0'+brand)),box('moov',Buffer.alloc(40)),box('mdat',media)]);}
async function postVideo(repairId,bytes,{token=key,source,root=base,editor=false,type='video/mp4',by}={}){
 const headers={'Content-Type':type,Authorization:'Bearer '+token};if(source)headers['X-Photo-Source']=source;if(by)headers['X-Photo-By']=by;
 const r=await fetch(root+(editor?'/api/editor-repairs/':'/api/repairs/')+'VERT-01/'+repairId+'/videos',{method:'POST',headers,body:bytes});
 return {status:r.status,body:await r.json().catch(()=>({}))};
}
const newRepair=(issue,type)=>({id:randomUUID(),date:today,issue,parts:'',notes:'',cost:null,currency:'TWD',vendor:'',recorder:'王小明',type,...(type==='故障'?{status:'待修'}:{}),createdAt:new Date().toISOString()});

test('video sniffing rejects cut-off files, pictures and sound; ranges are parsed',()=>{
 const whole=fakeMp4();assert.equal(sniffVideo(whole),'video/mp4');assert.equal(sniffVideo(fakeMp4(10,'qt  ')),'video/quicktime');
 assert.equal(sniffVideo(whole.subarray(0,whole.length-1)),null);assert.equal(sniffVideo(fakeMp4(10,'heic')),null);assert.equal(sniffVideo(fakeMp4(10,'M4A ')),null);assert.equal(sniffVideo(Buffer.alloc(100)),null);
 assert.deepEqual(parseByteRange('bytes=0-1',10),{start:0,end:1});assert.deepEqual(parseByteRange('bytes=4-',10),{start:4,end:9});assert.deepEqual(parseByteRange('bytes=-3',10),{start:7,end:9});assert.deepEqual(parseByteRange('bytes=5-99',10),{start:5,end:9});
 assert.equal(parseByteRange('bytes=10-',10),false);assert.equal(parseByteRange('bytes=1-2,4-5',10),null);assert.equal(parseByteRange(undefined,10),null);
});

test('repair videos attach to faults and repairs, stream ranges, survive edits and are deleted',async()=>{
 assert.equal((await (await fetch(base+'/api/health')).json()).repairVideoVersion,1);
 for(const type of ['故障','維修']){
  const repair=newRepair('怪音',type);assert.equal((await call('/api/repairs/VERT-01',repair)).status,200);
  const bytes=fakeMp4(2.5*1024*1024);
  const first=await postVideo(repair.id,bytes,{source:'line-v1',by:encodeURIComponent('王小明')});
  assert.equal(first.status,200,JSON.stringify(first.body));assert.equal(first.body.added.length,1);assert.equal(first.body.videos[0].by,'王小明');assert.equal(first.body.videos[0].size,bytes.length);
  const again=await postVideo(repair.id,bytes,{source:'line-v1'});assert.equal(again.status,200);assert.equal(again.body.added.length,0);assert.equal(again.body.videos.length,1);
  assert.equal((await postPhoto(repair.id,await tinyJpeg())).status,200);
  const url=new URL(first.body.videos[0].url),path=base+url.pathname+url.search;
  const all=await fetch(path);assert.equal(all.status,200);assert.equal(all.headers.get('content-type'),'video/mp4');assert.equal(all.headers.get('accept-ranges'),'bytes');assert.deepEqual(Buffer.from(await all.arrayBuffer()),bytes);
  const part=await fetch(path,{headers:{Range:'bytes=1048570-2097160'}});assert.equal(part.status,206);assert.equal(part.headers.get('content-range'),`bytes 1048570-2097160/${bytes.length}`);assert.deepEqual(Buffer.from(await part.arrayBuffer()),bytes.subarray(1048570,2097161));
  assert.equal((await fetch(path,{headers:{Range:'bytes='+bytes.length+'-'}})).status,416);
  assert.equal((await fetch(base+url.pathname)).status,404);assert.equal((await fetch(base+url.pathname+'?access='+'0'.repeat(64))).status,404);
  const put=await call('/api/repairs/VERT-01/'+repair.id,{...repair,issue:'改過',updatedAt:new Date().toISOString()},key,'PUT');
  assert.equal(put.body.repair.videos.length,1);assert.equal(put.body.repair.photos.length,1);
  assert.equal((await call('/api/repairs/VERT-01',{...repair,issue:'改過',updatedAt:put.body.repair.updatedAt})).status,200);
  assert.equal((await call('/api/repairs/VERT-01/'+repair.id,undefined,key,'DELETE')).body.deleted,true);
  assert.equal((await query('SELECT count(*)::int AS n FROM repair_videos')).rows[0].n,0);
 }
});

test('repair videos enforce type, size, count and record',async()=>{
 const repair=newRepair('上限','故障');await call('/api/repairs/VERT-01',repair);
 assert.equal((await postVideo(repair.id,await tinyJpeg())).body.error,'invalid_video');
 const whole=fakeMp4();assert.equal((await postVideo(repair.id,whole.subarray(0,2000))).body.error,'invalid_video');
 const big=await postVideo(repair.id,Buffer.alloc(REPAIR_VIDEO_MAX_BYTES+1));assert.equal(big.status,413);assert.equal(big.body.error,'video_too_large');
 assert.equal((await postVideo(randomUUID(),whole)).body.error,'repair_not_found');
 const results=await Promise.all([1,2,3,4,5,6].map(n=>postVideo(repair.id,fakeMp4(100+n),{source:'line-'+n})));
 assert.equal(results.filter(r=>r.status===200).length,5);assert.equal(results.find(r=>r.status!==200).body.error,'repair_video_limit');
 await call('/api/repairs/VERT-01/'+repair.id,undefined,key,'DELETE');
});

test('gateway forwards device tokens only to scoped endpoints; rejects layout and repairs',async()=>{
 const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
 gateway=spawn(process.execPath,['../public-gateway.mjs'],{cwd:new URL('..',import.meta.url),env:{...process.env,API_ACCESS_KEYS:key,API_HOST:'127.0.0.1',API_PORT:String(api.address().port),GATEWAY_PORT:String(port)},stdio:'pipe'});
 let started=false;const root='http://127.0.0.1:'+port;
 for(let i=0;i<40;i++){try{const r=await fetch(root+'/api/health');if(r.ok){started=true;break;}}catch{}await new Promise(r=>setTimeout(r,50));}assert.equal(started,true);
 assert.equal((await call('/api/device-layout',undefined,device,'GET',root)).status,200);
 const data=record(),change={inspectionVersion:1,kind:'record',id:data.id,data,expectedRevision:null};
 assert.equal((await call('/api/device-inspection-sync',change,device,'POST',root)).status,200);
 assert.equal((await call('/api/layout',{},device,'PUT',root)).status,401);
 assert.equal((await call('/api/repairs/VERT-01',{},device,'POST',root)).status,401);
 assert.equal((await call('/api/layout',undefined,key,'GET',root)).status,200);
 const edit=enrolledEditor.deviceToken;
 const layout=await call('/api/device-layout',undefined,edit,'GET',root),m=layout.body.positions[0];
 const positions=[{id:m.id,x:m.x,z:m.z,name:'主管手機修改',type:m.type,kind:m.kind,status:m.status,notes:m.notes}];
 const update={syncVersion:2,positions,expectedVersions:{[m.id]:m.version}};
 assert.equal((await call('/api/editor-layout',update,device,'PUT',root)).status,403);
 assert.equal((await call('/api/editor-layout',update,edit,'PUT',root)).status,200);
 assert.equal((await call('/api/editor-layout',update,edit,'PUT',root)).status,409);
 const repair={id:randomUUID(),date:today,issue:'手機維修',parts:'',notes:'',vendor:'',recorder:'主管',cost:0,createdAt:new Date().toISOString()};
 assert.equal((await call('/api/editor-repairs/VERT-01',repair,device,'POST',root)).status,403);
 assert.equal((await call('/api/editor-repairs/VERT-01',repair,edit,'POST',root)).status,200);
 const editedRepair={...repair,issue:'手機維修已更新',updatedAt:new Date().toISOString()};
 assert.equal((await call('/api/repairs/VERT-01/'+repair.id,editedRepair,device,'PUT',root)).status,401);
 assert.equal((await call('/api/editor-repairs/VERT-01/'+repair.id,editedRepair,device,'PUT',root)).status,403);
 assert.equal((await call('/api/editor-repairs/VERT-01/'+repair.id,editedRepair,edit,'PUT',root)).status,200);
 assert.equal((await call('/api/repairs/VERT-01/'+repair.id,undefined,device,'DELETE',root)).status,401);
 assert.equal((await call('/api/editor-repairs/VERT-01/'+repair.id,undefined,device,'DELETE',root)).status,403);
 assert.equal((await call('/api/editor-repairs/VERT-01/'+repair.id,undefined,edit,'DELETE',root)).status,200);
 const photoFault={id:randomUUID(),date:today,issue:'閘道照片',parts:'',notes:'',cost:null,currency:'TWD',vendor:'',recorder:'主管',reporter:'主管',type:'故障',status:'待修',createdAt:new Date().toISOString()};
 assert.equal((await call('/api/editor-repairs/VERT-01',photoFault,edit,'POST',root)).status,200);
 const jpeg=await tinyJpeg();
 assert.equal((await postPhoto(photoFault.id,jpeg,{token:device,editor:true,root,source:'line-gw-no'})).status,403);
 const posted=await postPhoto(photoFault.id,jpeg,{token:edit,editor:true,root,source:'line-gw',by:encodeURIComponent('主管')});
 assert.equal(posted.status,200,JSON.stringify(posted.body));assert.equal(posted.body.added.length,1);
 const shot=posted.body.added[0],shotAccess=new URL(shot.url).searchParams.get('access');
 assert.equal((await fetch(root+'/api/repair-photos/'+shot.id+'/image')).status,401);
 assert.equal((await fetch(root+'/api/repair-photos/'+shot.id+'/image?access='+'f'.repeat(64))).status,404);
 const shared=await fetch(root+'/api/repair-photos/'+shot.id+'/image?access='+shotAccess);
 assert.equal(shared.status,200);assert.equal(Buffer.from(await shared.arrayBuffer()).subarray(0,3).toString('hex'),'ffd8ff');
 const thumb=await fetch(root+'/api/device-repair-photos/'+shot.id+'/thumbnail',{headers:{Authorization:'Bearer '+device}});
 assert.equal(thumb.status,200);
 assert.equal((await fetch(root+'/api/repairs/VERT-01/'+photoFault.id+'/photos',{method:'POST',headers:{'Content-Type':'image/jpeg'},body:jpeg})).status,401);
 const clip=fakeMp4(4*1024*1024);
 assert.equal((await postVideo(photoFault.id,clip,{token:device,editor:true,root})).status,403);
 assert.equal((await postVideo(photoFault.id,clip,{token:device,root})).status,401);
 const film=await postVideo(photoFault.id,clip,{token:edit,editor:true,root,source:'line-gw-v'});assert.equal(film.status,200,JSON.stringify(film.body));
 const filmUrl=new URL(film.body.added[0].url),watchUrl=new URL(film.body.added[0].watchUrl);
 assert.equal((await fetch(root+filmUrl.pathname)).status,401);assert.equal((await fetch(root+filmUrl.pathname+'?access='+'f'.repeat(64))).status,404);
 const cut=await fetch(root+filmUrl.pathname+filmUrl.search,{headers:{Range:'bytes=0-1'}});
 assert.equal(cut.status,206);assert.equal(cut.headers.get('content-range'),'bytes 0-1/'+clip.length);assert.equal(cut.headers.get('content-length'),'2');assert.equal((await cut.arrayBuffer()).byteLength,2);
 assert.deepEqual(Buffer.from(await (await fetch(root+filmUrl.pathname+filmUrl.search)).arrayBuffer()),clip);
 const watch=await fetch(root+watchUrl.pathname+watchUrl.search);assert.equal(watch.status,200);assert.match(watch.headers.get('content-type'),/text\/html/);assert.match(await watch.text(),/<video controls playsinline/);
 const quit=new AbortController(),half=await fetch(root+filmUrl.pathname+filmUrl.search,{signal:quit.signal});await half.body.getReader().read();quit.abort();
 assert.equal((await fetch(root+'/api/health')).status,200);
 const parts={items:[{id:'p1',name:'皮帶',partNo:'BLT-52',stock:5}],expectedRevision:0};
 assert.equal((await call('/api/editor-parts/VERT-01',parts,device,'PUT',root)).status,403);
 assert.equal((await call('/api/parts/VERT-01',parts,device,'PUT',root)).status,401);
 assert.equal((await call('/api/editor-parts/VERT-01',parts,edit,'PUT',root)).status,200);
 const readParts=await call('/api/device-parts',undefined,device,'GET',root);
 assert.equal(readParts.status,200);assert.equal(readParts.body.parts['VERT-01'].items[0].name,'皮帶');
 await query('UPDATE push_members SET can_edit=false WHERE id=$1',[enrolledEditor.memberId]);
 assert.equal((await call('/api/editor-repairs/VERT-01',repair,edit,'POST',root)).status,403);
});

test('parts list validates, versions and rejects stale writes',async()=>{
 const put=(body,id='VERT-01')=>call('/api/parts/'+id,body,key,'PUT');
 const before=(await call('/api/parts',undefined,key,'GET')).body.parts['VERT-01'];
 const rev=before?.revision||0;
 assert.equal((await put({items:[{id:'x',name:''}],expectedRevision:rev})).status,400);
 assert.equal((await put({items:[{id:'x',name:'軸承',stock:-1}],expectedRevision:rev})).status,400);
 assert.equal((await put({items:[{id:'x',name:'軸承'},{id:'x',name:'重複'}],expectedRevision:rev})).status,400);
 assert.equal((await put({items:[],expectedRevision:rev},'NO-SUCH')).status,404);
 const ok=await put({items:[{id:'b1',name:' 軸承 ',partNo:'6205',spec:'25x52x15',qty:2,unit:'顆',stock:8,supplier:'某供應商',location:'倉庫 A-2',notes:''}],expectedRevision:rev});
 assert.equal(ok.status,200);assert.equal(ok.body.revision,rev+1);assert.equal(ok.body.items[0].name,'軸承');
 const stale=await put({items:[],expectedRevision:rev});
 assert.equal(stale.status,409);assert.equal(stale.body.revision,rev+1);
 const all=(await call('/api/parts',undefined,key,'GET')).body;
 assert.equal(all.partsVersion,1);assert.equal(all.parts['VERT-01'].items[0].location,'倉庫 A-2');
});

test('parts carry inventory stock matched by part number without changing saved stock',async()=>{
 const rev=(await call('/api/parts',undefined,key,'GET')).body.parts['VERT-01']?.revision||0;
 const saved=await call('/api/parts/VERT-01',{items:[{id:'i1',name:'皮帶',partNo:' blt-52 ',stock:1,inventoryStock:-2},{id:'i2',name:'軸承',partNo:'6205',stock:null},{id:'i3',name:'螺絲',partNo:'NONE-1',stock:4}],expectedRevision:rev},key,'PUT');
 assert.equal(saved.status,200);assert.equal('inventoryStock' in saved.body.items[0],false);
 const all=(await call('/api/parts',undefined,key,'GET')).body;
 assert.equal(all.inventory.linked,true);assert.equal(all.inventory.ok,true);
 const [belt,bearing,screw]=all.parts['VERT-01'].items;
 assert.equal(belt.inventoryStock,-2);assert.equal(belt.stock,1);
 assert.equal(bearing.inventoryStock,3);
 assert.equal('inventoryStock' in screw,false);assert.equal(screw.stock,4);
 const health=await (await fetch(base+'/api/health')).json();
 assert.equal(health.inventoryVersion,2);assert.equal(health.inventory.configured,true);
 // 依使用機器整份帶入：同機型每台都有同一筆，庫存共用
 assert.deepEqual(all.parts['VERT-01'].inventoryItems.map(p=>[p.partNo,p.inventoryStock,p.location,p.safeQty]),[['BLT-52',-2,'二樓貨架',1]]);
 assert.deepEqual(all.parts['WASH-EXTRA-01'],{items:[],revision:0,inventoryItems:all.parts['VERT-01'].inventoryItems});
 assert.equal(all.parts['IRT-01'].inventoryItems[0].partNo,'A-1');
 assert.equal(Object.values(all.parts).some(v=>v.inventoryItems?.some(p=>p.partNo==='6205')),false);
});
