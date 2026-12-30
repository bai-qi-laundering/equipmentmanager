#!/bin/sh
# Split the boiler into 鍋爐 1 and 鍋爐 2 (BOILER-02) and add 男廁 (WC-03) on the live NAS database.
#
# Run on the NAS, after the owner approves:
#
#   sh /volume1/docker/equipment-manager/scripts/split-boiler-add-toilet.sh
#
# The script first writes a full pg_dump under backups/split-boiler-add-toilet-<time>/.
# Running it again is a no-op once BOILER-02 and WC-03 exist.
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
dir="backups/split-boiler-add-toilet-$stamp"
mkdir -p "$dir"
trap 'rm -f "$dir/database.dump.partial"' EXIT
echo "備份資料庫到 $dir/database.dump"
docker exec equipment-db sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$dir/database.dump.partial"
test -s "$dir/database.dump.partial"
mv "$dir/database.dump.partial" "$dir/database.dump"
echo "拆分鍋爐 1、鍋爐 2，新增男廁"
docker exec -i equipment-db sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < "$script_dir/split-boiler-add-toilet.sql"
docker exec equipment-db sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "COPY (SELECT id, name, x, z, rotation_y FROM equipment WHERE id IN ('"'"'BOILER-01'"'"', '"'"'BOILER-02'"'"', '"'"'DRY-05'"'"', '"'"'WC-03'"'"') ORDER BY id) TO STDOUT WITH CSV HEADER"'
echo "完成。備份在 $dir 。"
