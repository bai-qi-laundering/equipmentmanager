import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {equipmentForMachine} from '../inventory-map.mjs';
import {machineCategory} from '../inspection-rules.mjs';

const html = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
const sql = await readFile(new URL('../../scripts/split-irt-es4.sql', import.meta.url), 'utf8');
const FULL = 291;
const LEN = FULL * 0.82 / 2.15;

function arrayOf(name) {
  const m = html.match(new RegExp(`const ${name}=(\\[\\[.*?\\]\\]);`));
  return JSON.parse(m[1].replace(/'/g, '"'));
}

test('map splits only the rear third of IRT, away from N5', () => {
  const instances = arrayOf('instances');
  const regions = arrayOf('regions');
  const byId = new Map(instances.map(row => [row[7], row]));
  const region = new Map(regions.map(row => [row[0], row.slice(1)]));
  assert.equal(instances.length, 42);
  assert.equal(regions.length, 42);
  const irt = byId.get('IRT-01');
  const es4 = byId.get('ES4-01');
  const n5 = byId.get('N5-01');
  assert.equal(irt[0], 'IRT');
  assert.equal(irt[2], 'lineIRT');
  assert.equal(es4[0], 'ES4');
  assert.equal(es4[1], '燙床設備');
  assert.equal(es4[2], 'lineES4');
  assert.equal(es4[6], '一樓');
  assert.equal(es4[8], irt[8]);
  assert.equal(n5[2], 'lineN5');
  // N5 is the front: smaller layout z. IRT moves toward it by L/6; ES4 sits L/3 the other way.
  assert.ok(n5[5] < irt[5]);
  assert.equal(irt[3], 0);
  assert.equal(es4[3], 0);
  assert.equal(irt[4], 0);
  assert.equal(es4[4], 0);
  assert.ok(Math.abs(irt[5] - (-53 - LEN / 6)) < 1e-9);
  assert.ok(Math.abs(es4[5] - (-53 + LEN / 3)) < 1e-9);
  assert.deepEqual(region.get('N5-01'), [456, 162, 91, 224]);
  assert.deepEqual(region.get('IRT-01'), [456, 387, 94, 194]);
  assert.deepEqual(region.get('ES4-01'), [456, 581, 94, 97]);
  const irtBox = region.get('IRT-01');
  const es4Box = region.get('ES4-01');
  assert.equal(irtBox[1] + irtBox[3], es4Box[1]);
  assert.equal(irtBox[3] + es4Box[3], FULL);
  assert.equal(irtBox[3] / FULL, 2 / 3);
  assert.equal(es4Box[0], irtBox[0]);
  assert.equal(es4Box[2], irtBox[2]);
  // The shared edge is the original footprint: 387 through 678, still x 456 width 94.
  assert.equal(irtBox[1], 387);
  assert.equal(es4Box[1] + es4Box[3], 678);
  const others = [...region.keys()].filter(id => id !== 'IRT-01' && id !== 'ES4-01');
  assert.equal(others.length, 40);
  for (const id of others) {
    const [x, y, w, h] = region.get(id);
    const overlaps = x < es4Box[0] + es4Box[2] && x + w > es4Box[0] && y < es4Box[1] + es4Box[3] && y + h > es4Box[1];
    assert.equal(overlaps, false, id);
  }
  assert.match(html, /lineES4/);
  assert.match(html, /lineES4:\{src:'assets\/finishing\.png'\}/);
});

test('ES4 is its own machine for parts and checklists; IRT keeps its category', () => {
  assert.deepEqual(equipmentForMachine('撐開機ES4'), ['ES4-01']);
  assert.deepEqual(equipmentForMachine('撐開機ES3'), ['IRT-01']);
  assert.deepEqual(equipmentForMachine('撐開機ES4B'), ['SMF-01']);
  assert.equal(machineCategory({id: 'ES4-01', name: 'ES4', kind: 'lineES4'}), '');
  assert.equal(machineCategory({id: 'IRT-01', name: 'IRT', kind: 'lineIRT'}), 'IRT');
});

test('NAS migration adds ES4, shifts only IRT, and can be run twice', async () => {
  const db = new PGlite();
  await db.exec(await readFile(new URL('../../db/init.sql', import.meta.url), 'utf8'));
  await db.exec(`CREATE TABLE IF NOT EXISTS equipment_repairs(
    equipment_id TEXT NOT NULL, id TEXT NOT NULL, data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(equipment_id, id))`);
  await db.exec(`INSERT INTO equipment(id,name,type,kind,x,z,rotation_y,status,notes,cleaning_cycle_days,maintenance_cycle_days)
    VALUES
    ('N5-01','N5','燙床設備','lineN5',0,-125,1.57079632679,'正常','n5 note',30,180),
    ('IRT-01','IRT','燙床設備','lineIRT',0,-53,1.57079632679,'維修中','keep me',14,90),
    ('VERT-01','直式洗衣機 #8','洗衣設備','vertical',193,-101,0,'正常','',30,180)`);
  await db.exec(`INSERT INTO equipment_repairs(equipment_id,id,data) VALUES
    ('IRT-01','old-1','{"id":"old-1","issue":"皮帶","type":"故障"}'::jsonb),
    ('VERT-01','v-1','{"id":"v-1","issue":"其他"}'::jsonb)`);
  const before = await db.query(`SELECT name, notes, status, cleaning_cycle_days, rotation_y FROM equipment WHERE id='IRT-01'`);
  await db.exec(sql);
  const irt = (await db.query(`SELECT * FROM equipment WHERE id='IRT-01'`)).rows[0];
  const es4 = (await db.query(`SELECT * FROM equipment WHERE id='ES4-01'`)).rows[0];
  const n5 = (await db.query(`SELECT x,z,name,notes FROM equipment WHERE id='N5-01'`)).rows[0];
  const vert = (await db.query(`SELECT x,z,name FROM equipment WHERE id='VERT-01'`)).rows[0];
  assert.equal(irt.name, before.rows[0].name);
  assert.equal(irt.notes, 'keep me');
  assert.equal(irt.status, '維修中');
  assert.equal(irt.cleaning_cycle_days, 14);
  assert.equal(Number(irt.rotation_y), before.rows[0].rotation_y);
  assert.equal(irt.kind, 'lineIRT');
  assert.ok(Math.abs(irt.x - 0) < 1e-9);
  assert.ok(Math.abs(irt.z - (-53 - LEN / 6)) < 1e-6);
  assert.equal(es4.id, 'ES4-01');
  assert.equal(es4.name, 'ES4');
  assert.equal(es4.type, '燙床設備');
  assert.equal(es4.kind, 'lineES4');
  assert.equal(es4.status, '正常');
  assert.equal(es4.notes, '');
  assert.ok(Math.abs(es4.z - (-53 + LEN / 3)) < 1e-6);
  assert.equal(Number(es4.rotation_y), Number(irt.rotation_y));
  assert.ok(es4.z > irt.z);
  assert.equal(n5.name, 'N5');
  assert.equal(n5.notes, 'n5 note');
  assert.equal(Number(n5.z), -125);
  assert.equal(vert.name, '直式洗衣機 #8');
  assert.equal(Number(vert.x), 193);
  const repairs = await db.query(`SELECT id, data->>'issue' AS issue FROM equipment_repairs ORDER BY id`);
  assert.deepEqual(repairs.rows.map(row => [row.id, row.issue]), [['old-1', '皮帶'], ['v-1', '其他']]);
  const zAfter = irt.z;
  await db.exec(sql);
  const again = (await db.query(`SELECT z FROM equipment WHERE id='IRT-01'`)).rows[0];
  const count = (await db.query(`SELECT count(*)::int AS n FROM equipment WHERE id='ES4-01'`)).rows[0];
  assert.equal(Number(again.z), Number(zAfter));
  assert.equal(count.n, 1);
  await db.close();
});
