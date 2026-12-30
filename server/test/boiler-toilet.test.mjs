import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {machineCategory} from '../inspection-rules.mjs';
import {INVENTORY_MACHINE_MAP} from '../inventory-map.mjs';

const html = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
const sql = await readFile(new URL('../../scripts/split-boiler-add-toilet.sql', import.meta.url), 'utf8');
const initSql = await readFile(new URL('../../db/init.sql', import.meta.url), 'utf8');
const arrayOf = name => JSON.parse(html.match(new RegExp(`const ${name}=(\\[\\[.*?\\]\\]);`))[1]);
const byId = new Map(arrayOf('instances').map(r => [r[7], r]));
const region = new Map(arrayOf('regions').map(r => [r[0], r.slice(1)]));
const overlaps = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

test('the boiler is two machines side by side in the old footprint', () => {
  assert.deepEqual(byId.get('BOILER-01').slice(0, 3), ['鍋爐 1', '周邊設備', 'boiler']);
  assert.deepEqual(byId.get('BOILER-02').slice(0, 3), ['鍋爐 2', '周邊設備', 'boiler']);
  const [a, b] = [region.get('BOILER-01'), region.get('BOILER-02')];
  assert.equal(a[0] + a[2], b[0]);
  assert.deepEqual([a[0], a[1], a[2] + b[2], a[3]], [748, 756, 141, 120]);
  assert.equal((byId.get('BOILER-01')[3] + byId.get('BOILER-02')[3]) / 2, 132);
  for (const id of ['BOILER-01', 'BOILER-02']) {
    assert.equal(machineCategory({id, name: byId.get(id)[0], kind: 'boiler'}), '鍋爐');
  }
  assert.deepEqual(INVENTORY_MACHINE_MAP['鍋爐'], ['BOILER-01', 'BOILER-02']);
});

test('男廁 sits on open floor left of the last L-shaped dryer', () => {
  assert.deepEqual(byId.get('WC-03').slice(0, 3), ['男廁', '周邊設備', 'toilet']);
  const wc = region.get('WC-03');
  for (const [id, r] of region) if (id !== 'WC-03') assert.ok(!overlaps(wc, r), `WC-03 overlaps ${id}`);
  assert.ok(wc[0] + wc[2] < region.get('DRY-05')[0]);
  assert.equal(byId.get('WC-03')[3], byId.get('DRY-05')[3] - 87);
});

async function db(rows) {
  const d = new PGlite();
  await d.exec(initSql);
  await d.exec(`INSERT INTO equipment(id,name,type,kind,x,z,rotation_y,cleaning_cycle_days,maintenance_cycle_days,notes) VALUES ${rows}`);
  return d;
}

test('NAS script splits the live boiler, adds 男廁, and is safe to run twice', async () => {
  const d = await db(`('BOILER-01','鍋爐','周邊設備','boiler',140,170,0,14,90,'舊備註'),
    ('DRY-05','烘乾機','烘乾設備','dryer',70,190,0,30,180,'')`);
  await d.exec(sql);
  const row = async id => (await d.query(`SELECT * FROM equipment WHERE id=$1`, [id])).rows[0];
  const b1 = await row('BOILER-01'), b2 = await row('BOILER-02'), wc = await row('WC-03');
  assert.equal(b1.name, '鍋爐 1');
  assert.equal(b1.notes, '舊備註');
  assert.equal(b2.name, '鍋爐 2');
  assert.equal(b2.cleaning_cycle_days, 14);
  assert.equal(b2.maintenance_cycle_days, 90);
  assert.ok(Math.abs(b1.x - 126.5) < 1e-9 && Math.abs(b2.x - 153.5) < 1e-9);
  assert.equal(b1.z, 170); assert.equal(b2.z, 170);
  assert.deepEqual([wc.name, wc.kind, wc.x, wc.z], ['男廁', 'toilet', -17, 198]);
  await d.exec(`UPDATE equipment SET name='一號鍋爐' WHERE id='BOILER-01'`);
  await d.exec(sql);
  const again = (await d.query(`SELECT id,name,x,z FROM equipment ORDER BY id`)).rows;
  assert.equal(again.length, 4);
  assert.equal(again.find(r => r.id === 'BOILER-01').name, '一號鍋爐');
  assert.ok(Math.abs(again.find(r => r.id === 'BOILER-01').x - 126.5) < 1e-9, 'second run moves nothing');
});

test('NAS script keeps a renamed boiler name and follows its rotation', async () => {
  const d = await db(`('BOILER-01','蒸氣鍋爐','周邊設備','boiler',0,0,${Math.PI / 2},30,180,'')`);
  await d.exec(sql);
  const rows = (await d.query(`SELECT id,name,x,z FROM equipment ORDER BY id`)).rows;
  assert.equal(rows[0].name, '蒸氣鍋爐');
  assert.ok(Math.abs(rows[0].x) < 1e-9 && Math.abs(rows[0].z - 13.5) < 1e-9);
  assert.ok(Math.abs(rows[1].z + 13.5) < 1e-9);
  assert.deepEqual([rows[2].id, rows[2].x, rows[2].z], ['WC-03', -25, 195], 'no DRY-05: default spot');
});

test('each boiler dashboard shows its own cut-out picture', async () => {
  for (const [id, file] of [['BOILER-01', 'boiler-1.png'], ['BOILER-02', 'boiler-2.png']]) {
    assert.ok(html.includes(`'${id}':{src:'assets/${file}'}`), `${id} uses ${file}`);
    const png = await readFile(new URL(`../../assets/${file}`, import.meta.url));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(png[25], 6, `${file} has a transparent background (RGBA)`);
  }
});
