import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import sharp from 'sharp';
import {normalizeRepairPhoto,sniffImage,REPAIR_PHOTO_MAX_EDGE} from '../repair-photos.mjs';
import {parseFaultText} from '../line-fault-match.mjs';

const machines=[
 {id:'N5-01',name:'N5'},
 {id:'VERT-01',name:'直式洗衣機 #8'},
 {id:'VERT-02',name:'直式洗衣機 #7'},
 {id:'WASH-EXTRA-01',name:'洗衣機'}
];

test('orientation is applied and the long side is capped at 2000 JPEG pixels',async()=>{
 const sideways=await sharp({create:{width:20,height:8,channels:3,background:'#224466'}}).jpeg().withMetadata({orientation:6}).toBuffer();
 const turned=await normalizeRepairPhoto(sideways);
 assert.equal(turned.width,8);assert.equal(turned.height,20);
 assert.equal(sniffImage(turned.image),'jpeg');
 const meta=await sharp(turned.image).metadata();
 assert.equal(meta.orientation,undefined);
 const wide=await sharp({create:{width:3000,height:1000,channels:3,background:'#886644'}}).jpeg().toBuffer();
 const scaled=await normalizeRepairPhoto(wide);
 assert.equal(Math.max(scaled.width,scaled.height),REPAIR_PHOTO_MAX_EDGE);
 assert.equal(scaled.width,2000);assert.equal(scaled.height,667);
 assert.ok(scaled.thumbnail.length<scaled.image.length);
});

test('PNG and HEIC become JPEG and keep a sensible size',async()=>{
 const png=await sharp({create:{width:32,height:16,channels:4,background:{r:10,g:20,b:30,alpha:0.5}}}).png().toBuffer();
 assert.equal(sniffImage(png),'png');
 const fromPng=await normalizeRepairPhoto(png);
 assert.equal(sniffImage(fromPng.image),'jpeg');
 assert.equal(fromPng.width,32);
 const heic=await readFile(new URL('./fixtures/sample.heic',import.meta.url));
 assert.equal(sniffImage(heic),'heif');
 const fromHeic=await normalizeRepairPhoto(heic);
 assert.equal(sniffImage(fromHeic.image),'jpeg');
 assert.ok(Math.max(fromHeic.width,fromHeic.height)<=REPAIR_PHOTO_MAX_EDGE);
 assert.ok(fromHeic.width>0&&fromHeic.height>0);
});

test('LINE fault text prefers the numbered machine and keeps every photo decision separate from wording',()=>{
 const n5=parseFaultText('故障 N5 摺疊有問題',machines,'2026-12-15');
 assert.equal(n5.machine.id,'N5-01');assert.equal(n5.issue,'摺疊有問題');assert.equal(n5.date,'2026-12-15');
 const numbered=parseFaultText('故障 12/10 洗衣機 NEO-100 #8 不脱水',machines,'2026-12-15');
 assert.equal(numbered.machine.id,'VERT-01');assert.equal(numbered.date,'2026-12-10');assert.match(numbered.issue,/不脱水/);
 const future=parseFaultText('故障 12/20 洗衣機 不轉',machines,'2026-12-15');
 assert.equal(future.machine.id,'WASH-EXTRA-01');assert.equal(future.date,'2025-12-20');
 const ambiguous=parseFaultText('故障 直式洗衣機 異音',machines,'2026-12-15');
 assert.equal(ambiguous.status,'ambiguous');
 assert.equal(ambiguous.options.length>=2,true);
});
