import {test,mock,after} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';import {once} from 'node:events';
import vm from 'node:vm';import {JSDOM} from 'jsdom';import {IDBFactory} from 'fake-indexeddb';
const db=new PGlite();await db.exec(await readFile(new URL('../../db/init.sql',import.meta.url),'utf8'));
const query=async(s,a)=>{const r=await db.query(s,a);return {...r,rowCount:r.rows.length||r.affectedRows||0};};
class Pool{query=query;async connect(){return {query,release(){}};}}
mock.module('pg',{defaultExport:{Pool}});process.env.NODE_ENV='test';process.env.PUSH_ADMIN_TOKEN='a'.repeat(64);
const {app,ready}=await import('../server.js');await ready;const api=app.listen(0,'127.0.0.1');await once(api,'listening');const base='http://127.0.0.1:'+api.address().port;
after(async()=>{await new Promise(r=>api.close(r));await db.close();});
// 真的網頁程式接真的伺服器程式與資料庫，按真的「儲存」。
await query('INSERT INTO push_members(id,name,device_token_hash,can_edit)VALUES($1,$2,$3,true)',['m','m',createHash('sha256').update('b'.repeat(64)).digest('hex')]);
const html=await readFile(new URL('../../index.html',import.meta.url),'utf8'),rules=await readFile(new URL('../inspection-rules.mjs',import.meta.url),'utf8');
async function page(storage={},seed=false,qr=false){
 const dom=new JSDOM(html,{url:'https://bai-qi-laundering.github.io/equipmentmanager/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 Object.assign(w,{Headers,AbortController,TextEncoder,structuredClone});w.indexedDB=new IDBFactory();w.IntersectionObserver=class{observe(){}unobserve(){}disconnect(){}};
 w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','')};w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open')};
 w.matchMedia=()=>({matches:false,addEventListener(){}});w.setInterval=()=>0;w.setTimeout=()=>0;
 if(qr)w.localStorage.setItem('baiqiPushMemberV2',JSON.stringify({id:'m',name:'m',deviceToken:'b'.repeat(64),canEdit:true}));else w.localStorage.setItem('equipment_api_access_v1','a'.repeat(64));
 for(const[k,v]of Object.entries(storage))w.localStorage.setItem(k,v);
 w.confirms=[];w.answer=true;w.confirm=t=>{w.confirms.push(t);return w.answer;};w.offline=false;w.onPut=null;w.fetch=async(u,o={})=>{if(w.offline)throw new TypeError('Failed to fetch');const x=new URL(u);if(o.method==='PUT'&&w.onPut){const f=w.onPut;w.onPut=null;await f();}return fetch(base+x.pathname+x.search,{method:o.method,headers:o.headers,body:o.body});};
 const c=dom.getInternalVMContext(),src=html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
 const m=new vm.SourceTextModule(src+'\nglobalThis.H={setSel:r=>{selected=r;},groups,openPanel,loadRemoteLayout,getPositionData,nasReadState,retryPendingLayout,commitMove:(id,x,z)=>{pendingPoses[id]={x,z,rotationY:0};persistPendingPoses();markDirty(id);return savePositions();}};',{context:c});await m.link(()=>new vm.SourceTextModule(rules,{context:c}));await m.evaluate();
 if(seed)for(const r of w.H.getPositionData())await query('INSERT INTO equipment(id,name,type,kind,x,z,rotation_y)VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',[r.id,r.name,r.type,r.kind,r.x,r.z,r.rotationY]);
 const save=async(id,set)=>{w.H.setSel(w.H.groups.get(id));w.H.openPanel(w.H.groups.get(id));for(const[k,v]of Object.entries(set))w.document.getElementById(k).value=v;const T=w.document.getElementById('toast'),B=w.document.getElementById('saveEqBtn');T.textContent='(無訊息)';const p=B.onclick&&B.onclick.call(B,new w.Event('click'));if(p?.then)await p;return w.document.getElementById('toast').textContent;};
 return {w,save,load:()=>w.H.loadRemoteLayout()};
}

const row=async id=>(await query("SELECT *,cleaning_last_date::text AS clean FROM equipment WHERE id=$1",[id])).rows[0];
const dirty=p=>JSON.parse(p.w.localStorage.getItem('factoryFixedPendingIds')||'[]');
const storage=p=>Object.fromEntries(Object.keys(p.w.localStorage).filter(k=>k.startsWith('factory')).map(k=>[k,p.w.localStorage.getItem(k)]));
const toastOf=p=>p.w.document.getElementById('toast').textContent;
{const seed=await page({},true);seed.w.close();}
const pages=[];const open=async(...a)=>{const p=await page(...a);pages.push(p);return p;};
after(()=>pages.forEach(p=>p.w.close()));

test('every machine on the map saves to the NAS',async()=>{
 const p=await open();await p.load();
 for(const id of p.w.H.groups.keys()){assert.equal(await p.save(id,{eqNotes:'備註 '+id}),'設備資料已同步至 NAS',id);assert.equal((await row(id)).notes,'備註 '+id);}
 assert.equal(dirty(p).length,0);
});
test('page opened while the NAS was down still saves after it returns',async()=>{
 const p=await open();p.w.offline=true;assert.equal(await p.load(),false);
 const said=await p.save('DRY-01',{eqNotes:'離線備註'});
 assert.match(said,/還沒存到 NAS.*連不上 NAS.*自動補傳/);assert.deepEqual(dirty(p),['DRY-01']);
 p.w.offline=false;assert.equal(await p.save('DRY-02',{eqNotes:'第二台'}),'設備資料已同步至 NAS');
 assert.equal((await row('DRY-01')).notes,'離線備註');assert.equal(dirty(p).length,0);
});
test('pending edits are resent by themselves, also after reopening the page',async()=>{
 const a=await open();await a.load();a.w.offline=true;await a.save('W35-01',{eqStatus:'維修中'});
 const b=await open(storage(a));await b.load();await b.w.H.retryPendingLayout();
 assert.equal((await row('W35-01')).status,'維修中');assert.match(toastOf(b),/已補傳到 NAS/);assert.equal(dirty(b).length,0);
 assert.equal(b.w.localStorage.getItem('factoryFixedPendingBase'),null);
});
test('resending keeps newer edits another device made to other fields',async()=>{
 const a=await open();await a.load();a.w.offline=true;await a.save('W50-01',{eqStatus:'維修中'});
 const b=await open();await b.load();await b.save('W50-01',{eqNotes:'別台的新備註',eqCleaningDate:'2026-12-20'});
 a.w.offline=false;await a.w.H.retryPendingLayout();const r=await row('W50-01');
 assert.equal(r.status,'維修中');assert.equal(r.notes,'別台的新備註');assert.equal(r.clean,'2026-12-20');assert.equal(a.w.confirms.length,0);
});
test('same field changed on two devices is never overwritten automatically',async()=>{
 for(const keep of [true,false]){
  const a=await open();await a.load();a.w.offline=true;await a.save('BOILER-01',{eqNotes:'甲'+keep});
  const b=await open();await b.load();await b.save('BOILER-01',{eqNotes:'乙'+keep});
  a.w.offline=false;await a.w.H.retryPendingLayout();
  assert.equal((await row('BOILER-01')).notes,'乙'+keep);assert.equal(a.w.confirms.length,0);assert.match(toastOf(a),/備註.*請按「儲存」/);
  a.w.answer=keep;assert.equal(await a.save('BOILER-01',{}),'設備資料已同步至 NAS');
  assert.equal(a.w.confirms.length,1);assert.equal((await row('BOILER-01')).notes,(keep?'甲':'乙')+keep);assert.equal(dirty(a).length,0);
 }
});
test('pending data from the old version is not sent without asking',async()=>{
 const a=await open();await a.load();a.w.offline=true;await a.save('TANK-01',{eqNotes:'舊版留下的'});
 const s=storage(a);delete s.factoryFixedPendingBase;const b=await open(s);await b.load();await b.w.H.retryPendingLayout();
 assert.notEqual((await row('TANK-01')).notes,'舊版留下的');assert.match(toastOf(b),/請按「儲存」確認/);
 await b.save('TANK-01',{});assert.equal(b.w.confirms.length,1);assert.equal((await row('TANK-01')).notes,'舊版留下的');
});
test('one machine missing on the NAS does not block the others',async()=>{
 await query("DELETE FROM equipment WHERE id='CONV-01'");const p=await open();await p.load();
 assert.match(await p.save('CONV-01',{eqNotes:'x'}),/NAS 上沒有「.+」這台設備/);
 assert.equal(await p.save('VERT-01',{eqNotes:'照存'}),'設備資料已同步至 NAS');assert.equal((await row('VERT-01')).notes,'照存');assert.deepEqual(dirty(p),['CONV-01']);
});
test('a save racing with another device keeps both edits',async()=>{
 const p=await open();await p.load();p.w.onPut=()=>query("UPDATE equipment SET status='維修中',updated_at=clock_timestamp() WHERE id='VERT-02'");
 assert.match(await p.save('VERT-02',{eqNotes:'同時'}),/另一台裝置剛好也在存檔/);await p.w.H.retryPendingLayout();
 const r=await row('VERT-02');assert.equal(r.notes,'同時');assert.equal(r.status,'維修中');
});
test('an edit made while a save is running is kept and sent',async()=>{
 const p=await open();await p.load();let second;p.w.onPut=()=>{second=p.save('VERT-03',{eqNotes:'後改'});};
 await p.save('VERT-03',{eqNotes:'先改'});await second;assert.equal((await row('VERT-03')).notes,'後改');assert.equal(dirty(p).length,0);
});
test('moved machine keeps its position offline and is resent',async()=>{
 const p=await open();await p.load();p.w.offline=true;assert.equal(await p.w.H.commitMove('VERT-05',12.5,-7.25),false);
 p.w.offline=false;await p.w.H.retryPendingLayout();const r=await row('VERT-05');assert.equal(r.x,12.5);assert.equal(r.z,-7.25);
 assert.equal(p.w.localStorage.getItem('factoryPosePendingV1'),null);
});
test('lost edit permission is explained',async()=>{
 const p=await open({},false,true);await p.load();assert.equal(await p.save('DRY-03',{eqNotes:'主管'}),'設備資料已同步至 NAS');
 await query('UPDATE push_members SET can_edit=false');assert.match(await p.save('DRY-03',{eqNotes:'失效'}),/還沒存到 NAS.*授權/);assert.equal((await row('DRY-03')).notes,'主管');
});
