import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {machineCategory} from '../inspection-rules.mjs';

const html = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
const sql = await readFile(new URL('../../scripts/add-dryer-conveyor.sql', import.meta.url), 'utf8');
const UNIT = 0.82 / 2.15; // layout units per map pixel
const OFFSET = (79 / 2 + 27 / 2) * UNIT + 1;

function arrayOf(name) {
  const m = html.match(new RegExp(`const ${name}=(\\[\\[.*?\\]\\]);`));
  return JSON.parse(m[1].replace(/'/g, '"'));
}

test('the map has one conveyor behind dryers #3, #5 and #6, away from their doors', () => {
  const byId = new Map(arrayOf('instances').map(row => [row[7], row]));
  const region = new Map(arrayOf('regions').map(row => [row[0], row.slice(1)]));
  const conv = byId.get('CONV-01');
  assert.deepEqual(conv.slice(0, 3), ['輸送帶', '周邊設備', 'conveyor']);
  assert.equal(conv[6], '一樓');
  const dryers = ['DRY-03', 'DRY-02', 'DRY-01'].map(id => byId.get(id));
  // Dryer doors face +z, so the belt sits at smaller z, centred on the three.
  assert.equal(conv[3], dryers.reduce((a, d) => a + d[3], 0) / 3);
  assert.ok(Math.abs(conv[5] - (dryers[0][5] - OFFSET)) < 1);
  // On the flat map it spans the three dryers just above them.
  const [x, y, w, h] = region.get('CONV-01');
  assert.ok(x <= region.get('DRY-03')[0] && x + w >= region.get('DRY-01')[0] + region.get('DRY-01')[2]);
  assert.ok(y + h <= region.get('DRY-03')[1] + 1);
  // Not a dryer: it gets no dryer inspection items.
  assert.equal(machineCategory({id: 'CONV-01', name: conv[0], kind: conv[2]}), '');
});

test('NAS script adds CONV-01 from the live dryer positions and is safe to run twice', async () => {
  const db = new PGlite();
  await db.exec(await readFile(new URL('../../db/init.sql', import.meta.url), 'utf8'));
  // The dryers were moved on the NAS; the belt follows them, not the defaults.
  await db.exec(`INSERT INTO equipment(id,name,type,kind,x,z,rotation_y) VALUES
    ('DRY-03','烘乾機 #3','烘乾設備','dryer',70,110,0),
    ('DRY-02','烘乾機 #5','烘乾設備','dryer',100,110,0),
    ('DRY-01','烘乾機 #6','烘乾設備','dryer',130,110,0),
    ('N5-01','N5','燙床設備','lineN5',1,2,0)`);
  const before = (await db.query(`SELECT id,x,z,updated_at::text FROM equipment ORDER BY id`)).rows;
  await db.exec(sql);
  const conv = (await db.query(`SELECT * FROM equipment WHERE id='CONV-01'`)).rows[0];
  assert.equal(conv.name, '輸送帶');
  assert.equal(conv.kind, 'conveyor');
  assert.equal(conv.type, '周邊設備');
  assert.ok(Math.abs(conv.x - 100) < 1e-9);
  assert.ok(Math.abs(conv.z - (110 - OFFSET)) < 1e-9);
  assert.equal(conv.rotation_y, 0);
  const others = (await db.query(`SELECT id,x,z,updated_at::text FROM equipment WHERE id<>'CONV-01' ORDER BY id`)).rows;
  assert.deepEqual(others, before, 'no other machine is touched');
  await db.exec(`UPDATE equipment SET name='輸送帶（已改名）' WHERE id='CONV-01'`);
  await db.exec(sql);
  const again = (await db.query(`SELECT name FROM equipment WHERE id='CONV-01'`)).rows;
  assert.deepEqual(again, [{name: '輸送帶（已改名）'}], 'second run changes nothing');
});

test('NAS script follows a rotated dryer row and stops if a dryer is missing', async () => {
  const db = new PGlite();
  await db.exec(await readFile(new URL('../../db/init.sql', import.meta.url), 'utf8'));
  const r = Math.PI / 2;
  await db.exec(`INSERT INTO equipment(id,name,type,kind,x,z,rotation_y) VALUES
    ('DRY-03','a','烘乾設備','dryer',0,0,${r}),('DRY-02','b','烘乾設備','dryer',0,30,${r}),('DRY-01','c','烘乾設備','dryer',0,60,${r})`);
  await db.exec(sql);
  const conv = (await db.query(`SELECT x,z,rotation_y FROM equipment WHERE id='CONV-01'`)).rows[0];
  // Doors face +x when turned 90°, so the belt is on the -x side.
  assert.ok(Math.abs(conv.x + OFFSET) < 1e-9);
  assert.ok(Math.abs(conv.z - 30) < 1e-9);
  const db2 = new PGlite();
  await db2.exec(await readFile(new URL('../../db/init.sql', import.meta.url), 'utf8'));
  await db2.exec(`INSERT INTO equipment(id,name,type,kind) VALUES ('DRY-03','a','烘乾設備','dryer')`);
  await assert.rejects(() => db2.exec(sql), /expected DRY-03, DRY-02 and DRY-01/);
  await db2.exec('ROLLBACK');
  assert.equal((await db2.query(`SELECT 1 FROM equipment WHERE id='CONV-01'`)).rows.length, 0);
});
