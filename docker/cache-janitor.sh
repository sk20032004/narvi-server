#!/bin/sh
# 服务端缓存兜底守护：定时按「最旧文件优先」清理 /data/cache 与 /data/temp，
# 保证缓存文件夹不会无限增长。下载资产 /data/downloads 与数据库永不触碰。
# 上限由 CACHE_LIMIT_MB（compose/.env）控制，网页设置里的前端自动清理是另一层保障。
set -u

LIMIT_MB=${CACHE_LIMIT_MB:-512}
INTERVAL=${CACHE_CLEAN_INTERVAL:-600}
LIMIT_BYTES=$((LIMIT_MB * 1024 * 1024))
TARGET_BYTES=$((LIMIT_BYTES * 9 / 10))

clean_once() {
  total=$(du -sb /data/cache /data/temp 2>/dev/null | awk '{s+=$1} END{print s+0}')
  [ -z "$total" ] && return 0
  if [ "$total" -le "$LIMIT_BYTES" ]; then return 0; fi
  need=$((total - TARGET_BYTES))
  echo "[cache-janitor] cache=${total}B limit=${LIMIT_BYTES}B, trimming ${need}B (oldest first)"
  find /data/cache /data/temp -type f -printf '%T@\t%s\t%p\n' 2>/dev/null \
    | sort -n \
    | awk -F'\t' -v need="$need" 'need>0 { print $3; need-=$2; if (need<=0) exit }' \
    | while IFS= read -r f; do rm -f -- "$f" 2>/dev/null || true; done
  find /data/cache /data/temp -mindepth 1 -type d -empty -delete 2>/dev/null || true
  echo "[cache-janitor] done, remaining=$(du -sb /data/cache /data/temp 2>/dev/null | awk '{s+=$1} END{print s+0}')B"
}

# 运维用：--once 立即执行一次清理后退出（可用 docker exec -e CACHE_LIMIT_MB=... 覆盖上限）
if [ "${1:-}" = "--once" ]; then clean_once; exit 0; fi

(
  sleep 30
  clean_once
  while :; do
    sleep "$INTERVAL"
    clean_once
  done
) &

exec /usr/local/bin/breeze-server "$@"
