#!/bin/sh
# Add ES4 and move IRT on the live NAS database.
#
# N5 is the front of IRT. This keeps the two-thirds of IRT nearest N5, and
# inserts ES4 (ES4-01) on the third farthest from N5. It does not change
# IRT's name, records, or any other machine. Running it again is a no-op
# once ES4-01 exists.
#
# Run on the NAS, after the owner approves, from the equipment-manager
# directory (the script cds there itself):
#
#   sh /volume1/docker/equipment-manager/scripts/split-irt-es4.sh
#
# The script first writes a full pg_dump under backups/split-irt-es4-<time>/.
# It talks to the equipment-db container and does not print passwords.
set -eu
script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
cd /volume1/docker/equipment-manager
umask 077
if ! docker inspect equipment-db >/dev/null 2>&1; then
  echo "找不到 equipment-db 容器。請在 NAS 的 /volume1/docker/equipment-manager 執行。" >&2
  exit 1
fi
stamp=$(date +%Y%m%d-%H%M%S)
dir="backups/split-irt-es4-$stamp"
mkdir -p "$dir"
trap 'rm -f "$dir/database.dump.partial"' EXIT
echo "備份資料庫到 $dir/database.dump"
docker exec equipment-db sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$dir/database.dump.partial"
test -s "$dir/database.dump.partial"
mv "$dir/database.dump.partial" "$dir/database.dump"
docker exec equipment-db sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "COPY (SELECT id, name, type, kind, x, z, rotation_y, status, notes FROM equipment WHERE id IN ('"'"'N5-01'"'"', '"'"'IRT-01'"'"', '"'"'ES4-01'"'"') ORDER BY id) TO STDOUT WITH CSV HEADER"' > "$dir/equipment-before.csv"
echo "套用 IRT / ES4 分割"
docker exec -i equipment-db sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < "$script_dir/split-irt-es4.sql"
docker exec equipment-db sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "COPY (SELECT id, name, x, z, rotation_y FROM equipment WHERE id IN ('"'"'N5-01'"'"', '"'"'IRT-01'"'"', '"'"'ES4-01'"'"') ORDER BY id) TO STDOUT WITH CSV HEADER"'
echo "完成。備份在 $dir 。IRT 的維修與故障紀錄沒有搬動；ES4-01 是新的空機台。"
