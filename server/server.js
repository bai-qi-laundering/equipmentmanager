import express from 'express';
import {deviceWriteAllowed} from './device-policy.mjs';
import {startReminderWorker} from './reminders.mjs';
import {equipmentForMachine} from './inventory-map.mjs';
import {attachRepairPhotos,attachRepairVideo,readIncomingPhotos,readIncomingVideo,sendRepairVideo,readRepairPhoto,repairForStore,withRepairLock,PhotoRequestError,REPAIR_PHOTO_LIMIT} from './repair-photos.mjs';
import pg from 'pg';
import webpush from 'web-push';
import { randomBytes, createHash, timingSafeEqual, scryptSync } from 'node:crypto';

const { Pool } = pg;
const app = express();
const port = Number(process.env.PORT || 3000);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const vapidPublicKey=String(process.env.VAPID_PUBLIC_KEY||'').trim();
const vapidPrivateKey=String(process.env.VAPID_PRIVATE_KEY||'').trim();
const vapidSubject=String(process.env.VAPID_SUBJECT||'mailto:equipment@baiqi.local').trim();
const pushReady=/^[A-Za-z0-9_-]{80,100}$/.test(vapidPublicKey)&&/^[A-Za-z0-9_-]{40,60}$/.test(vapidPrivateKey);
if(pushReady)webpush.setVapidDetails(vapidSubject,vapidPublicKey,vapidPrivateKey);

app.use(express.json({ limit: '2mb' }));
const ensureSchema = async () => {
  await pool.query(`CREATE TABLE IF NOT EXISTS inspection_sync_entities(kind TEXT NOT NULL,id TEXT NOT NULL,data JSONB NOT NULL,revision BIGINT NOT NULL DEFAULT 1,updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(kind,id))`);
  await pool.query(`ALTER TABLE equipment
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT '正常',
    ADD COLUMN IF NOT EXISTS cleaning_last_date DATE,
    ADD COLUMN IF NOT EXISTS cleaning_cycle_days INTEGER NOT NULL DEFAULT 30,
    ADD COLUMN IF NOT EXISTS maintenance_last_date DATE,
    ADD COLUMN IF NOT EXISTS maintenance_cycle_days INTEGER NOT NULL DEFAULT 180,
    ADD COLUMN IF NOT EXISTS commissioned_date DATE,
    ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT ''`);
  await pool.query(`CREATE TABLE IF NOT EXISTS push_enrollment_tokens (token_hash TEXT PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, member_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS push_members (id TEXT PRIMARY KEY,name TEXT NOT NULL,active BOOLEAN NOT NULL DEFAULT true,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`ALTER TABLE push_members ADD COLUMN IF NOT EXISTS device_token_hash TEXT, ADD COLUMN IF NOT EXISTS can_edit BOOLEAN NOT NULL DEFAULT false`);
  await pool.query(`ALTER TABLE push_enrollment_tokens ADD COLUMN IF NOT EXISTS edit_password_hash TEXT, ADD COLUMN IF NOT EXISTS edit_attempts INTEGER NOT NULL DEFAULT 0`);
  await pool.query(`CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY,member_id TEXT NOT NULL REFERENCES push_members(id) ON DELETE CASCADE,subscription JSONB NOT NULL,user_agent TEXT NOT NULL DEFAULT '',enabled BOOLEAN NOT NULL DEFAULT true,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`CREATE INDEX IF NOT EXISTS push_subscriptions_member_idx ON push_subscriptions(member_id) WHERE enabled`);
  await pool.query(`CREATE TABLE IF NOT EXISTS equipment_assignments (equipment_id TEXT NOT NULL,member_id TEXT NOT NULL REFERENCES push_members(id) ON DELETE CASCADE,PRIMARY KEY(equipment_id,member_id))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS equipment_repairs(equipment_id TEXT NOT NULL,id TEXT NOT NULL,data JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(equipment_id,id))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS repair_photos(id UUID PRIMARY KEY,equipment_id TEXT NOT NULL,repair_id TEXT NOT NULL,access_token TEXT NOT NULL,source_key TEXT,by_name TEXT NOT NULL DEFAULT '',width INTEGER NOT NULL,height INTEGER NOT NULL,image BYTEA NOT NULL,thumbnail BYTEA NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS repair_photos_source_idx ON repair_photos(equipment_id,repair_id,source_key) WHERE source_key IS NOT NULL`);
  await pool.query(`CREATE TABLE IF NOT EXISTS repair_videos(id UUID PRIMARY KEY,equipment_id TEXT NOT NULL,repair_id TEXT NOT NULL,access_token TEXT NOT NULL,source_key TEXT,by_name TEXT NOT NULL DEFAULT '',content_type TEXT NOT NULL,size INTEGER NOT NULL,video BYTEA NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  // Uncompressed out-of-line storage: video does not compress, and byte ranges can be read without loading the whole value.
  await pool.query(`ALTER TABLE repair_videos ALTER COLUMN video SET STORAGE EXTERNAL`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS repair_videos_source_idx ON repair_videos(equipment_id,repair_id,source_key) WHERE source_key IS NOT NULL`);
  await pool.query(`CREATE TABLE IF NOT EXISTS push_deliveries(endpoint TEXT NOT NULL,delivery_day DATE NOT NULL,claimed_until TIMESTAMPTZ NOT NULL,sent_at TIMESTAMPTZ,PRIMARY KEY(endpoint,delivery_day))`);
  await pool.query(`ALTER TABLE inspection_sync_entities ADD COLUMN IF NOT EXISTS created_by TEXT`);
  await pool.query(`CREATE TABLE IF NOT EXISTS checklist_photos (id UUID PRIMARY KEY,equipment_id TEXT NOT NULL,task_id TEXT NOT NULL,name TEXT NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,image BYTEA NOT NULL,thumbnail BYTEA NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`ALTER TABLE checklist_photos ADD COLUMN IF NOT EXISTS created_by TEXT`);
  await pool.query(`CREATE TABLE IF NOT EXISTS equipment_parts(equipment_id TEXT PRIMARY KEY,items JSONB NOT NULL DEFAULT '[]'::jsonb,revision BIGINT NOT NULL DEFAULT 0,updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
};
let reminderWorker;
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, service: 'equipment-manager-api',photoVersion:1,inspectionVersion:1,pushVersion:1,deviceReadVersion:1,deviceWriteVersion:1,repairVersion:1,repairPhotoVersion:1,repairVideoVersion:1,enrollmentEditVersion:1,inventoryVersion:2,inventory:{configured:!!inventoryUrl,ok:inventoryCache.ok},pushReady,reminders:reminderWorker?.status||{enabled:false} });
  } catch (error) {
    res.status(503).json({ ok: false, error: 'database_unavailable' });
  }
});

const loadDeviceChecklists=async (req,res)=>{
  try{
    const {rows}=await pool.query('SELECT id,equipment_id,equipment_name,schedule,items,check_date,operator,action,note,saved_at FROM routine_checklist_records WHERE equipment_id=$1 ORDER BY saved_at DESC LIMIT 100',[String(req.params.equipmentId)]);
    res.json({records:rows});
  }catch(error){res.status(500).json({error:'checklist_load_failed'});}
};

app.get('/api/checklists/:equipmentId',loadDeviceChecklists);
app.get('/api/device-checklists/:equipmentId',requireEnrolledDevice,loadDeviceChecklists);
app.put('/api/checklists/:equipmentId', async (req,res)=>{
  const r=req.body||{};
  if(!r.schedule||!Array.isArray(r.items))return res.status(400).json({error:'invalid_checklist'});
  try{
    const {rows}=await pool.query(
      `INSERT INTO routine_checklist_records
       (equipment_id,equipment_name,schedule,items,check_date,operator,action,note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [String(req.params.equipmentId),String(r.equipmentName||''),String(r.schedule),JSON.stringify(r.items),r.date||null,String(r.operator||''),String(r.action||''),String(r.note||'')]
    );
    res.json({ok:true,id:rows[0].id});
  }catch(error){res.status(500).json({error:'checklist_save_failed'});}
});
// Compressed JPEGs are stored in PostgreSQL's persistent NAS volume.
const PHOTO_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function readPhotoJpeg(value,maxBytes){
 if(typeof value!=='string'||value.length>Math.ceil(maxBytes/3)*4||!/^\/[A-Za-z0-9+/]*={0,2}$/.test(value)||value.length%4!==0)return null;
 const bytes=Buffer.from(value,'base64');
 if(bytes.length<4||bytes.length>maxBytes||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217||bytes.toString('base64')!==value)return null;
 return bytes;
}
const saveChecklistPhoto=async(req,res)=>{
 const p=req.body||{},full=readPhotoJpeg(p.full,512*1024),thumb=readPhotoJpeg(p.thumbnail,80*1024);
 if(!PHOTO_ID.test(p.id||'')||!full||!thumb||typeof p.machineId!=='string'||!p.machineId.trim()||p.machineId.length>100||typeof p.taskId!=='string'||!p.taskId.trim()||p.taskId.length>100||!Number.isInteger(p.width)||p.width<1||p.width>1600||!Number.isInteger(p.height)||p.height<1||p.height>1600)return res.status(400).json({error:'invalid_compressed_photo'});
 try{
  const name=String(p.name||'照片').slice(0,200);
  const {rows}=await pool.query(`INSERT INTO checklist_photos (id,equipment_id,task_id,name,width,height,image,thumbnail,created_by)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING RETURNING id`,[p.id,p.machineId,p.taskId,name,p.width,p.height,full,thumb,req.device?.id||null]);
  if(!rows.length){const existing=await pool.query('SELECT equipment_id,task_id,image,created_by FROM checklist_photos WHERE id=$1',[p.id]);const row=existing.rows[0];if(!row||(req.device&&row.created_by!==req.device.id)||row.equipment_id!==p.machineId||row.task_id!==p.taskId||!row.image.equals(full))return res.status(409).json({error:'photo_id_conflict'});}
  res.json({ok:true,id:p.id,photoVersion:1});
 }catch(error){res.status(500).json({error:'photo_save_failed'});}
};
app.post('/api/checklist-photos',saveChecklistPhoto);
app.post('/api/device-checklist-photos',requireEnrolledDevice,saveChecklistPhoto);
const loadDeviceChecklistPhoto=async(req,res)=>{
 if(!PHOTO_ID.test(req.params.id)||!['thumbnail','image'].includes(req.params.variant))return res.status(400).json({error:'invalid_photo_request'});
 try{const column=req.params.variant==='thumbnail'?'thumbnail':'image';const {rows}=await pool.query(`SELECT ${column} AS bytes FROM checklist_photos WHERE id=$1`,[req.params.id]);if(!rows.length)return res.status(404).json({error:'photo_not_found'});
  res.setHeader('Content-Type','image/jpeg');res.setHeader('Cache-Control','private, max-age=86400');res.setHeader('X-Content-Type-Options','nosniff');res.send(rows[0].bytes);
 }catch(error){res.status(500).json({error:'photo_load_failed'});}
};


app.get('/api/checklist-photos/:id/:variant',loadDeviceChecklistPhoto);
app.get('/api/device-checklist-photos/:id/:variant',requireEnrolledDevice,loadDeviceChecklistPhoto);
function inspectionApiCanonical(v){return JSON.stringify(v,(_,x)=>x&&typeof x==="object"&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);}
// Versioned entities keep offline records independent; drafts and operator names remain local.
const inspectionDay=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const inspectionObject=v=>v&&typeof v==='object'&&!Array.isArray(v);
function validInspectionEntity(kind,id,d){
 if(typeof id!=='string'||!id||id.length>160||!inspectionObject(d)||JSON.stringify(d).length>200000)return false;
 if(kind==='record')return d.id===id&&typeof d.machineId==='string'&&d.machineId.length<=100&&inspectionDay(d.date)&&d.date<=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei'}).format(new Date())&&typeof d.operator==='string'&&d.operator.trim()&&d.operator.length<=200&&Number.isFinite(Date.parse(d.createdAt))&&Array.isArray(d.items)&&d.items.length>0&&d.items.length<=150&&d.items.every(i=>inspectionObject(i)&&typeof i.taskId==='string'&&typeof i.item==='string'&&['normal','abnormal','na'].includes(i.result)&&(!i.due||inspectionDay(i.due))&&(i.result==='normal'||typeof i.note==='string'&&i.note.trim())&&(!i.photos||Array.isArray(i.photos)&&i.photos.length<=3&&i.photos.every(p=>inspectionObject(p)&&PHOTO_ID.test(p.id||''))));
 if(kind==='setting')return inspectionObject(d.dues)&&Object.entries(d.dues).every(([p,v])=>['weekly','monthly','quarterly','halfyear','yearly'].includes(p)&&(!v||inspectionDay(v)))&&(!d.customCleaningDue||inspectionDay(d.customCleaningDue))&&(d.customCleaningDays===undefined||Number.isInteger(d.customCleaningDays)&&d.customCleaningDays>=1&&d.customCleaningDays<=3660);
 if(kind==='meta'&&id==='baseline')return inspectionDay(d.date);
 if(kind==='meta'&&id==='reminder')return /^([01]\d|2[0-3]):[0-5]\d$/.test(d.time||'')&&[0,1,3].includes(d.lead)&&d.recipient==='簡通延';
 return false;
}
const loadDeviceInspection=async(_req,res)=>{
 try{const {rows}=await pool.query('SELECT kind,id,data,revision::text AS revision FROM inspection_sync_entities ORDER BY kind,id');res.setHeader('Cache-Control','no-store');res.json({inspectionVersion:1,entities:rows});}catch{res.status(500).json({error:'inspection_load_failed'});}
};

app.get('/api/inspection-sync',loadDeviceInspection);
app.get('/api/device-inspection-sync',requireEnrolledDevice,loadDeviceInspection);
const saveInspectionEntity=async(req,res)=>{
 const c=req.body||{};
 if(c.inspectionVersion!==1||!validInspectionEntity(c.kind,c.id,c.data)||(c.expectedRevision!==null&&!/^\d+$/.test(c.expectedRevision||'')))return res.status(400).json({error:'invalid_inspection_entity'});
 if(req.device&&!req.device.can_edit&&c.kind!=='record')return res.status(403).json({error:'device_append_only'});
 if(req.device&&c.kind==='record'){
  const exists=await pool.query('SELECT 1 FROM equipment WHERE id=$1',[c.data.machineId]);
  if(!exists.rowCount&&!['CHECK-軟水','CHECK-發電機','CHECK-移載車'].includes(c.data.machineId))return res.status(400).json({error:'unknown_equipment'});
 }
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  // Serialize writes, including first insert when a row does not yet exist.
  await client.query('LOCK TABLE inspection_sync_entities IN SHARE ROW EXCLUSIVE MODE');
  const {rows}=await client.query('SELECT kind,id,data,revision::text AS revision,created_by FROM inspection_sync_entities WHERE kind=$1 AND id=$2 FOR UPDATE',[c.kind,c.id]);
  const old=rows[0];
  if(req.device&&!req.device.can_edit&&!deviceWriteAllowed(c,old,req.device.id,inspectionApiCanonical)){await client.query('ROLLBACK');return res.status(403).json({error:'device_append_only'});}
  if((old?.revision??null)!==c.expectedRevision){
   await client.query('ROLLBACK');
   // Retrying the same acknowledged data after a network timeout is safe.
   if(old&&inspectionApiCanonical(old.data)===inspectionApiCanonical(c.data))return res.json({ok:true,inspectionVersion:1,entity:old});
   return res.status(409).json({error:'inspection_conflict',entity:old||null});
  }
  const saved=await client.query(`INSERT INTO inspection_sync_entities(kind,id,data,created_by) VALUES($1,$2,$3::jsonb,$4)
   ON CONFLICT(kind,id) DO UPDATE SET data=EXCLUDED.data,revision=inspection_sync_entities.revision+1,updated_at=clock_timestamp()
   RETURNING kind,id,data,revision::text AS revision`,[c.kind,c.id,JSON.stringify(c.data),req.device?.id||null]);
  // Employee inspections also update the map's cleaning date, within this transaction.
  if(c.kind==='record'&&!old){
   const completed=c.data.items.filter(i=>i.cleaning&&i.result==='normal');
   if(completed.length)await client.query(`UPDATE equipment SET cleaning_last_date=$2,updated_at=clock_timestamp()
     WHERE id=$1 AND (cleaning_last_date IS NULL OR cleaning_last_date<$2::date)`,[c.data.machineId,c.data.date]);
  }
  await client.query('COMMIT');res.json({ok:true,inspectionVersion:1,entity:saved.rows[0]});
 }catch{await client.query('ROLLBACK');res.status(500).json({error:'inspection_save_failed'});}finally{client.release();}
};
app.post('/api/inspection-sync',saveInspectionEntity);
app.post('/api/device-inspection-sync',requireEnrolledDevice,saveInspectionEntity);
app.post('/api/editor-inspection-sync',requireEnrolledDevice,requireDeviceEditor,saveInspectionEntity);

// Scoped device access: a QR-enrolled phone receives its own revocable token.
// It never receives API_ACCESS_KEYS or PUSH_ADMIN_TOKEN.
async function requireEnrolledDevice(req,res,next){
 const token=/^Bearer ([a-f0-9]{64})$/i.exec(String(req.headers.authorization||''))?.[1];
 if(!token)return res.status(401).json({error:'device_authorization_required'});
 try{
  const digest=createHash('sha256').update(token.toLowerCase()).digest('hex');
  const {rows}=await pool.query('SELECT id,name,can_edit FROM push_members WHERE device_token_hash=$1 AND active=true LIMIT 1',[digest]);
  if(!rows.length)return res.status(403).json({error:'device_authorization_required'});
  req.device=rows[0];
  res.setHeader('Cache-Control','no-store');
  next();
 }catch{res.status(503).json({error:'device_auth_unavailable'});}
}

function requireDeviceEditor(req,res,next){if(!req.device?.can_edit)return res.status(403).json({error:'device_editor_required'});next();}

const MEMBER_ID=/^[a-zA-Z0-9_-]{8,80}$/;
app.get('/api/push-config',(_req,res)=>res.json({pushVersion:1,enrollmentEditVersion:1,ready:pushReady,publicKey:pushReady?vapidPublicKey:null}));
app.get('/api/push-members',async(_req,res)=>{try{const {rows}=await pool.query('SELECT id,name,active FROM push_members WHERE active=true ORDER BY name');res.json({members:rows});}catch{res.status(500).json({error:'push_members_load_failed'});}});
const pushAdminToken=String(process.env.PUSH_ADMIN_TOKEN||'').trim();
function adminAllowed(req){
 const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
 const provided=Buffer.from(token),expected=Buffer.from(pushAdminToken);
 if(!pushAdminToken||!token||provided.length!==expected.length)return false;
 return timingSafeEqual(provided,expected);
}
function requirePushAdmin(req,res,next){
 if(!pushAdminToken)return res.status(503).json({error:'push_admin_not_configured'});
 if(!adminAllowed(req))return res.status(403).json({error:'admin_authorization_required'});
 next();
}
function makeEditPasswordHash(password){const salt=randomBytes(16).toString('hex');return salt+':'+scryptSync(password,salt,32).toString('hex');}
function checkEditPassword(password,encoded){const [salt,hash]=String(encoded||'').split(':');if(!/^[a-f0-9]{32}$/.test(salt||'')||!/^[a-f0-9]{64}$/.test(hash||''))return false;return timingSafeEqual(scryptSync(password,salt,32),Buffer.from(hash,'hex'));}
app.post('/api/push-enrollments',requirePushAdmin,async(req,res)=>{
 const password=req.body?.editPassword??'';
 if(typeof password!=='string'||password.length>128||(password&&password.trim().length<6))return res.status(400).json({error:'edit_password_length'});
 try{
  const token=randomBytes(32).toString('hex');
  const hash=createHash('sha256').update(token).digest('hex');
  await pool.query('INSERT INTO push_enrollment_tokens(token_hash,expires_at,edit_password_hash) VALUES($1,now()+interval \'10 minutes\',$2)',[hash,password?makeEditPasswordHash(password):null]);
  res.setHeader('Cache-Control','no-store');
  res.json({token,editPasswordEnabled:!!password,expiresInSeconds:600,registrationUrl:'https://bai-qi-laundering.github.io/equipmentmanager/#enroll='+token});
 }catch(e){res.status(500).json({error:'enrollment_create_failed'});}
});
app.post('/api/push-enrollments/redeem',async(req,res)=>{
 const b=req.body||{},sub=b.subscription,password=b.editPassword??'';
 if(typeof password!=='string'||password.length>128)return res.status(400).json({error:'invalid_edit_password'});
 if(!/^[a-f0-9]{64}$/i.test(String(b.token||''))||typeof b.memberName!=='string'||!b.memberName.trim()||b.memberName.trim().length>80||!sub||typeof sub.endpoint!=='string'||!sub.endpoint.startsWith('https://')||typeof sub.keys?.p256dh!=='string'||typeof sub.keys?.auth!=='string')return res.status(400).json({error:'invalid_enrollment'});
 const hash=createHash('sha256').update(String(b.token).toLowerCase()).digest('hex');
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const {rows}=await client.query('SELECT token_hash,edit_password_hash,edit_attempts FROM push_enrollment_tokens WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() FOR UPDATE',[hash]);
  if(!rows.length){await client.query('ROLLBACK');return res.status(410).json({error:'enrollment_expired_or_used'});}
  const invitation=rows[0];let canEdit=false;
  if(password){
   if(invitation.edit_attempts>=5){await client.query('ROLLBACK');return res.status(429).json({error:'edit_password_locked'});}
   if(!checkEditPassword(password,invitation.edit_password_hash)){
    await client.query('UPDATE push_enrollment_tokens SET edit_attempts=edit_attempts+1 WHERE token_hash=$1',[hash]);
    await client.query('COMMIT');return res.status(403).json({error:'edit_password_incorrect'});
   }
   canEdit=true;
  }
  await client.query('UPDATE push_enrollment_tokens SET used_at=now() WHERE token_hash=$1',[hash]);
  const memberId=randomBytes(16).toString('hex');
  const deviceToken=randomBytes(32).toString('hex');
  const deviceTokenHash=createHash('sha256').update(deviceToken).digest('hex');
  await client.query('INSERT INTO push_members(id,name,device_token_hash,can_edit) VALUES($1,$2,$3,$4)',[memberId,b.memberName.trim(),deviceTokenHash,canEdit]);
  await client.query('UPDATE push_members SET active=false WHERE id IN (SELECT member_id FROM push_subscriptions WHERE endpoint=$1)',[sub.endpoint]);
  await client.query('INSERT INTO push_subscriptions(endpoint,member_id,subscription,user_agent) VALUES($1,$2,$3::jsonb,$4) ON CONFLICT(endpoint) DO UPDATE SET member_id=EXCLUDED.member_id,subscription=EXCLUDED.subscription,user_agent=EXCLUDED.user_agent,enabled=true,updated_at=now()',[sub.endpoint,memberId,JSON.stringify(sub),String(req.headers['user-agent']||'').slice(0,500)]);
  await client.query('UPDATE push_enrollment_tokens SET member_id=$2 WHERE token_hash=$1',[hash,memberId]);
  await client.query('COMMIT');
  res.setHeader('Cache-Control','no-store');
  res.json({ok:true,memberId,memberName:b.memberName.trim(),deviceToken,canEdit});
 }catch(e){await client.query('ROLLBACK').catch(()=>{});res.status(500).json({error:'enrollment_save_failed'});}finally{client.release();}
});
app.post('/api/push-subscriptions',(_req,res)=>res.status(410).json({error:'use_one_time_enrollment'}));
app.post('/api/push-test',async(req,res)=>{
 if(!pushReady)return res.status(503).json({error:'push_not_configured'});
 const memberId=String(req.body?.memberId||'');if(!MEMBER_ID.test(memberId))return res.status(400).json({error:'invalid_member'});
 const deviceToken=/^Bearer ([a-f0-9]{64})$/i.exec(String(req.headers.authorization||''))?.[1];
 if(!deviceToken)return res.status(403).json({error:'device_authorization_required'});
 try{
  const check=await pool.query('SELECT 1 FROM push_members WHERE id=$1 AND active=true AND device_token_hash=$2',[memberId,createHash('sha256').update(deviceToken.toLowerCase()).digest('hex')]);
  if(!check.rowCount)return res.status(403).json({error:'device_authorization_required'});
  const {rows}=await pool.query('SELECT endpoint,subscription FROM push_subscriptions WHERE member_id=$1 AND enabled=true',[memberId]);let sent=0;for(const row of rows){try{await webpush.sendNotification(row.subscription,JSON.stringify({title:'百麒設備管理',body:'iPhone 巡檢通知測試成功 🔔',url:'./?inspection=mine',badge:1}),{TTL:300});sent++;}catch(e){if([404,410].includes(e.statusCode))await pool.query('UPDATE push_subscriptions SET enabled=false,updated_at=now() WHERE endpoint=$1',[row.endpoint]);}}res.json({ok:true,sent});}catch{res.status(500).json({error:'push_test_failed'});}
});
app.get('/api/push-assignments',async(_req,res)=>{try{const {rows}=await pool.query(`SELECT a.equipment_id,m.id AS member_id,m.name FROM equipment_assignments a JOIN push_members m ON m.id=a.member_id WHERE m.active=true ORDER BY a.equipment_id,m.name`);res.json({assignments:rows});}catch{res.status(500).json({error:'push_assignments_load_failed'});}});
app.put('/api/push-assignments/:equipmentId',async(req,res)=>{const ids=Array.isArray(req.body?.memberIds)?req.body.memberIds:[];if(ids.some(x=>!MEMBER_ID.test(x)))return res.status(400).json({error:'invalid_assignment'});const client=await pool.connect();try{await client.query('BEGIN');await client.query('DELETE FROM equipment_assignments WHERE equipment_id=$1',[String(req.params.equipmentId)]);for(const id of [...new Set(ids)])await client.query('INSERT INTO equipment_assignments(equipment_id,member_id) VALUES($1,$2)',[String(req.params.equipmentId),id]);await client.query('COMMIT');res.json({ok:true});}catch{await client.query('ROLLBACK');res.status(500).json({error:'assignment_save_failed'});}finally{client.release();}});


const METADATA_PREFIX='FACTORY_EQUIPMENT_METADATA_V1\n';
async function migrateLegacyRepairs(){
 const {rows}=await pool.query('SELECT id,notes FROM equipment WHERE notes LIKE $1',[METADATA_PREFIX+'%']);
 for(const row of rows){let meta;try{meta=JSON.parse(row.notes.slice(METADATA_PREFIX.length));}catch{continue;}
  for(const record of Array.isArray(meta.repairs)?meta.repairs:[]){if(!record||typeof record.id!=='string'||!record.id)continue;
   await pool.query('INSERT INTO equipment_repairs(equipment_id,id,data) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING',[row.id,record.id,JSON.stringify(record)]);
  }
 }
}
const REPAIR_ID=/^[A-Za-z0-9_-]{1,80}$/;
const FAULT_STATUS=['待修','處理中','已修復'];
function taipeiDayNow(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei'}).format(new Date());}
function repairPayloadOk(r,{requireUuid=false}={}){
 if(!r||typeof r!=='object'||Array.isArray(r))return false;
 if(requireUuid?!PHOTO_ID.test(String(r.id||'')):!REPAIR_ID.test(String(r.id||'')))return false;
 if(!inspectionDay(r.date)||r.date>taipeiDayNow())return false;
 if(typeof r.issue!=='string'||!r.issue.trim()||r.issue.length>4000)return false;
 if(![r.parts,r.notes,r.vendor,r.recorder].every(v=>typeof v==='string'&&v.length<=4000))return false;
 if(r.cost!==null&&(!Number.isFinite(r.cost)||r.cost<0))return false;
 if(!Number.isFinite(Date.parse(r.createdAt)))return false;
 if(r.type!==undefined&&r.type!=='故障'&&r.type!=='維修')return false;
 if(r.status!==undefined&&!FAULT_STATUS.includes(r.status))return false;
 if(r.reporter!==undefined&&(typeof r.reporter!=='string'||r.reporter.length>200))return false;
 if(r.updatedAt!==undefined&&!Number.isFinite(Date.parse(r.updatedAt)))return false;
 if(r.photos!==undefined&&(!Array.isArray(r.photos)||r.photos.length>REPAIR_PHOTO_LIMIT||r.photos.some(p=>!p||typeof p!=='object'||Array.isArray(p)||!PHOTO_ID.test(String(p.id||'')))))return false;
 return true;
}
const saveRepair=async(req,res)=>{
 const r=req.body, equipmentId=String(req.params.equipmentId);
 if(!repairPayloadOk(r,{requireUuid:true}))return res.status(400).json({error:'invalid_repair'});
 try{
  const exists=await pool.query('SELECT 1 FROM equipment WHERE id=$1',[equipmentId]);if(!exists.rowCount)return res.status(404).json({error:'equipment_not_found'});
  const stored=repairForStore(r);
  const saved=await pool.query('INSERT INTO equipment_repairs(equipment_id,id,data) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING RETURNING id',[equipmentId,r.id,JSON.stringify(stored)]);
  if(!saved.rowCount){const old=await pool.query('SELECT data FROM equipment_repairs WHERE equipment_id=$1 AND id=$2',[equipmentId,r.id]);if(inspectionApiCanonical(repairForStore(old.rows[0].data))!==inspectionApiCanonical(stored))return res.status(409).json({error:'repair_id_conflict'});}
  res.json({ok:true,id:r.id,repairVersion:1});
 }catch{res.status(500).json({error:'repair_save_failed'});}
};
const updateRepair=async(req,res)=>{
 const equipmentId=String(req.params.equipmentId),id=String(req.params.id),r=req.body;
 if(!repairPayloadOk(r)||r.id!==id)return res.status(400).json({error:'invalid_repair'});
 try{
  const result=await withRepairLock(equipmentId,id,async()=>{
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    const exists=await client.query('SELECT 1 FROM equipment WHERE id=$1',[equipmentId]);
    if(!exists.rowCount){await client.query('ROLLBACK');return {status:404,body:{error:'equipment_not_found'}};}
    const current=await client.query('SELECT data FROM equipment_repairs WHERE equipment_id=$1 AND id=$2 FOR UPDATE',[equipmentId,id]);
    if(!current.rowCount){await client.query('ROLLBACK');return {status:404,body:{error:'repair_not_found'}};}
    const stored=repairForStore(r);
    const prev=current.rows[0].data;
    if(Array.isArray(prev?.photos)&&prev.photos.length)stored.photos=prev.photos;
    if(Array.isArray(prev?.videos)&&prev.videos.length)stored.videos=prev.videos;
    await client.query('UPDATE equipment_repairs SET data=$3::jsonb WHERE equipment_id=$1 AND id=$2',[equipmentId,id,JSON.stringify(stored)]);
    await client.query('COMMIT');
    return {status:200,body:{ok:true,id,repairVersion:1,repair:stored}};
   }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
   finally{client.release();}
  });
  res.status(result.status).json(result.body);
 }catch{res.status(500).json({error:'repair_save_failed'});}
};
const deleteRepair=async(req,res)=>{
 const equipmentId=String(req.params.equipmentId),id=String(req.params.id);
 if(!REPAIR_ID.test(id))return res.status(400).json({error:'invalid_repair'});
 try{
  const result=await withRepairLock(equipmentId,id,async()=>{
   const exists=await pool.query('SELECT 1 FROM equipment WHERE id=$1',[equipmentId]);if(!exists.rowCount)return {status:404,body:{error:'equipment_not_found'}};
   await pool.query('DELETE FROM repair_photos WHERE equipment_id=$1 AND repair_id=$2',[equipmentId,id]);
   await pool.query('DELETE FROM repair_videos WHERE equipment_id=$1 AND repair_id=$2',[equipmentId,id]);
   const removed=await pool.query('DELETE FROM equipment_repairs WHERE equipment_id=$1 AND id=$2 RETURNING id',[equipmentId,id]);
   return {status:200,body:{ok:true,id,deleted:removed.rowCount>0,repairVersion:1}};
  });
  res.status(result.status).json(result.body);
 }catch{res.status(500).json({error:'repair_delete_failed'});}
};
const saveRepairPhotos=async(req,res)=>{
 try{
  const incoming=await readIncomingPhotos(req);
  const body=await attachRepairPhotos(pool,{equipmentId:String(req.params.equipmentId),repairId:String(req.params.repairId),files:incoming.files,by:incoming.by||req.device?.name||''});
  res.json(body);
 }catch(error){
  if(error instanceof PhotoRequestError)return res.status(error.status).json(error.body);
  res.status(500).json({error:'repair_photo_save_failed'});
 }
};
const loadRepairPhoto=async(req,res)=>{
 try{
  const result=await readRepairPhoto(pool,req.params.id,req.params.variant,req.query.access);
  if(!result.bytes)return res.status(result.status).json(result.body);
  res.setHeader('Content-Type','image/jpeg');res.setHeader('Cache-Control','private, max-age=86400');res.setHeader('X-Content-Type-Options','nosniff');
  res.send(result.bytes);
 }catch{res.status(500).json({error:'photo_load_failed'});}
};
const saveRepairVideo=async(req,res)=>{
 try{
  const file=await readIncomingVideo(req);
  res.json(await attachRepairVideo(pool,{equipmentId:req.params.equipmentId,repairId:req.params.repairId,file,by:file.by||req.device?.name||''}));
 }catch(error){
  if(error instanceof PhotoRequestError)return res.status(error.status).json(error.body);
  res.status(500).json({error:'repair_video_save_failed'});
 }
};
const loadRepairVideo=async(req,res)=>{
 try{await sendRepairVideo(pool,req,res);}
 catch{if(res.headersSent)res.destroy();else res.status(500).json({error:'video_load_failed'});}
};
app.post('/api/repairs/:equipmentId',saveRepair);
app.post('/api/editor-repairs/:equipmentId',requireEnrolledDevice,requireDeviceEditor,saveRepair);
app.put('/api/repairs/:equipmentId/:id',updateRepair);
app.put('/api/editor-repairs/:equipmentId/:id',requireEnrolledDevice,requireDeviceEditor,updateRepair);
app.delete('/api/repairs/:equipmentId/:id',deleteRepair);
app.delete('/api/editor-repairs/:equipmentId/:id',requireEnrolledDevice,requireDeviceEditor,deleteRepair);
app.post('/api/repairs/:equipmentId/:repairId/photos',saveRepairPhotos);
app.post('/api/editor-repairs/:equipmentId/:repairId/photos',requireEnrolledDevice,requireDeviceEditor,saveRepairPhotos);
app.post('/api/repairs/:equipmentId/:repairId/videos',saveRepairVideo);
app.post('/api/editor-repairs/:equipmentId/:repairId/videos',requireEnrolledDevice,requireDeviceEditor,saveRepairVideo);
app.get('/api/repair-videos/:id/:variant',loadRepairVideo);
app.get('/api/repair-photos/:id/:variant',loadRepairPhoto);
app.get('/api/device-repair-photos/:id/:variant',requireEnrolledDevice,loadRepairPhoto);

const loadDeviceLayout=async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, type, kind, x, z, rotation_y, status,
              cleaning_last_date, cleaning_cycle_days,
              maintenance_last_date, maintenance_cycle_days, commissioned_date, notes, updated_at::text AS version
       FROM equipment ORDER BY id`
    );
    const repairs=await pool.query('SELECT equipment_id,data FROM equipment_repairs ORDER BY created_at,id');
    const byId=new Map();for(const row of repairs.rows){if(!byId.has(row.equipment_id))byId.set(row.equipment_id,[]);byId.get(row.equipment_id).push(row.data);}
    res.json({ syncVersion:2,repairVersion:1,...(req.device?{canEdit:!!req.device.can_edit}:{}),positions:rows.map(row=>({...row,repairs:byId.get(row.id)||[]})) });
  } catch (error) {
    res.status(500).json({ error: 'layout_load_failed' });
  }
};

// 零件備品：每台設備一份清單；料號（partNo）對應庫存系統的物品編號。
const PART_TEXT={partNo:64,name:100,spec:200,unit:20,supplier:100,location:100,notes:500};
function cleanParts(items){
 if(!Array.isArray(items)||items.length>200)return null;
 const out=[],ids=new Set();
 for(const p of items){
  if(!p||typeof p!=='object'||typeof p.id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(p.id)||ids.has(p.id))return null;
  ids.add(p.id);
  const part={id:p.id};
  for(const [k,max]of Object.entries(PART_TEXT)){const v=p[k]??'';if(typeof v!=='string'||v.length>max)return null;part[k]=v.trim();}
  if(!part.name)return null;
  for(const k of ['qty','stock']){const v=p[k]??null;if(v!==null&&(typeof v!=='number'||!Number.isFinite(v)||v<0||v>1e9))return null;part[k]=v;}
  out.push(part);
 }
 return out;
}
// 庫存系統（Apps Script ?api=stock）：依「使用機器」把零件整份帶到對應設備（inventoryItems，見 inventory-map.mjs），
// 庫存量共用同一個物品編號的數字。手動零件的料號＝物品編號時也帶入 inventoryStock。
// 網址只放 NAS 的 inventory.env，不進 GitHub。取得失敗時沿用上一次成功的資料，不影響零件清單讀取。
const inventoryUrl=String(process.env.INVENTORY_STOCK_URL||'').trim();
const INVENTORY_TTL_MS=60_000,INVENTORY_TIMEOUT_MS=15_000;
let inventoryCache={items:null,byEquipment:null,fetchedAt:0,ok:false},inventoryPending=null;
const invText=(v,max)=>String(v??'').trim().slice(0,max);
async function fetchInventory(){
 const r=await fetch(inventoryUrl,{redirect:'follow',signal:AbortSignal.timeout(INVENTORY_TIMEOUT_MS)});
 if(!r.ok)throw Error('HTTP '+r.status);
 const d=await r.json();
 if(d?.ok!==true||d.inventoryVersion!==1||!d.items||typeof d.items!=='object')throw Error('bad_inventory');
 const items=new Map(),byEquipment=new Map();
 for(const [key,v]of Object.entries(d.items)){
  const n=Number(v?.remaining),code=invText(v?.code||key,64);
  if(!code||!Number.isFinite(n))continue;
  const safe=Number(v?.safeQty);
  const part={partNo:code,name:invText(v?.name,100)||code,inventoryStock:n,location:invText(v?.location,100),safeQty:v?.safeQty!=null&&Number.isFinite(safe)?safe:null,machine:invText(v?.machine,100)};
  items.set(code.toLowerCase(),part);
  for(const id of equipmentForMachine(part.machine)){if(!byEquipment.has(id))byEquipment.set(id,[]);byEquipment.get(id).push(part);}
 }
 const order=new Intl.Collator('zh-TW',{numeric:true});
 for(const list of byEquipment.values())list.sort((a,b)=>order.compare(a.partNo,b.partNo));
 return {items,byEquipment};
}
function refreshInventory(){
 inventoryPending??=fetchInventory()
  .then(({items,byEquipment})=>{inventoryCache={items,byEquipment,fetchedAt:Date.now(),ok:true};})
  .catch(e=>{console.warn('inventory fetch failed:',String(e?.message||e));inventoryCache={...inventoryCache,fetchedAt:Date.now(),ok:false};})
  .finally(()=>{inventoryPending=null;});
 return inventoryPending;
}
async function inventoryStock(){
 if(!inventoryUrl)return null;
 if(Date.now()-inventoryCache.fetchedAt>=INVENTORY_TTL_MS){const p=refreshInventory();if(!inventoryCache.items)await p;}
 return inventoryCache;
}
function withInventory(items,inv){
 if(!inv?.items||!Array.isArray(items))return items;
 return items.map(p=>{const k=String(p?.partNo||'').trim().toLowerCase();return k&&inv.items.has(k)?{...p,inventoryStock:inv.items.get(k).inventoryStock}:p;});
}
const loadParts=async(_req,res)=>{
 try{const {rows}=await pool.query('SELECT equipment_id,items,revision FROM equipment_parts ORDER BY equipment_id');
  const inv=await inventoryStock(),parts={};
  for(const r of rows)parts[r.equipment_id]={items:withInventory(r.items,inv),revision:Number(r.revision)};
  if(inv?.byEquipment)for(const [id,list]of inv.byEquipment){parts[id]??={items:[],revision:0};parts[id].inventoryItems=list;}
  res.json({partsVersion:1,parts,inventory:inv?{linked:!!inv.items,ok:inv.ok,fetchedAt:inv.fetchedAt?new Date(inv.fetchedAt).toISOString():null}:null});
 }catch{res.status(500).json({error:'parts_load_failed'});}
};
const saveParts=async(req,res)=>{
 const equipmentId=String(req.params.equipmentId),body=req.body||{},items=cleanParts(body.items),expected=body.expectedRevision;
 if(!items||!Number.isInteger(expected)||expected<0)return res.status(400).json({error:'invalid_parts'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const exists=await client.query('SELECT 1 FROM equipment WHERE id=$1',[equipmentId]);
  if(!exists.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'equipment_not_found'});}
  const old=await client.query('SELECT items,revision FROM equipment_parts WHERE equipment_id=$1 FOR UPDATE',[equipmentId]);
  const current=old.rowCount?Number(old.rows[0].revision):0;
  if(current!==expected){await client.query('ROLLBACK');return res.status(409).json({error:'parts_conflict',revision:current,items:old.rows[0]?.items||[]});}
  await client.query(`INSERT INTO equipment_parts(equipment_id,items,revision,updated_at) VALUES($1,$2::jsonb,$3,now())
   ON CONFLICT(equipment_id) DO UPDATE SET items=EXCLUDED.items,revision=EXCLUDED.revision,updated_at=now()`,[equipmentId,JSON.stringify(items),current+1]);
  await client.query('COMMIT');
  res.json({ok:true,revision:current+1,items});
 }catch{await client.query('ROLLBACK').catch(()=>{});res.status(500).json({error:'parts_save_failed'});}
 finally{client.release();}
};
app.get('/api/parts',loadParts);
app.get('/api/device-parts',requireEnrolledDevice,loadParts);
app.put('/api/parts/:equipmentId',saveParts);
app.put('/api/editor-parts/:equipmentId',requireEnrolledDevice,requireDeviceEditor,saveParts);

app.get('/api/layout',loadDeviceLayout);
app.get('/api/device-layout',requireEnrolledDevice,loadDeviceLayout);
const saveLayout=async (req, res) => {
  if(req.body?.syncVersion!==2)return res.status(428).json({error:'sync_upgrade_required'});
  const positions = Array.isArray(req.body?.positions) ? req.body.positions : null;
  if (!positions) return res.status(400).json({ error: 'positions must be an array' });
  const expected=req.body.expectedVersions;
  if(!expected||positions.some(p=>!p?.id||!Number.isFinite(p.x)||!Number.isFinite(p.z)||!Object.hasOwn(expected,String(p.id))||(expected[String(p.id)]!==null&&typeof expected[String(p.id)]!=='string'))||new Set(positions.map(p=>String(p.id))).size!==positions.length)
    return res.status(400).json({error:'invalid_versioned_positions'});
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE equipment IN SHARE ROW EXCLUSIVE MODE');
    for(const item of positions){
      const {rows}=await client.query('SELECT updated_at::text AS version FROM equipment WHERE id=$1 FOR UPDATE',[String(item.id)]);
      if((rows[0]?.version??null)!==expected[String(item.id)]){
        await client.query('ROLLBACK');
        return res.status(409).json({error:'layout_conflict',id:String(item.id)});
      }
    }
    const versions={};
    for (const item of positions) {
      if (!item?.id || typeof item.x !== 'number' || typeof item.z !== 'number') continue;
      const {rows}=await client.query(
        `INSERT INTO equipment
          (id,name,type,kind,x,z,rotation_y,status,cleaning_last_date,cleaning_cycle_days,maintenance_last_date,maintenance_cycle_days,notes,commissioned_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (id) DO UPDATE SET
           name=EXCLUDED.name,type=EXCLUDED.type,kind=EXCLUDED.kind,
           x=EXCLUDED.x,z=EXCLUDED.z,rotation_y=EXCLUDED.rotation_y,
           status=EXCLUDED.status,cleaning_last_date=EXCLUDED.cleaning_last_date,
           cleaning_cycle_days=EXCLUDED.cleaning_cycle_days,
           maintenance_last_date=EXCLUDED.maintenance_last_date,
           maintenance_cycle_days=EXCLUDED.maintenance_cycle_days,
           commissioned_date=EXCLUDED.commissioned_date,notes=EXCLUDED.notes,updated_at=clock_timestamp() RETURNING id,updated_at::text AS version`,
        [
          String(item.id),String(item.name||''),String(item.type||''),String(item.kind||''),
          item.x,item.z,typeof item.rotationY==='number'?item.rotationY:0,
          String(item.status||'正常'),item.cleaningLastDate||null,Number(item.cleaningCycleDays||30),
          item.maintenanceLastDate||null,Number(item.maintenanceCycleDays||180),String(item.notes||''),item.commissionedDate||null
        ]
      );
      versions[String(item.id)]=rows[0].version;
    }
    await client.query('COMMIT');
    res.json({ ok:true,count:positions.length,versions });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ error:'layout_save_failed' });
  } finally { client.release(); }
};
app.put('/api/layout',saveLayout);
app.put('/api/editor-layout',requireEnrolledDevice,requireDeviceEditor,saveLayout);
export const ready=ensureSchema().then(async()=>{
  await migrateLegacyRepairs();
  reminderWorker=startReminderWorker({pool,webpush,enabled:pushReady&&process.env.INSPECTION_PUSH_ENABLED==='true'});
  if(process.env.NODE_ENV!=='test')app.listen(port,'0.0.0.0',()=>console.log(`equipment-manager-api listening on :${port}`));
}).catch(error=>{
  console.error('Database schema initialization failed',error);
  if(process.env.NODE_ENV==='test')throw error;
  process.exit(1);
});
export {app,pool,migrateLegacyRepairs};

