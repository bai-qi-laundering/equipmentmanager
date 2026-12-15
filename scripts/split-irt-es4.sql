-- Split the live IRT footprint. N5 is the front of IRT, so the rear is the
-- end of IRT's long axis farthest from N5. IRT keeps the two-thirds nearest
-- N5; the rear third becomes a new machine ES4 (id ES4-01).
--
-- Idempotent: if ES4-01 already exists, this changes nothing.
-- It updates only equipment.x and equipment.z for IRT-01, then inserts ES4-01.
-- IRT's name, kind, rotation, notes, status, dates, and equipment_repairs stay
-- as they are. No other equipment row is written.
--
-- The shift is in the same layout units the 3D map uses. The original IRT
-- hotspot is 291px along its long axis, and one layout unit is
-- 0.82/2.15 of a pixel (PIXEL_TO_SCENE / LAYOUT_TO_SCENE).

BEGIN;
LOCK TABLE equipment IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  irt equipment%ROWTYPE;
  n5x double precision;
  n5z double precision;
  ux double precision;
  uz double precision;
  vx double precision;
  vz double precision;
  dot double precision;
  len double precision := 291.0 * 0.82 / 2.15;
  repairs_before integer;
  repairs_after integer;
  drifted integer;
BEGIN
  IF EXISTS (SELECT 1 FROM equipment WHERE id = 'ES4-01') THEN
    RAISE NOTICE 'split-irt-es4: ES4-01 already exists; no changes';
    RETURN;
  END IF;

  SELECT * INTO irt FROM equipment WHERE id = 'IRT-01' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'split-irt-es4: IRT-01 is not in equipment';
  END IF;
  SELECT x, z INTO n5x, n5z FROM equipment WHERE id = 'N5-01';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'split-irt-es4: N5-01 is not in equipment';
  END IF;

  CREATE TEMP TABLE split_irt_guard ON COMMIT DROP AS
    SELECT id, name, type, kind, x, z, rotation_y, status, notes,
           cleaning_last_date, cleaning_cycle_days, maintenance_last_date,
           maintenance_cycle_days, commissioned_date
    FROM equipment
    WHERE id <> 'IRT-01';
  CREATE TEMP TABLE split_irt_self ON COMMIT DROP AS
    SELECT name, type, kind, rotation_y, status, notes,
           cleaning_last_date, cleaning_cycle_days, maintenance_last_date,
           maintenance_cycle_days, commissioned_date
    FROM equipment
    WHERE id = 'IRT-01';
  CREATE TEMP TABLE split_irt_repairs ON COMMIT DROP AS
    SELECT equipment_id, id, data::text AS data FROM equipment_repairs;

  -- Local +X of the mesh is (cos θ, -sin θ) in layout x/z. Flip it so the
  -- front points toward N5, then step along that axis.
  ux := cos(irt.rotation_y);
  uz := -sin(irt.rotation_y);
  vx := n5x - irt.x;
  vz := n5z - irt.z;
  dot := ux * vx + uz * vz;
  IF dot < 0 THEN
    ux := -ux;
    uz := -uz;
    dot := -dot;
  END IF;
  IF dot < 0.001 THEN
    RAISE EXCEPTION 'split-irt-es4: N5 is not on IRT''s long axis (dot=%)', dot;
  END IF;

  SELECT count(*) INTO repairs_before FROM equipment_repairs WHERE equipment_id = 'IRT-01';

  UPDATE equipment
     SET x = irt.x + ux * (len / 6.0),
         z = irt.z + uz * (len / 6.0),
         updated_at = clock_timestamp()
   WHERE id = 'IRT-01';

  INSERT INTO equipment (
    id, name, type, kind, x, z, rotation_y, status,
    cleaning_cycle_days, maintenance_cycle_days, notes
  ) VALUES (
    'ES4-01', 'ES4', '燙床設備', 'lineES4',
    irt.x - ux * (len / 3.0),
    irt.z - uz * (len / 3.0),
    irt.rotation_y,
    '正常', 30, 180, ''
  );

  SELECT count(*) INTO repairs_after FROM equipment_repairs WHERE equipment_id = 'IRT-01';
  IF repairs_before IS DISTINCT FROM repairs_after THEN
    RAISE EXCEPTION 'split-irt-es4: IRT repair count changed';
  END IF;

  SELECT count(*) INTO drifted
  FROM split_irt_guard g
  JOIN equipment e ON e.id = g.id
  WHERE e.name IS DISTINCT FROM g.name
     OR e.type IS DISTINCT FROM g.type
     OR e.kind IS DISTINCT FROM g.kind
     OR e.x IS DISTINCT FROM g.x
     OR e.z IS DISTINCT FROM g.z
     OR e.rotation_y IS DISTINCT FROM g.rotation_y
     OR e.status IS DISTINCT FROM g.status
     OR e.notes IS DISTINCT FROM g.notes
     OR e.cleaning_last_date IS DISTINCT FROM g.cleaning_last_date
     OR e.cleaning_cycle_days IS DISTINCT FROM g.cleaning_cycle_days
     OR e.maintenance_last_date IS DISTINCT FROM g.maintenance_last_date
     OR e.maintenance_cycle_days IS DISTINCT FROM g.maintenance_cycle_days
     OR e.commissioned_date IS DISTINCT FROM g.commissioned_date;
  IF drifted <> 0 THEN
    RAISE EXCEPTION 'split-irt-es4: a machine other than IRT changed';
  END IF;

  SELECT count(*) INTO drifted
  FROM split_irt_self g
  JOIN equipment e ON e.id = 'IRT-01'
  WHERE e.name IS DISTINCT FROM g.name
     OR e.type IS DISTINCT FROM g.type
     OR e.kind IS DISTINCT FROM g.kind
     OR e.rotation_y IS DISTINCT FROM g.rotation_y
     OR e.status IS DISTINCT FROM g.status
     OR e.notes IS DISTINCT FROM g.notes
     OR e.cleaning_last_date IS DISTINCT FROM g.cleaning_last_date
     OR e.cleaning_cycle_days IS DISTINCT FROM g.cleaning_cycle_days
     OR e.maintenance_last_date IS DISTINCT FROM g.maintenance_last_date
     OR e.maintenance_cycle_days IS DISTINCT FROM g.maintenance_cycle_days
     OR e.commissioned_date IS DISTINCT FROM g.commissioned_date;
  IF drifted <> 0 THEN
    RAISE EXCEPTION 'split-irt-es4: IRT changed something other than its position';
  END IF;

  SELECT count(*) INTO drifted
  FROM (
    SELECT equipment_id, id, data::text AS data FROM equipment_repairs
    EXCEPT
    SELECT equipment_id, id, data FROM split_irt_repairs
    UNION ALL
    SELECT equipment_id, id, data FROM split_irt_repairs
    EXCEPT
    SELECT equipment_id, id, data::text AS data FROM equipment_repairs
  ) extra;
  IF drifted <> 0 THEN
    RAISE EXCEPTION 'split-irt-es4: repair rows changed';
  END IF;
END $$;

COMMIT;
