-- Add the green conveyor (CONV-01, 「輸送帶」) behind dryers #3, #5 and #6.
-- It collects dried linen from the dryers' rear doors.
--
-- The dryers' doors face their local +z, so the rear is the opposite side.
-- The belt is placed from the live NAS positions of DRY-03, DRY-02 and
-- DRY-01: centred on the three, 21 layout units behind them (half a dryer's
-- depth 79px, plus half the belt's depth 27px, plus a small gap; one layout
-- unit is 0.82/2.15 of a map pixel), turned the same way as DRY-02.
--
-- Idempotent: if CONV-01 already exists, this changes nothing.
-- It inserts one row and writes no other equipment row or record.

BEGIN;
LOCK TABLE equipment IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  n integer;
  cx double precision;
  cz double precision;
  r double precision;
  off double precision := (79.0 / 2 + 27.0 / 2) * 0.82 / 2.15 + 1;
BEGIN
  IF EXISTS (SELECT 1 FROM equipment WHERE id = 'CONV-01') THEN
    RAISE NOTICE 'add-dryer-conveyor: CONV-01 already exists; no changes';
    RETURN;
  END IF;

  SELECT count(*), avg(x), avg(z) INTO n, cx, cz
    FROM equipment WHERE id IN ('DRY-03', 'DRY-02', 'DRY-01');
  IF n <> 3 THEN
    RAISE EXCEPTION 'add-dryer-conveyor: expected DRY-03, DRY-02 and DRY-01, found %', n;
  END IF;
  SELECT rotation_y INTO r FROM equipment WHERE id = 'DRY-02';

  INSERT INTO equipment (id, name, type, kind, x, z, rotation_y, status, notes)
  VALUES ('CONV-01', '輸送帶', '周邊設備', 'conveyor',
          cx - sin(r) * off, cz - cos(r) * off, r, '正常',
          '連接烘乾機 #3、#5、#6 後門，運送烘好的布品');
END
$$;

COMMIT;
