#!/usr/bin/env bash
# Breeze Web 容器管理脚本（在部署目录下执行）
set -euo pipefail
cd "$(dirname "$0")"

run() {
  if docker info >/dev/null 2>&1; then "$@"; else sudo "$@"; fi
}

case "${1:-status}" in
  up)        run docker compose up -d ;;
  down)      run docker compose down ;;
  restart)   run docker compose restart "${@:2}" ;;
  build)     run docker compose build "${@:2}" ;;
  logs)      run docker compose logs -f --tail=200 "${@:2}" ;;
  status|ps) run docker compose ps ;;
  health)    curl -fsS http://127.0.0.1:${API_PORT:-18081}/api/v1/health; echo ;;
  *)
    echo "用法: $0 {up|down|restart [服务]|build [服务]|logs [服务]|status|health}"
    exit 1 ;;
esac
