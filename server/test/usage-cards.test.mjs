import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const source=await readFile(new URL('../../usage-cards.js',import.meta.url),'utf8');
const NAMES=['B_ICC平燙機用量','B_TF-30K用量','B_TB-60K用量','B_TB-80K用量','B_撐開機用量'];
// 每天件數固定 25,000，用量都在標準內；patch 可改個別欄位。
function month(ym,days,patch={}){
 const d={};let base=1000;
 for(const id of ['gas1','gas2','water_l','water_s','soft_a','meng'])d[id+'_prev']=base;
 const step={gas1:700,gas2:700,water_l:20,water_s:10,soft_a:290,meng:300};
 for(let i=0;i<days;i++){
  for(const [id,n]of Object.entries(step))d[id+'_'+i]=base+n*(i+1);
  d['boiler1_s_'+i]='08:00';d['boiler1_e_'+i]='12:00';
  d['boiler2_low_'+i]='4:00';d['boiler2_mid_'+i]='4:00';d['boiler2_high_'+i]='4：00';
  for(const n of NAMES)d[n+'_'+i]=n.includes('ICC')?'平:1000\n枕:4000':5000;
 }
 return {...d,...patch};
}
function setup(data,now='2026-12-20T12:00:00Z'){
 const events={},requests=[];let fail=false,clock=Date.parse(now);
 class FakeDate extends Date{constructor(...a){super(...(a.length?a:[clock]));}static now(){return clock;}}
 const window={dispatchEvent(){}};
 const ctx=vm.createContext({window,Date:FakeDate,Intl,Event:class{},AbortSignal,console:{warn(){}},
  document:{createElement:()=>({}),head:{appendChild(){}},addEventListener:(k,f)=>{events[k]=f;}},
  fetch:async url=>{const m=url.split('month=')[1];requests.push(m);return fail?{ok:false,status:500}:{ok:true,json:async()=>data[m]??{}};}});
 vm.runInContext(source,ctx);
 return {card:window.usageCards.card,requests,setFail:v=>{fail=v;},tick:ms=>{clock+=ms;},retry:()=>events.click({target:{closest:s=>s==='[data-usage-retry]'}})};
}
const settle=()=>new Promise(r=>setTimeout(r,5));
const data=(patch)=>({'2026-11':month('2026-11',30),'2026-12':month('2026-12',19,patch)});

test('usage cards appear only on mapped machines and load once',async()=>{
 const s=setup(data());
 assert.equal(s.card('VERT-01'),'');assert.equal(s.card('constructor'),'');assert.equal(s.requests.length,0);
 assert.match(s.card('ICC-01'),/正在讀取用量/);s.card('SMF-01');await settle();
 assert.deepEqual(s.requests,['2026-11','2026-12']);
 assert.match(s.card('ICC-01'),/12\/19（六）ICC 平燙機 件數/);
 assert.match(s.card('30K-01'),/TF-30K 件數/);assert.match(s.card('SMF-01'),/撐開機 件數/);
 for(const id of ['ICC-01','30K-01','60K-01','80K-01','SMF-01'])assert.match(s.card(id),/5,000 件[\s\S]*差不多[\s\S]*35,000 件/);
 assert.match(s.card('BOILER-01'),/>4\.0 小時</);assert.match(s.card('BOILER-02'),/>12\.0 小時<[\s\S]*0\.64（標準 0\.93 以下）/);
 assert.match(s.card('MANG-01'),/>300<[\s\S]*12\.0（標準 15\.8 以下）/);
 assert.equal(s.requests.length,2);s.tick(11*60000);s.card('ICC-01');await settle();assert.equal(s.requests.length,4);
});
test('alerts use the same limits as the usage page',async()=>{
 const s=setup(data({'water_l_18':1000+20*18+36,'B_TF-30K用量_18':2000,'meng_18':900}));s.card('WATER-01');await settle();
 assert.match(s.card('WATER-01'),/data-level="red">異常[\s\S]*用了 36，超過 35/);
 assert.match(s.card('30K-01'),/data-level="yellow">要注意[\s\S]*比平常少 60%/);
 assert.match(s.card('MANG-01'),/未填[\s\S]*讀數比前一次小/);
 assert.match(s.card('60K-01'),/data-level="ok">正常/);
});
test('failed loading never shows numbers and can be retried',async()=>{
 const s=setup(data());s.setFail(true);s.card('ICC-01');await settle();
 assert.match(s.card('ICC-01'),/讀取失敗[\s\S]*再試一次/);const n=s.requests.length;s.card('ICC-01');assert.equal(s.requests.length,n);
 s.setFail(false);s.retry();await settle();assert.match(s.card('ICC-01'),/5,000 件/);
 s.setFail(true);s.tick(11*60000);s.card('ICC-01');await settle();assert.match(s.card('ICC-01'),/5,000 件[\s\S]*之前讀到的數字/);
});
test('new year keeps december days and compares against them',async()=>{
 const s=setup({'2026-11':month('2026-11',30),'2026-12':month('2026-12',31),'2027-01':{}},'2027-01-01T04:00:00Z');s.card('ICC-01');await settle();
 assert.deepEqual(s.requests,['2026-11','2026-12','2027-01']);assert.match(s.card('ICC-01'),/12\/31（四）[\s\S]*差不多/);
});
