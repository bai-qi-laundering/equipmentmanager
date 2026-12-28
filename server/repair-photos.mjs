import sharp from 'sharp';
import Busboy from 'busboy';
import convert from 'heic-convert';
import {randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';

// One original may be a full iPhone/LINE photo. Stored bytes are recompressed JPEGs.
export const REPAIR_PHOTO_MAX_BYTES=25*1024*1024;
export const REPAIR_PHOTO_BATCH=8;
export const REPAIR_PHOTO_REQUEST_MAX=REPAIR_PHOTO_MAX_BYTES*REPAIR_PHOTO_BATCH+1024*1024;
export const REPAIR_PHOTO_MAX_EDGE=2000;
export const REPAIR_PHOTO_THUMB_EDGE=480;
export const REPAIR_PHOTO_JPEG_QUALITY=80;
export const REPAIR_PHOTO_LIMIT=30;
// Videos are stored as sent (no transcoding on the NAS). 50 MiB is also the LINE bot's transfer limit.
export const REPAIR_VIDEO_MAX_BYTES=50*1024*1024;
export const REPAIR_VIDEO_LIMIT=5;
const VIDEO_CHUNK=1024*1024;
const THUMB_QUALITY=70;
const PHOTO_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SOURCE_KEY=/^[A-Za-z0-9_.:-]{1,120}$/;
const HEIF_BRANDS=new Set(['heic','heix','hevc','hevx','heim','heis','mif1','msf1','heif']);
const chains=new Map();

export class PhotoRequestError extends Error{
 constructor(status,error,extra){super(error);this.status=status;this.body={error,...extra};}
}

export function repairPhotoPublicBase(){
 return String(process.env.PUBLIC_BASE_URL||'https://fileserver.tailbb066f.ts.net:8443').replace(/\/$/,'');
}

export function sniffImage(buffer){
 if(!Buffer.isBuffer(buffer)||buffer.length<12)return null;
 if(buffer[0]===0xff&&buffer[1]===0xd8&&buffer[2]===0xff)return 'jpeg';
 if(buffer[0]===0x89&&buffer.toString('ascii',1,4)==='PNG')return 'png';
 if(buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP')return 'webp';
 if(buffer.toString('ascii',4,8)==='ftyp'&&HEIF_BRANDS.has(buffer.toString('ascii',8,12).toLowerCase()))return 'heif';
 return null;
}

// Longest side 2000px, JPEG 80, EXIF removed. rotate() applies the orientation tag first.
export async function normalizeRepairPhoto(buffer){
 let input=buffer;
 if(sniffImage(buffer)==='heif')input=Buffer.from(await convert({buffer,format:'JPEG',quality:0.92}));
 const full=await sharp(input,{failOn:'none',limitInputPixels:120_000_000,animated:false}).rotate().resize({
  width:REPAIR_PHOTO_MAX_EDGE,height:REPAIR_PHOTO_MAX_EDGE,fit:'inside',withoutEnlargement:true
 }).flatten({background:'#ffffff'}).jpeg({quality:REPAIR_PHOTO_JPEG_QUALITY,mozjpeg:true}).toBuffer({resolveWithObject:true});
 const thumb=await sharp(full.data).resize({
  width:REPAIR_PHOTO_THUMB_EDGE,height:REPAIR_PHOTO_THUMB_EDGE,fit:'inside',withoutEnlargement:true
 }).jpeg({quality:THUMB_QUALITY,mozjpeg:true}).toBuffer({resolveWithObject:true});
 return {image:full.data,thumbnail:thumb.data,width:full.info.width,height:full.info.height};
}

export function repairForStore(record){
 if(!record||typeof record!=='object'||Array.isArray(record))return record;
 const copy={...record};
 delete copy.photos;
 delete copy.videos;
 return copy;
}

export function withRepairLock(equipmentId,repairId,fn){
 const key=String(equipmentId)+'\0'+String(repairId);
 const prev=chains.get(key)||Promise.resolve();
 const run=prev.catch(()=>{}).then(fn);
 const tracked=run.finally(()=>{if(chains.get(key)===tracked)chains.delete(key);});
 chains.set(key,tracked);
 return tracked;
}

function photoView(row){
 const id=String(row.id),base=repairPhotoPublicBase(),access=row.access_token;
 return {
  id,
  url:`${base}/api/repair-photos/${id}/image?access=${access}`,
  thumbnailUrl:`${base}/api/repair-photos/${id}/thumbnail?access=${access}`,
  createdAt:new Date(row.created_at).toISOString(),
  by:row.by_name||''
 };
}

function cleanBy(value){
 const text=String(value||'');
 try{return decodeURIComponent(text).trim().slice(0,200);}catch{return text.trim().slice(0,200);}
}

function readLimited(req,limit,error='photo_too_large'){
 return new Promise((resolve,reject)=>{
  const chunks=[];let total=0,settled=false;
  const fail=error=>{if(!settled){settled=true;reject(error);}};
  req.on('data',chunk=>{
   total+=chunk.length;
   if(total>limit){fail(new PhotoRequestError(413,error,{limitBytes:limit}));req.destroy();}
   else chunks.push(chunk);
  });
  req.on('end',()=>{if(!settled){settled=true;resolve(Buffer.concat(chunks));}});
  req.on('error',error=>{if(!settled)fail(error);});
 });
}

function header(req,name){const value=req.headers[name];return Array.isArray(value)?value[0]||'':String(value||'');}

export function readIncomingPhotos(req){
 const declared=Number(req.headers['content-length']||0);
 const type=String(req.headers['content-type']||'');
 if(type.startsWith('multipart/form-data')){
  if(declared>REPAIR_PHOTO_REQUEST_MAX)return Promise.reject(new PhotoRequestError(413,'photo_too_large',{limitBytes:REPAIR_PHOTO_MAX_BYTES,requestBytes:REPAIR_PHOTO_REQUEST_MAX}));
  return new Promise((resolve,reject)=>{
   const files=[],ids=[],keys=[];let by=header(req,'x-photo-by'),tooBig=false,tooMany=false;
   const busboy=Busboy({headers:req.headers,limits:{files:REPAIR_PHOTO_BATCH,fileSize:REPAIR_PHOTO_MAX_BYTES,fields:24,fieldSize:2000}});
   busboy.on('field',(name,value)=>{
    if(name==='by')by=value;
    else if(name==='id')ids.push(value);
    else if(name==='sourceKey')keys.push(value);
   });
   busboy.on('file',(name,stream)=>{
    if(name!=='file'&&name!=='photos'){stream.resume();return;}
    const chunks=[];let size=0;
    stream.on('data',chunk=>{size+=chunk.length;if(size<=REPAIR_PHOTO_MAX_BYTES)chunks.push(chunk);});
    stream.on('limit',()=>{tooBig=true;});
    stream.on('end',()=>{if(!tooBig)files.push(Buffer.concat(chunks));});
   });
   busboy.on('filesLimit',()=>{tooMany=true;});
   busboy.on('error',reject);
   busboy.on('finish',()=>{
    if(tooBig)return reject(new PhotoRequestError(413,'photo_too_large',{limitBytes:REPAIR_PHOTO_MAX_BYTES}));
    if(tooMany||files.length>REPAIR_PHOTO_BATCH)return reject(new PhotoRequestError(400,'too_many_photos',{limit:REPAIR_PHOTO_BATCH}));
    resolve({by:cleanBy(by),files:files.map((buffer,index)=>({
     buffer,
     id:ids[index]||(files.length===1?ids[0]||header(req,'x-photo-id'):''),
     sourceKey:keys[index]||(files.length===1?keys[0]||header(req,'x-photo-source'):'')
    }))});
   });
   req.pipe(busboy);
  });
 }
 if(declared>REPAIR_PHOTO_MAX_BYTES)return Promise.reject(new PhotoRequestError(413,'photo_too_large',{limitBytes:REPAIR_PHOTO_MAX_BYTES}));
 return readLimited(req,REPAIR_PHOTO_MAX_BYTES).then(buffer=>({
  by:cleanBy(header(req,'x-photo-by')),
  files:[{buffer,id:header(req,'x-photo-id'),sourceKey:header(req,'x-photo-source')}]
 }));
}

async function insertPrepared(pool,equipmentId,repairId,prepared,byName){
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const equipment=await client.query('SELECT 1 FROM equipment WHERE id=$1',[equipmentId]);
  if(!equipment.rowCount)throw new PhotoRequestError(404,'equipment_not_found');
  const current=await client.query('SELECT data FROM equipment_repairs WHERE equipment_id=$1 AND id=$2 FOR UPDATE',[equipmentId,repairId]);
  if(!current.rowCount)throw new PhotoRequestError(404,'repair_not_found');
  const data=current.rows[0].data&&typeof current.rows[0].data==='object'?current.rows[0].data:{};
  const photos=Array.isArray(data.photos)?data.photos.slice():[];
  const added=[];
  for(const photo of prepared){
   const byKey=photo.sourceKey?await client.query(
    `SELECT id,equipment_id,repair_id,access_token,by_name,created_at FROM repair_photos
     WHERE equipment_id=$1 AND repair_id=$2 AND source_key=$3 LIMIT 1`,
    [equipmentId,repairId,photo.sourceKey]
   ):{rows:[]};
   const existing=byKey.rows[0]?byKey:await client.query(
    'SELECT id,equipment_id,repair_id,access_token,by_name,created_at FROM repair_photos WHERE id=$1',[photo.id]
   );
   const row=existing.rows[0];
   if(row){
    if(row.equipment_id!==equipmentId||row.repair_id!==repairId)throw new PhotoRequestError(409,'photo_id_conflict');
    const view=photoView(row);
    if(!photos.some(item=>item&&item.id===view.id))photos.push(view);
    continue;
   }
   if(photos.length>=REPAIR_PHOTO_LIMIT)throw new PhotoRequestError(409,'repair_photo_limit',{limit:REPAIR_PHOTO_LIMIT});
   const access=randomBytes(32).toString('hex');
   const inserted=await client.query(
    `INSERT INTO repair_photos(id,equipment_id,repair_id,access_token,source_key,by_name,width,height,image,thumbnail)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING id,access_token,by_name,created_at`,
    [photo.id,equipmentId,repairId,access,photo.sourceKey,byName,photo.width,photo.height,photo.image,photo.thumbnail]
   );
   const view=photoView(inserted.rows[0]);
   photos.push(view);
   added.push(view);
  }
  const next={...data};
  if(photos.length)next.photos=photos;else delete next.photos;
  await client.query('UPDATE equipment_repairs SET data=$3::jsonb WHERE equipment_id=$1 AND id=$2',[equipmentId,repairId,JSON.stringify(next)]);
  await client.query('COMMIT');
  return {ok:true,repairPhotoVersion:1,photos,added};
 }catch(error){
  await client.query('ROLLBACK').catch(()=>{});
  if(error instanceof PhotoRequestError)throw error;
  throw new PhotoRequestError(500,'repair_photo_save_failed');
 }finally{client.release();}
}

export async function attachRepairPhotos(pool,{equipmentId,repairId,files,by}){
 if(!Array.isArray(files)||!files.length)throw new PhotoRequestError(400,'invalid_photo');
 if(files.length>REPAIR_PHOTO_BATCH)throw new PhotoRequestError(400,'too_many_photos',{limit:REPAIR_PHOTO_BATCH});
 const prepared=[];
 for(const file of files){
  const buffer=Buffer.isBuffer(file.buffer)?file.buffer:Buffer.from(file.buffer||[]);
  if(buffer.length>REPAIR_PHOTO_MAX_BYTES)throw new PhotoRequestError(413,'photo_too_large',{limitBytes:REPAIR_PHOTO_MAX_BYTES});
  if(!sniffImage(buffer))throw new PhotoRequestError(400,'invalid_photo');
  const id=file.id?String(file.id).toLowerCase():randomUUID();
  if(!PHOTO_ID.test(id))throw new PhotoRequestError(400,'invalid_photo');
  const sourceKey=file.sourceKey?String(file.sourceKey):null;
  if(sourceKey&&!SOURCE_KEY.test(sourceKey))throw new PhotoRequestError(400,'invalid_photo');
  let normalized;
  try{normalized=await normalizeRepairPhoto(buffer);}catch{throw new PhotoRequestError(400,'invalid_photo');}
  prepared.push({id,sourceKey,...normalized});
 }
 return withRepairLock(equipmentId,repairId,()=>insertPrepared(pool,String(equipmentId),String(repairId),prepared,cleanBy(by)));
}

function accessMatches(provided,expected){
 const left=Buffer.from(String(provided||'').toLowerCase()),right=Buffer.from(String(expected||'').toLowerCase());
 return left.length===right.length&&left.length===64&&timingSafeEqual(left,right);
}

export async function readRepairPhoto(pool,id,variant,access){
 if(!PHOTO_ID.test(String(id||''))||(variant!=='image'&&variant!=='thumbnail'))return {status:400,body:{error:'invalid_photo_request'}};
 const column=variant==='thumbnail'?'thumbnail':'image';
 const {rows}=await pool.query(`SELECT ${column} AS bytes, access_token FROM repair_photos WHERE id=$1`,[id]);
 if(!rows.length)return {status:404,body:{error:'photo_not_found'}};
 if(access&&!accessMatches(access,rows[0].access_token))return {status:404,body:{error:'photo_not_found'}};
 return {status:200,bytes:rows[0].bytes};
}

// ---- Repair videos ----
// Walk the top-level MP4/MOV boxes. A cut-off download has an incomplete mdat or no moov, and would never play.
export function sniffVideo(buffer){
 if(!Buffer.isBuffer(buffer)||buffer.length<16||buffer.toString('ascii',4,8)!=='ftyp')return null;
 const brand=buffer.toString('ascii',8,12).toLowerCase();
 if(HEIF_BRANDS.has(brand)||brand==='avif'||brand.startsWith('m4a'))return null;
 const seen=new Set();
 for(let at=0;at+8<=buffer.length;){
  let size=buffer.readUInt32BE(at),head=8;const type=buffer.toString('ascii',at+4,at+8);
  if(size===1){if(at+16>buffer.length)break;size=Number(buffer.readBigUInt64BE(at+8));head=16;}
  else if(size===0)size=buffer.length-at;
  if(size<head||at+size>buffer.length)break;
  seen.add(type);at+=size;
 }
 if(!seen.has('moov')||!(seen.has('mdat')||seen.has('moof')))return null;
 return brand.startsWith('qt')?'video/quicktime':brand.startsWith('3g')?'video/3gpp':'video/mp4';
}

function videoView(row){
 const id=String(row.id),base=repairPhotoPublicBase(),access=row.access_token;
 return {
  id,
  url:`${base}/api/repair-videos/${id}/video?access=${access}`,
  watchUrl:`${base}/api/repair-videos/${id}/watch?access=${access}`,
  type:row.content_type,
  size:Number(row.size),
  createdAt:new Date(row.created_at).toISOString(),
  by:row.by_name||''
 };
}

export async function readIncomingVideo(req){
 if(Number(req.headers['content-length']||0)>REPAIR_VIDEO_MAX_BYTES)throw new PhotoRequestError(413,'video_too_large',{limitBytes:REPAIR_VIDEO_MAX_BYTES});
 const buffer=await readLimited(req,REPAIR_VIDEO_MAX_BYTES,'video_too_large');
 return {buffer,id:header(req,'x-photo-id'),sourceKey:header(req,'x-photo-source'),by:cleanBy(header(req,'x-photo-by'))};
}

export async function attachRepairVideo(pool,{equipmentId,repairId,file,by}){
 const type=sniffVideo(file.buffer);
 if(!type)throw new PhotoRequestError(400,'invalid_video');
 const id=file.id?String(file.id).toLowerCase():randomUUID(),sourceKey=file.sourceKey?String(file.sourceKey):null;
 if(!PHOTO_ID.test(id)||(sourceKey&&!SOURCE_KEY.test(sourceKey)))throw new PhotoRequestError(400,'invalid_video');
 equipmentId=String(equipmentId);repairId=String(repairId);
 return withRepairLock(equipmentId,repairId,async()=>{
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const current=await client.query('SELECT data FROM equipment_repairs WHERE equipment_id=$1 AND id=$2 FOR UPDATE',[equipmentId,repairId]);
   if(!current.rowCount)throw new PhotoRequestError(404,'repair_not_found');
   const data=current.rows[0].data&&typeof current.rows[0].data==='object'?current.rows[0].data:{};
   const videos=Array.isArray(data.videos)?data.videos.slice():[],added=[];
   const fields='id,equipment_id,repair_id,access_token,by_name,content_type,size,created_at';
   let row=sourceKey?(await client.query(`SELECT ${fields} FROM repair_videos WHERE equipment_id=$1 AND repair_id=$2 AND source_key=$3`,[equipmentId,repairId,sourceKey])).rows[0]:null;
   row=row||(await client.query(`SELECT ${fields} FROM repair_videos WHERE id=$1`,[id])).rows[0];
   if(row&&(row.equipment_id!==equipmentId||row.repair_id!==repairId))throw new PhotoRequestError(409,'video_id_conflict');
   if(!row){
    if(videos.length>=REPAIR_VIDEO_LIMIT)throw new PhotoRequestError(409,'repair_video_limit',{limit:REPAIR_VIDEO_LIMIT});
    row=(await client.query(
     `INSERT INTO repair_videos(id,equipment_id,repair_id,access_token,source_key,by_name,content_type,size,video)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${fields}`,
     [id,equipmentId,repairId,randomBytes(32).toString('hex'),sourceKey,cleanBy(by),type,file.buffer.length,file.buffer]
    )).rows[0];
    added.push(videoView(row));
   }
   const view=videoView(row);
   if(!videos.some(item=>item&&item.id===view.id))videos.push(view);
   await client.query('UPDATE equipment_repairs SET data=$3::jsonb WHERE equipment_id=$1 AND id=$2',[equipmentId,repairId,JSON.stringify({...data,videos})]);
   await client.query('COMMIT');
   return {ok:true,repairVideoVersion:1,videos,added};
  }catch(error){
   await client.query('ROLLBACK').catch(()=>{});
   if(error instanceof PhotoRequestError)throw error;
   throw new PhotoRequestError(500,'repair_video_save_failed');
  }finally{client.release();}
 });
}

// One byte range. Returns null for "send everything", false for an unsatisfiable range.
export function parseByteRange(value,size){
 const match=/^bytes=(\d*)-(\d*)$/.exec(String(value||'').trim());
 if(!match||(!match[1]&&!match[2]))return null;
 let start,end;
 if(!match[1]){const tail=Number(match[2]);if(!tail)return false;start=Math.max(0,size-tail);end=size-1;}
 else{start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),size-1):size-1;if(match[2]&&Number(match[2])<start)return null;}
 return start>=size?false:{start,end};
}

function watchPage(id,access){
 return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><title>設備影片</title><style>html,body{margin:0;min-height:100%;background:#071421;color:#e2e8f0;font:16px system-ui,sans-serif}body{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh}video{display:block;width:100%;max-height:86vh;background:#000}p{margin:12px;text-align:center}</style></head><body><video controls playsinline preload="metadata" src="video?access=${access}"></video><p>百麒設備影片</p></body></html>`;
}

export async function sendRepairVideo(pool,req,res){
 const {id,variant}=req.params,access=String(req.query.access||'');
 if(!PHOTO_ID.test(String(id||''))||(variant!=='video'&&variant!=='watch'))return res.status(400).json({error:'invalid_video_request'});
 const row=(await pool.query('SELECT access_token,content_type,size FROM repair_videos WHERE id=$1',[id])).rows[0];
 if(!row||!accessMatches(access,row.access_token))return res.status(404).json({error:'video_not_found'});
 res.setHeader('X-Content-Type-Options','nosniff');
 if(variant==='watch'){res.setHeader('Cache-Control','no-store');return res.type('html').send(watchPage(id,row.access_token));}
 const size=Number(row.size),range=parseByteRange(req.headers.range,size);
 res.setHeader('Accept-Ranges','bytes');res.setHeader('Cache-Control','private, max-age=86400');
 if(range===false){res.setHeader('Content-Range','bytes */'+size);return res.status(416).end();}
 const start=range?range.start:0,end=range?range.end:size-1;
 res.status(range?206:200);res.setHeader('Content-Type',row.content_type);res.setHeader('Content-Length',String(end-start+1));
 if(range)res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`);
 // Read 1 MiB at a time so one viewer never holds a whole video in memory.
 for(let at=start;at<=end&&!res.destroyed;at+=VIDEO_CHUNK){
  const length=Math.min(VIDEO_CHUNK,end-at+1);
  const part=(await pool.query('SELECT substring(video FROM $2::int FOR $3::int) AS bytes FROM repair_videos WHERE id=$1',[id,at+1,length])).rows[0];
  if(!part||part.bytes.length!==length)return res.destroy();
  if(!res.write(part.bytes))await new Promise(resolve=>{
   const done=()=>{res.off('drain',done);res.off('close',done);resolve();};
   res.on('drain',done);res.on('close',done);
  });
 }
 if(!res.destroyed)res.end();
}
