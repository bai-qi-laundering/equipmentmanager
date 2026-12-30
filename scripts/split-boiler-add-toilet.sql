-- Split the boiler into 鍋爐 1 (BOILER-01) and 鍋爐 2 (BOILER-02), and add 男廁 (WC-03).
--
-- Boiler: the old footprint (141px wide on the map) becomes two halves side
-- by side. BOILER-01 keeps its id, records and settings, is renamed 鍋爐 1
-- (only if it is still called 鍋爐) and moves half a step left; BOILER-02
-- goes half a step right, turned the same way. Half a step is 35.5 map px,
-- 13.5 layout units (one unit is 0.82/2.15 of a map pixel).
--
-- 男廁: on the open floor left of the last L-shaped dryer (DRY-05), 87 units
-- left of it and 8 units toward the front, as on the map.
--
-- Idempotent: each part is skipped when its new row already exists.

BEGIN;
LOCK TABLE equipment IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  b equipment%ROWTYPE;
  d double precision := 13.5;
  dx double precision := -25;
  dz double precision := 195;
BEGIN
  IF EXISTS (SELECT 1 FROM equipment WHERE id = 'BOILER-02') THEN
    RAISE NOTICE 'split-boiler: BOILER-02 already exists; boiler unchanged';
  ELSE
    SELECT * INTO b FROM equipment WHERE id = 'BOILER-01';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'split-boiler: BOILER-01 not found';
    END IF;
    UPDATE equipment SET
      name = CASE WHEN name = '鍋爐' THEN '鍋爐 1' ELSE name END,
      x = b.x - cos(b.rotation_y) * d,
      z = b.z + sin(b.rotation_y) * d,
      updated_at = now()
    WHERE id = 'BOILER-01';
    INSERT INTO equipment (id, name, type, kind, x, z, rotation_y, status,
                           cleaning_cycle_days, maintenance_cycle_days, notes)
    VALUES ('BOILER-02', '鍋爐 2', b.type, 'boiler',
            b.x + cos(b.rotation_y) * d, b.z - sin(b.rotation_y) * d, b.rotation_y, '正常',
            b.cleaning_cycle_days, b.maintenance_cycle_days, '');
  END IF;

  IF EXISTS (SELECT 1 FROM equipment WHERE id = 'WC-03') THEN
    RAISE NOTICE 'add-toilet: WC-03 already exists; no changes';
  ELSE
    SELECT x - 87, z + 8 INTO dx, dz FROM equipment WHERE id = 'DRY-05';
    IF dx IS NULL THEN dx := -25; dz := 195; END IF;
    INSERT INTO equipment (id, name, type, kind, x, z, rotation_y, status, notes)
    VALUES ('WC-03', '男廁', '周邊設備', 'toilet', dx, dz, 0, '正常', '');
  END IF;
END
$$;

COMMIT;
