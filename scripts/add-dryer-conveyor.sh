#!/bin/sh
# Add the conveyor behind dryers #3, #5 and #6 (CONV-01) on the live NAS database.
#
# Run on the NAS, after the owner approves:
#
#   sh /volume1/docker/equipment-manager/scripts/add-dryer-conveyor.sh
#
# The script first writes a full pg_dump under backups/add-dryer-conveyor-<time>/.
# Running it again is a no-op once CONV-01 exists.
set -eu
script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
cd /volume1/docker/equipment-manager
umask 077
if ! docker ps >/dev/null 2>&1; then
  echo "沒有權限使用 docker。請在指令前面加上 sudo 再執行一次。" >&2
  exit 1
fi
if ! docker inspect equipment-db >/dev/null 2>&1; then
  echo "找不到 equipment-db 容器。請在 NAS 的 /volume1/docker/equipment-manager 執行。" >&2
  exit 1
fi
stamp=$(date +%Y%m%d-%H%M%S)
dir="backups/add-dryer-conveyor-$stamp"
mkdir -p "$dir"
trap 'rm -f "$dir/database.dump.partial"' EXIT
echo "備份資料庫到 $dir/database.dump"
docker exec equipment-db sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$dir/database.dump.partial"
test -s "$dir/database.dump.partial"
mv "$dir/database.dump.partial" "$dir/database.dump"
echo "新增輸送帶 CONV-01"
docker exec -i equipment-db sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < "$script_dir/add-dryer-conveyor.sql"
docker exec equipment-db sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "COPY (SELECT id, name, x, z, rotation_y FROM equipment WHERE id IN ('"'"'DRY-03'"'"', '"'"'DRY-02'"'"', '"'"'DRY-01'"'"', '"'"'CONV-01'"'"') ORDER BY id) TO STDOUT WITH CSV HEADER"'
echo "完成。備份在 $dir 。"
