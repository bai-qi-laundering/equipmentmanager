import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {IDBFactory} from 'fake-indexeddb';
const html=await readFile(new URL('../../index.html',import.meta.url),'utf8');
const rules=await readFile(new URL('../inspection-rules.mjs',import.meta.url),'utf8');
const source=html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
async function setup(manager=false,override=null){
 const dom=new JSDOM(html,{url:'https://bai-qi-laundering.github.io/equipmentmanager/',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,calls=[],remote=[];
 w.Headers=Headers;w.AbortController=AbortController;w.TextEncoder=TextEncoder;w.structuredClone=structuredClone;
 if(w.HTMLDialogElement&&!w.HTMLDialogElement.prototype.showModal){
  w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
  w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');this.dispatchEvent(new w.Event('close'));};
 }
 w.indexedDB=new IDBFactory();w.IntersectionObserver=class{observe(){}unobserve(){}disconnect(){}};
 w.matchMedia=()=>({matches:false,addEventListener(){}});w.setInterval=()=>0;w.setTimeout=()=>0;
 const vp=w.document.getElementById('flatViewport');Object.defineProperty(vp,'clientWidth',{value:390});Object.defineProperty(vp,'clientHeight',{value:550});
 if(manager)w.localStorage.setItem('equipment_api_access_v1','a'.repeat(64));
 else w.localStorage.setItem('baiqiPushMemberV2',JSON.stringify({id:'memberone',name:'測試員工',deviceToken:'b'.repeat(64)}));
 w.fetch=async(url,opts={})=>{
  const path=new URL(url).pathname,method=opts.method||'GET';calls.push({path,method,headers:opts.headers,body:opts.body});
  const custom=override?.(path,method,opts);if(custom)return custom;
  if(path.includes('repair-photos')||path.endsWith('/photos'))return Response.json({ok:true,repairPhotoVersion:1,photos:[],added:[]});
  if(path.includes('repairs/'))return Response.json({ok:true,id:'repair',deleted:true,repairVersion:1});
  if(path.endsWith('layout'))return Response.json({syncVersion:2,repairVersion:1,positions:[{id:'VERT-01',name:'NAS 洗衣機',type:'洗衣設備',kind:'vertical',x:193,z:-101,status:'正常',cleaning_cycle_days:7,notes:'',version:'1',repairs:[]}]});
  if(path.endsWith('inspection-sync')){
   if(method==='POST'){const c=JSON.parse(opts.body),entity={kind:c.kind,id:c.id,data:c.data,revision:'1'};remote.push(entity);return Response.json({ok:true,inspectionVersion:1,entity});}
   return Response.json({inspectionVersion:1,entities:[{kind:'meta',id:'baseline',data:{date:'2026-10-01'},revision:'1'},...remote]});
  }
  throw Error('unexpected request '+path);
 };
 const context=dom.getInternalVMContext();
 const m=new vm.SourceTextModule(source+`\nglobalThis.hooks={groups,view,canManage,loadRemoteLayout,openPanel,openInspection,editInspection,syncInspectionNas,apiFetch,prepareRepairPhoto,renderMapStatus,getState:()=>inspectionState,getPositionData,rememberScenePose,layoutToScene,setViewMode,factory3dReady,toast,queueRepair,syncPendingRepairs,getPendingRepairs:()=>pendingRepairs};`,{context});
 await m.link(()=>new vm.SourceTextModule(rules,{context}));await m.evaluate();
 return {dom,w,h:w.hooks,calls,remote};
}

test('employee interface preserves map, disables equipment edits and submits through scoped route',async()=>{
 const {dom,w,h,calls,remote}=await setup();
 try{
  assert.equal(w.document.querySelectorAll('.map-hotspot').length,45);
  assert.equal(h.view.scale,Math.min(370/1024,530/1536));
  assert.equal(await h.loadRemoteLayout(),true);assert.equal(h.groups.get('VERT-01').userData.name,'NAS 洗衣機');
  h.openPanel(h.groups.get('VERT-01'));assert.equal(w.document.getElementById('eqName').disabled,true);assert.equal(w.document.getElementById('saveEqBtn').disabled,true);assert.equal(w.document.getElementById('addRepairBtn').disabled,true);assert.equal(w.document.getElementById('addFaultBtn').disabled,true);assert.equal(w.document.getElementById('addFaultGlobal').disabled,true);
  h.openInspection('VERT-01','weekly');assert.ok(w.document.getElementById('inspectionForm'));assert.equal(w.document.querySelector('[data-ia="schedule"]'),null);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei'}).format(new Date());
  assert.equal(h.editInspection(s=>s.records.push({id:'front-record',machineId:'VERT-01',machineName:'NAS 洗衣機',date:today,operator:'員工',createdAt:new Date().toISOString(),items:[{taskId:'test',item:'測試查檢',result:'abnormal',note:'皮帶鬆弛'}]})),true);
  assert.equal(w.document.querySelector('[data-equipment-id="VERT-01"]').dataset.state,'issue');
  await h.syncInspectionNas();assert.equal(remote.length,1);assert.equal(calls.filter(c=>c.method==='POST')[0].path,'/api/device-inspection-sync');
  assert.equal(calls.some(c=>c.method==='POST'&&JSON.parse(c.body).kind!=='record'),false);
  assert.equal(Object.keys(h.getState().nasSync.pending).length,0);
  assert.equal(w.document.getElementById('flatImage').getAttribute('src'),'factory-map-clean-v13.svg');
 }finally{dom.window.close();}
});

test('manager retains equipment and schedule controls',async()=>{
 const {dom,w,h,calls}=await setup(true);
 try{
  await h.loadRemoteLayout();h.openPanel(h.groups.get('VERT-01'));assert.equal(w.document.getElementById('eqName').disabled,false);
  h.openInspection('VERT-01','weekly');assert.ok(w.document.querySelector('[data-ia="schedule"]'));
  await h.syncInspectionNas();assert.ok(calls.some(c=>c.path==='/api/inspection-sync'));
 }finally{dom.window.close();}
});


test('a QR editor uses scoped write routes and role refresh can remove edit access',async()=>{
 const {dom,w,h,calls}=await setup();
 try{
  w.localStorage.setItem('baiqiPushMemberV2',JSON.stringify({id:'memberone',name:'主管',deviceToken:'b'.repeat(64),canEdit:true}));
  h.openPanel(h.groups.get('VERT-01'));assert.equal(w.document.getElementById('eqName').disabled,false);
  await h.apiFetch('https://fileserver.tailbb066f.ts.net:8443/api/layout',{method:'PUT',body:'{}'});
  assert.equal(calls.at(-1).path,'/api/editor-layout');
  await h.apiFetch('https://fileserver.tailbb066f.ts.net:8443/api/repairs/VERT-01/legacy-1',{method:'PUT',body:'{}'});
  assert.equal(calls.at(-1).path,'/api/editor-repairs/VERT-01/legacy-1');
  await h.apiFetch('https://fileserver.tailbb066f.ts.net:8443/api/repairs/VERT-01/legacy-1',{method:'DELETE'});
  assert.equal(calls.at(-1).path,'/api/editor-repairs/VERT-01/legacy-1');
  assert.equal(calls.at(-1).method,'DELETE');
  assert.equal(calls.at(-1).headers.get('Authorization'),'Bearer '+'b'.repeat(64));
  const photoId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await h.apiFetch('https://fileserver.tailbb066f.ts.net:8443/api/repairs/VERT-01/'+photoId+'/photos',{method:'POST',body:'photo'});
  assert.equal(calls.at(-1).path,'/api/editor-repairs/VERT-01/'+photoId+'/photos');
  await h.apiFetch('https://fileserver.tailbb066f.ts.net:8443/api/repairs/VERT-01/'+photoId+'/videos',{method:'POST',body:'video'}).catch(()=>{});
  assert.equal(calls.at(-1).path,'/api/editor-repairs/VERT-01/'+photoId+'/videos');
  await h.apiFetch('https://fileserver.tailbb066f.ts.net:8443/api/repair-photos/'+photoId+'/thumbnail');
  assert.equal(calls.at(-1).path,'/api/device-repair-photos/'+photoId+'/thumbnail');
  const normalFetch=w.fetch;w.fetch=async(url,opts)=>{const r=await normalFetch(url,opts);const j=await r.json();return Response.json({...j,canEdit:false});};
  await h.loadRemoteLayout();assert.equal(h.canManage(),false);assert.equal(w.document.getElementById('eqName').disabled,true);
  assert.equal(w.document.querySelector('[data-management-access]'),null);
 }finally{dom.window.close();}
});

test('fault and repair rows both have edit and delete controls',async()=>{
 const {dom,w,h}=await setup(true);
 try{
  const root=h.groups.get('N5-01');
  root.userData.serverRepairs=[
   {id:'11111111-1111-4111-8111-111111111111',date:'2026-12-13',issue:'皮帶斷掉',parts:'',notes:'',vendor:'南亞',recorder:'王小明',reporter:'王小明',cost:null,currency:'TWD',type:'故障',status:'待修',createdAt:'2026-12-13T00:00:00.000Z'},
   {id:'22222222-2222-4222-8222-222222222222',date:'2026-12-01',issue:'更換皮帶',parts:'皮帶',notes:'',vendor:'原廠',recorder:'管理員',cost:0,currency:'TWD',createdAt:'2026-12-01T00:00:00.000Z'},
   {id:'33333333-3333-4333-8333-333333333333',date:'2026-11-20',issue:'鏈條上油',parts:'鏈條',notes:'',vendor:'原廠',recorder:'管理員',cost:100,currency:'TWD',type:'維修',createdAt:'2026-11-20T00:00:00.000Z'}
  ];
  h.openPanel(root);
  assert.equal(w.document.querySelector('#faultsCard h3').textContent,'故障紀錄');
  assert.equal(w.document.querySelector('#repairsCard h3').textContent,'維修紀錄');
  assert.equal(w.document.querySelector('#faultsCard #addFaultBtn').textContent,'＋新增故障');
  assert.equal(w.document.querySelector('#repairsCard #addRepairBtn').textContent,'＋ 新增維修紀錄');
  assert.equal(w.document.getElementById('addFaultBtn').disabled,false);
  assert.equal(w.document.getElementById('addRepairBtn').disabled,false);
  const faultRows=[...w.document.querySelectorAll('#faultList .repair-entry')];
  const repairRows=[...w.document.querySelectorAll('#repairList .repair-entry')];
  assert.deepEqual(faultRows.map(row=>row.dataset.id),['11111111-1111-4111-8111-111111111111']);
  assert.deepEqual(repairRows.map(row=>row.dataset.id),['22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333']);
  assert.equal([...faultRows,...repairRows].every(row=>row.querySelector('.repair-edit')?.textContent==='編輯'&&row.querySelector('.repair-delete')?.textContent==='刪除'),true);
  assert.equal(w.document.querySelector('#faultList .fault-chip[data-status="待修"]').textContent,'待修');
  assert.equal(w.document.querySelector('#repairList .fault-chip[data-status="維修"]').textContent,'維修');
  assert.equal(w.document.querySelector('#faultsCard').textContent.includes('＋ 新增維修紀錄'),false);
  assert.equal(w.document.querySelector('#repairsCard').textContent.includes('＋新增故障'),false);
  assert.equal(w.document.querySelector('[data-equipment-id="N5-01"]').dataset.state,'issue');
  assert.equal(w.document.getElementById('openFaultBadge').textContent,'待處理故障 1');
  const access='ab'.repeat(32);
  root.userData.serverRepairs[0].photos=[
   {id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',url:'https://fileserver.tailbb066f.ts.net:8443/api/repair-photos/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/image?access='+access,thumbnailUrl:'https://fileserver.tailbb066f.ts.net:8443/api/repair-photos/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/thumbnail?access='+access,createdAt:'2026-12-13T00:00:00.000Z',by:'王小明'},
   {id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',url:'https://fileserver.tailbb066f.ts.net:8443/api/repair-photos/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/image?access='+access,thumbnailUrl:'https://fileserver.tailbb066f.ts.net:8443/api/repair-photos/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/thumbnail?access='+access,createdAt:'2026-12-13T00:01:00.000Z',by:''}
  ];
  h.openPanel(root);
  const thumbs=[...w.document.querySelectorAll('#faultList .repair-photo-open')];
  assert.equal(thumbs.length,2);
  assert.equal(thumbs[0].querySelector('img').getAttribute('src').includes('/thumbnail?access='),true);
  thumbs[0].click();
  assert.equal(w.document.getElementById('photoViewer').open,true);
  assert.equal(w.document.getElementById('photoViewerCount').textContent,'1 / 2');
  assert.match(w.document.getElementById('photoViewerImage').getAttribute('src'),/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\/image/);
  w.document.getElementById('photoViewerNext').click();
  assert.equal(w.document.getElementById('photoViewerCount').textContent,'2 / 2');
  assert.match(w.document.getElementById('photoViewerImage').getAttribute('src'),/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb\/image/);
  w.document.getElementById('photoViewer').dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowLeft'}));
  assert.equal(w.document.getElementById('photoViewerCount').textContent,'1 / 2');
  const small=new w.File([new Uint8Array(80)],'a.jpg',{type:'image/jpeg'});
  assert.equal(await h.prepareRepairPhoto(small),small);
  const huge=new w.File([new Uint8Array(25*1024*1024+1)],'big.jpg',{type:'image/jpeg'});
  await assert.rejects(()=>h.prepareRepairPhoto(huge),/25MB/);
  const clip=new w.File([new Uint8Array(80)],'a.mov',{type:'video/quicktime'});
  assert.equal(await h.prepareRepairPhoto(clip),clip);
  Object.defineProperty(clip,'size',{value:50*1024*1024+1});
  await assert.rejects(()=>h.prepareRepairPhoto(clip),/50MB/);
  w.HTMLMediaElement.prototype.pause=()=>{};w.HTMLMediaElement.prototype.load=()=>{};
  const media='https://fileserver.tailbb066f.ts.net:8443/api/repair-videos/cccccccc-cccc-4ccc-8ccc-cccccccccccc/';
  for(const [at,list] of [[0,'#faultList'],[2,'#repairList']]){
   root.userData.serverRepairs[at].videos=[{id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',url:media+'video?access='+access,watchUrl:media+'watch?access='+access}];
   h.openPanel(root);
   const open=w.document.querySelectorAll(list+' .repair-video-open');assert.equal(open.length,1);
   open[0].click();assert.equal(w.document.getElementById('videoViewer').open,true);
   assert.equal(w.document.getElementById('videoViewerPlayer').getAttribute('src'),media+'video?access='+access);
   w.document.getElementById('videoViewerClose').click();
   assert.equal(w.document.getElementById('videoViewerPlayer').hasAttribute('src'),false);
  }
 }finally{dom.window.close();}
});

test('3D is the default view and falls back to the flat map without three.js',async()=>{
 const {dom,w,h}=await setup();
 try{
  assert.match(html,/vendor\/three-0\.128\.0\.min\.js/);
  assert.match(html,/vendor\/OrbitControls-0\.128\.0\.js/);
  assert.doesNotMatch(html,/cdn\.tailwindcss\.com/);
  assert.equal(w.document.querySelectorAll('.map-hotspot').length,45);
  assert.ok(w.document.getElementById('factory3d'));
  assert.ok(w.document.getElementById('view3dBtn'));
  assert.ok(w.document.getElementById('viewTopBtn'));
  assert.ok(w.document.getElementById('viewFlatBtn'));
  assert.equal(h.factory3dReady(),false);
  assert.equal(w.document.body.classList.contains('view-flat'),true);
  assert.equal(h.setViewMode('3d'),'flat');
  assert.equal(h.setViewMode('top'),'flat');
  assert.equal(h.setViewMode('flat'),'flat');
  assert.equal(w.document.getElementById('flatImage').getAttribute('src'),'factory-map-clean-v13.svg');
  const ground=h.layoutToScene(193,-101,0,'一樓');
  const raised=h.layoutToScene(-75,76,36,'架高二層');
  assert.equal(ground.y,0);
  assert.ok(ground.x>0&&ground.z<0);
  assert.equal(ground.x,h.layoutToScene(0,193,0,'一樓').z);
  assert.ok(raised.y>0);
  const root=h.groups.get('VERT-01');
  const savedX=root.position.x;
  h.rememberScenePose(root,{x:10,z:20,rotation_y:1.2,level:'架高二層'});
  assert.equal(root.position.x,savedX);
  assert.equal(root.userData.sceneX,10);
  assert.equal(h.getPositionData().find(row=>row.id==='VERT-01').x,savedX);
  h.openPanel(root);
  assert.equal(w.document.getElementById('eqLastClean').textContent,'尚無紀錄');
  assert.match(w.document.getElementById('eqNextCheck').textContent,/^\d{4}-\d{2}-\d{2}$|^待設定$/);
  assert.equal(w.document.getElementById('eqStatusChip').dataset.status==='ok'||w.document.getElementById('eqStatusChip').textContent.includes('正常'),true);
  assert.equal(w.document.body.textContent.includes('RPM'),false);
  assert.equal(w.document.body.textContent.includes('核心溫度'),false);
 }finally{dom.window.close();}
});

test('ES4 is a separate finishing machine and IRT keeps the side next to N5', async () => {
 const {dom, w, h} = await setup(true);
 try {
  const spot = id => w.document.querySelector(`.map-hotspot[data-equipment-id="${id}"]`);
  const box = el => ({left: parseFloat(el.style.left), top: parseFloat(el.style.top), width: parseFloat(el.style.width), height: parseFloat(el.style.height)});
  const n5 = box(spot('N5-01')), irt = box(spot('IRT-01')), es4 = box(spot('ES4-01'));
  assert.equal(spot('ES4-01').getAttribute('aria-label'), 'ES4');
  assert.equal(h.groups.get('ES4-01').userData.kind, 'lineES4');
  assert.equal(h.groups.get('ES4-01').userData.type, '燙床設備');
  assert.ok(n5.top + n5.height <= irt.top);
  assert.equal(irt.top + irt.height, es4.top);
  assert.equal(irt.height, 194);
  assert.equal(es4.height, 97);
  assert.ok(h.groups.get('IRT-01').position.z < h.groups.get('ES4-01').position.z);
  assert.equal(h.groups.get('N5-01').position.z < h.groups.get('IRT-01').position.z, true);
  w.document.querySelector('.item[data-category="finishing"]').click();
  assert.ok(w.document.querySelector('#categoryRows [data-equipment-id="ES4-01"]'));
  assert.ok(w.document.querySelector('#categoryRows [data-equipment-id="IRT-01"]'));
  const search = w.document.getElementById('search');
  search.value = 'ES4';
  search.dispatchEvent(new w.Event('input'));
  assert.equal(h.groups.get('ES4-01').visible, true);
  assert.equal(h.groups.get('IRT-01').visible, false);
  assert.equal(h.groups.get('N5-01').visible, false);
  search.value = '';
  search.dispatchEvent(new w.Event('input'));
  spot('ES4-01').dispatchEvent(new w.MouseEvent('click', {bubbles: true, detail: 0}));
  assert.equal(w.document.getElementById('dashName').textContent, 'ES4');
  assert.match(w.document.querySelector('#equipDash .dash-art img').getAttribute('src'), /finishing\.png/);
  assert.equal(w.document.querySelector('#dashFaultList').textContent.includes('尚無故障紀錄'), true);
  assert.equal(w.document.querySelector('#dashRepairList').textContent.includes('尚無維修紀錄'), true);
  assert.ok(w.document.getElementById('dashAddFault'));
  assert.ok(w.document.getElementById('dashAddRepair'));
  assert.ok(w.document.querySelector('#equipDash .dash-parts'));
  w.document.getElementById('dashEdit').click();
  assert.equal(w.document.getElementById('pn').textContent, 'ES4');
  assert.equal(w.document.getElementById('eqId').textContent, 'ES4-01');
  assert.equal(w.document.getElementById('addFaultBtn').disabled, false);
  assert.equal(w.document.getElementById('addRepairBtn').disabled, false);
  assert.equal(h.groups.get('IRT-01').userData.name, 'IRT');
  assert.equal(h.groups.get('IRT-01').userData.repairs.length, 0);
 } finally { dom.window.close(); }
});

test('messages stay visible above dashboards, overlays and open dialogs',async()=>{
 const zs=[...html.matchAll(/z-index:(\d+)/g)].map(m=>Number(m[1]));
 const toastZ=Number(html.match(/#toast\{[^}]*z-index:(\d+)/)[1]);
 assert.ok(zs.every(z=>z<=toastZ),'toast must sit above every other layer');
 assert.match(html,/\[hidden\]\{display:none!important\}/);
 const {dom,w,h}=await setup(true);
 try{
  const dialog=w.document.getElementById('repairDialog');dialog.showModal();
  h.toast('請填寫故障描述');
  const t=w.document.getElementById('toast');
  assert.equal(t.parentElement,dialog);assert.equal(t.textContent,'請填寫故障描述');assert.ok(t.classList.contains('show'));
  dialog.close();h.toast('已儲存');assert.equal(t.parentElement.id,'app');
 }finally{dom.window.close();}
});

test('a repair the NAS rejects does not block later repairs',async()=>{
 const {dom,w,h,calls}=await setup(true,(path,method)=>path.endsWith('/gone-record')&&method==='PUT'?Response.json({error:'repair_not_found'},{status:404}):null);
 try{
  await h.loadRemoteLayout();
  const base={date:'2026-12-01',parts:'',notes:'',cost:null,currency:'TWD',vendor:'',recorder:'',createdAt:'2026-12-01T00:00:00.000Z',type:'故障',status:'待修',reporter:''};
  h.queueRepair('VERT-01',{...base,id:'gone-record',issue:'已被刪除的故障'},'update');
  h.queueRepair('VERT-01',{...base,id:'11111111-2222-4333-8444-555555555555',issue:'新的故障'},'create');
  assert.equal(await h.syncPendingRepairs(),true);
  assert.equal(h.getPendingRepairs().length,0);
  assert.ok(calls.some(c=>c.method==='POST'&&c.path==='/api/repairs/VERT-01'));
  assert.match(w.document.getElementById('toast').textContent,/未儲存：已被刪除的故障：NAS 找不到/);
 }finally{dom.window.close();}
});

// 手機瀏覽器本機空間（約 5MB）滿了：只要 NAS 收得到，故障紀錄仍要存進 NAS，不能卡在「本機空間不足」。
async function submitFaultWithFullStorage(override){
 const env=await setup(true,override);
 const {w}=env,proto=w.Storage.prototype,real=proto.setItem;
 w.localStorage.setItem('factoryPartsV1','x'.repeat(1000));
 let full=true;
 proto.setItem=function(k,v){if(full&&k!=='factoryPartsV1')throw new w.DOMException('quota','QuotaExceededError');return real.call(this,k,v);};
 w.document.getElementById('addFaultGlobal').click();
 const d=w.document;
 d.getElementById('repairEquipment').value='N5-01';
 d.getElementById('repairDate').value='2026-12-01';
 d.getElementById('repairStatus').value='待修';
 d.getElementById('repairIssue').value='皮帶斷掉';
 await d.getElementById('repairForm').onsubmit(new w.Event('submit',{cancelable:true}));
 return {...env,stopFull:()=>{full=false;}};
}
test('a full phone storage still saves a fault to NAS',async()=>{
 const {dom,w,h,calls}=await submitFaultWithFullStorage();
 try{
  assert.ok(calls.some(c=>c.method==='POST'&&c.path.includes('/api/repairs/N5-01')),'fault must be sent to NAS');
  assert.equal(h.getPendingRepairs().length,0);
  assert.match(w.document.getElementById('toast').textContent,/故障紀錄已同步至 NAS/);
  assert.equal(w.localStorage.getItem('factoryPartsV1'),null,'re-downloadable caches are cleared to make room');
 }finally{dom.window.close();}
});
test('a full phone storage with NAS unreachable says the fault was not saved',async()=>{
 const {dom,w,h}=await submitFaultWithFullStorage((path)=>{if(path.includes('repairs/'))throw new TypeError('Failed to fetch');});
 try{
  assert.equal(h.getPendingRepairs().length,0,'nothing is left half-saved');
  assert.match(w.document.getElementById('toast').textContent,/空間已滿.*連不上 NAS.*尚未儲存/);
  assert.equal(w.document.getElementById('repairDialog').hasAttribute('open'),true,'the form stays open so nothing typed is lost');
 }finally{dom.window.close();}
});

test('every unfixed fault marks the machine 異常, reported ones add a big !, and the pending list opens each machine',async()=>{
 const layout={syncVersion:2,repairVersion:1,positions:[
  {id:'N5-01',name:'N5',type:'燙床設備',kind:'lineN5',x:1,z:1,status:'正常',notes:'',version:'1',repairs:[
   {id:'r1',type:'故障',date:'2026-12-20',issue:'皮帶斷掉',status:'處理中',reporter:'阿明',notes:'12/20 10:00 報修（小王）'}]},
  {id:'DRY-01',name:'烘乾機 #6',type:'烘乾設備',kind:'dryer',x:2,z:2,status:'正常',notes:'',version:'1',repairs:[
   {id:'r2',type:'故障',date:'2026-12-28',issue:'不加熱',status:'待修',notes:'12/28 11:00 不報修，未排除（阿花）'},
   {id:'r3',type:'故障',date:'2026-12-01',issue:'舊的',status:'已修復',notes:'12/01 10:00 報修（小王）'}]},
  {id:'W50-01',name:'50K',type:'洗滌設備',kind:'iwe50',x:3,z:3,status:'正常',notes:'',version:'1',repairs:[
   {id:'r4',type:'故障',date:'2026-12-01',issue:'修好了',status:'已修復',notes:'12/01 10:00 報修（小王）'}]}]};
 const {dom,w,h}=await setup(false,(path)=>path.endsWith('layout')?Response.json(layout):null);
 try{
  assert.equal(await h.loadRemoteLayout(),true);
  const spot=id=>w.document.querySelector(`.map-hotspot[data-equipment-id="${id}"]`);
  assert.equal(spot('N5-01').dataset.alert,'1');
  assert.equal(spot('N5-01').dataset.state,'issue');
  assert.match(spot('N5-01').title,/異常・已報修/);
  assert.equal(spot('DRY-01').dataset.alert,'','an unreported fault gets no !');
  assert.equal(spot('DRY-01').dataset.state,'issue','an unreported fault is still 異常');
  assert.match(spot('DRY-01').title,/異常・故障未修復/);
  assert.notEqual(spot('W50-01').dataset.state,'issue','a machine whose only fault is fixed is not 異常');
  const badge=w.document.getElementById('openFaultBadge');
  assert.equal(badge.tagName,'BUTTON');
  assert.equal(badge.textContent,'待處理故障 2');
  badge.click();
  const dlg=w.document.getElementById('openFaultList');
  assert.ok(dlg.hasAttribute('open'));
  assert.match(dlg.querySelector('#openFaultListTitle').textContent,/2 筆 · 2 台/);
  const rows=[...dlg.querySelectorAll('.ofl-machine')];
  assert.deepEqual(rows.map(r=>r.dataset.id),['N5-01','DRY-01'],'reported machines first');
  assert.equal(rows[0].dataset.alert,'1');
  assert.match(rows[0].textContent,/皮帶斷掉/);assert.match(rows[0].textContent,/已報修/);
  assert.match(rows[1].textContent,/不加熱/);assert.doesNotMatch(rows[1].textContent,/舊的/);
  rows[1].click();
  assert.equal(dlg.hasAttribute('open'),false);
  assert.equal(w.document.querySelector('.map-hotspot.selected')?.dataset.equipmentId,'DRY-01');
 }finally{dom.window.close();}
});
