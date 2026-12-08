#!/usr/bin/env bash
# ============================================================
#  Cứu file đính kèm cũ (thời MinIO) sang SeaweedFS
#
#  Dùng khi VPS đã chuyển từ MinIO sang SeaweedFS và file cũ báo NoSuchKey.
#  An toàn: KHÔNG xoá, KHÔNG sửa dữ liệu cũ.
#    1. Sao lưu volume ipaper_minio_data ra /root/*.tgz
#    2. Chép dữ liệu MinIO sang volume tạm ipaper_minio_old (bản sao)
#    3. Chạy MinIO tạm trên bản sao, chép toàn bộ bucket sang SeaweedFS (copy, không sync/xoá)
#    4. Dừng MinIO tạm (giữ lại volume ipaper_minio_old + file backup để phòng hờ)
#
#  Chạy:  cd ~/ipaper && bash deploy/recover-minio-files.sh
# ============================================================
set -euo pipefail
cd "$(dirname "$0")/.."

G='\033[0;32m'; R='\033[0;31m'; C='\033[0;36m'; N='\033[0m'
ok()   { echo -e "${G}✓${N} $1"; }
info() { echo -e "${C}→${N} $1"; }
die()  { echo -e "${R}✗ $1${N}" >&2; exit 1; }

[ -f .env.prod ] || die "Không thấy .env.prod (hãy chạy trong thư mục ~/ipaper)"
# Đọc từng biến (không `source` cả file: dòng kiểu SMTP_FROM=iPaper <a@b> làm bash lỗi cú pháp)
envget() { grep -E "^$1=" .env.prod | tail -1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//' | tr -d '\r'; }
MINIO_USER="$(envget MINIO_USER)"; MINIO_USER="${MINIO_USER:-minioadmin}"
MINIO_PASS="$(envget MINIO_PASS)"
MINIO_BUCKET="$(envget MINIO_BUCKET)"
[ -n "${MINIO_PASS:-}" ] || die "MINIO_PASS trống trong .env.prod"
BUCKET="${MINIO_BUCKET:-ipaper-files}"

SRC_VOL=ipaper_minio_data
OLD_VOL=ipaper_minio_old
NET=ipaper_default
TMP=ipaper_minio_old

docker volume inspect "$SRC_VOL" >/dev/null 2>&1 || die "Không có volume $SRC_VOL"
docker network inspect "$NET" >/dev/null 2>&1 || die "Không có network $NET"
docker ps --format '{{.Names}}' | grep -qx ipaper_minio || die "Container ipaper_minio (SeaweedFS) chưa chạy"

# ---------- 0. Kiểm tra dữ liệu MinIO cũ ----------
info "Kiểm tra dữ liệu MinIO cũ trong $SRC_VOL ..."
docker run --rm -v "$SRC_VOL":/d:ro alpine sh -c "ls -la /d; echo; du -sh /d/$BUCKET /d/.minio.sys 2>/dev/null || true"
if ! docker run --rm -v "$SRC_VOL":/d:ro alpine test -d "/d/$BUCKET" -a -d /d/.minio.sys; then
  die "Không thấy thư mục MinIO cũ (/$BUCKET và /.minio.sys) trong $SRC_VOL — gửi kết quả trên cho Claude."
fi
N_DOCS=$(docker run --rm -v "$SRC_VOL":/d:ro alpine sh -c "ls /d/$BUCKET | wc -l")
ok "Có dữ liệu MinIO cũ: $N_DOCS thư mục hồ sơ"

# ---------- 1. Sao lưu ----------
BK="/root/ipaper_minio_data_backup_$(date +%F_%H%M).tgz"
info "Sao lưu toàn bộ $SRC_VOL -> $BK (có thể mất vài phút) ..."
docker run --rm -v "$SRC_VOL":/d:ro -v /root:/b alpine tar czf "/b/$(basename "$BK")" -C /d .
ok "Đã sao lưu: $(du -h "$BK" | cut -f1)  $BK"

# ---------- 2. Bản sao dữ liệu MinIO ----------
info "Chép dữ liệu MinIO sang volume tạm $OLD_VOL ..."
docker volume create "$OLD_VOL" >/dev/null
docker run --rm -v "$SRC_VOL":/s:ro -v "$OLD_VOL":/t alpine sh -c "rm -rf /t/* /t/.minio.sys; cp -a /s/.minio.sys /s/$BUCKET /t/"
ok "Đã tạo bản sao"

# ---------- 3. Chạy MinIO tạm ----------
MINIO_IMG=$(docker images --format '{{.Repository}}:{{.Tag}}' | grep '^minio/minio:' | head -1 || true)
[ -n "$MINIO_IMG" ] || die "Máy không có image minio/minio nào để đọc dữ liệu cũ"
info "Chạy MinIO tạm ($MINIO_IMG) ..."
docker rm -f "$TMP" >/dev/null 2>&1 || true
docker run -d --name "$TMP" --network "$NET" --network-alias minio-old \
  -e MINIO_ROOT_USER="$MINIO_USER" -e MINIO_ROOT_PASSWORD="$MINIO_PASS" \
  -v "$OLD_VOL":/data "$MINIO_IMG" server /data >/dev/null
trap 'docker rm -f "$TMP" >/dev/null 2>&1 || true' EXIT
sleep 12
docker logs "$TMP" 2>&1 | tail -5

# ---------- 4. Chép sang SeaweedFS ----------
info "Chép bucket $BUCKET: MinIO cũ -> SeaweedFS (chỉ thêm, không xoá) ..."
docker run --rm --network "$NET" \
  -e RCLONE_CONFIG_OLD_TYPE=s3 -e RCLONE_CONFIG_OLD_PROVIDER=Minio \
  -e RCLONE_CONFIG_OLD_ENDPOINT="http://minio-old:9000" \
  -e RCLONE_CONFIG_OLD_ACCESS_KEY_ID="$MINIO_USER" -e RCLONE_CONFIG_OLD_SECRET_ACCESS_KEY="$MINIO_PASS" \
  -e RCLONE_CONFIG_NEW_TYPE=s3 -e RCLONE_CONFIG_NEW_PROVIDER=SeaweedFS \
  -e RCLONE_CONFIG_NEW_ENDPOINT="http://ipaper-minio:8333" \
  -e RCLONE_CONFIG_NEW_ACCESS_KEY_ID="$MINIO_USER" -e RCLONE_CONFIG_NEW_SECRET_ACCESS_KEY="$MINIO_PASS" \
  rclone/rclone:latest copy "old:$BUCKET" "new:$BUCKET" --retries 5 --stats 10s --stats-one-line -v

info "Đếm số file mỗi bên:"
docker run --rm --network "$NET" \
  -e RCLONE_CONFIG_OLD_TYPE=s3 -e RCLONE_CONFIG_OLD_PROVIDER=Minio \
  -e RCLONE_CONFIG_OLD_ENDPOINT="http://minio-old:9000" \
  -e RCLONE_CONFIG_OLD_ACCESS_KEY_ID="$MINIO_USER" -e RCLONE_CONFIG_OLD_SECRET_ACCESS_KEY="$MINIO_PASS" \
  -e RCLONE_CONFIG_NEW_TYPE=s3 -e RCLONE_CONFIG_NEW_PROVIDER=SeaweedFS \
  -e RCLONE_CONFIG_NEW_ENDPOINT="http://ipaper-minio:8333" \
  -e RCLONE_CONFIG_NEW_ACCESS_KEY_ID="$MINIO_USER" -e RCLONE_CONFIG_NEW_SECRET_ACCESS_KEY="$MINIO_PASS" \
  --entrypoint sh rclone/rclone:latest -c "echo -n 'MinIO cu : '; rclone size old:$BUCKET; echo -n 'SeaweedFS: '; rclone size new:$BUCKET"

ok "XONG. Mở lại hồ sơ cũ để xem file. Backup giữ ở $BK, volume $OLD_VOL giữ lại để phòng hờ."
