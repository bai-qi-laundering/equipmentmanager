// 庫存系統「使用機器」→ 設備看板設備編號。同機型多台時，每台都會列出同一份零件（庫存量共用同一個數字）。
// 沒列在這裡的使用機器（例如 電料、熨斗、其他、請選擇、烘乾機PF-60）不會掛到任何設備下。
export const INVENTORY_MACHINE_MAP={
 '洗衣機NEO-100':['VERT-01','VERT-02','VERT-03','VERT-05','VERT-06','VERT-07','VERT-08','WASH-EXTRA-01'],
 '洗衣機IWE-50':['W50-01'],
 '洗衣機IWE-35':['W35-01'],
 '烘乾機PFX-120':['DRY-01','DRY-02','DRY-03','DRY-04','DRY-05'],
 '滾輪平燙機IRT-33UA':['IRT-01'],
 '撐開機ES3':['IRT-01'],
 '撐開機ES4':['ES4-01'],
 '撐開機ES4B':['SMF-01'],
 'SMF-14-30':['SMF-01'],
 '堆疊機N5':['N5-01'],
 '浴巾摺疊機TB-30K':['30K-01'],
 '浴巾摺疊機TB-60K':['60K-01'],
 '浴巾摺疊機TB-80K':['80K-01'],
 '襯衫機LP-550':['SHIRT-01'],
 '壓板機PP-130RJ-V3':['EQ-1'],
 '乾洗機':['DRYCLEAN-01'],
 '鍋爐':['BOILER-01','BOILER-02'],
 '蒸氣類':['BOILER-01','BOILER-02'],
 '水設備':['WATER-01']
};
const machineKey=v=>String(v||'').replace(/\s+/g,'').toLowerCase();
const byKey=new Map(Object.entries(INVENTORY_MACHINE_MAP).map(([k,ids])=>[machineKey(k),ids]));
export function equipmentForMachine(machine){return byKey.get(machineKey(machine))||[];}
