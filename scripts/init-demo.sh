#!/bin/sh
# 在项目根目录运行。只为本机演示生成随机凭据，不启动服务、不覆盖已有文件。
set -eu
cd "$(dirname "$0")/.."
if [ -e .env ] || [ -L .env ]; then
  echo '已有 .env，未更改。请核对其内容后直接启动 Compose。' >&2
  exit 1
fi
if [ "$#" -gt 2 ]; then echo '用法：sh scripts/init-demo.sh [网站端口] [邮箱端口]' >&2; exit 1; fi
http=${1:-8088}
mail=${2:-8025}
for port in "$http" "$mail"; do
  case $port in ''|*[!0-9]*|0*|??????*) echo '请输入 1 至 65535 的端口号。' >&2; exit 1;; esac
  if [ "$port" -gt 65535 ]; then echo '端口超出范围。' >&2; exit 1; fi
done
if [ "$http" = "$mail" ]; then echo '网站和邮箱端口不能相同。' >&2; exit 1; fi
umask 077
tmp=$(mktemp .env.tmp.XXXXXX)
trap 'rm -f "$tmp"' EXIT
while IFS= read -r line || [ -n "$line" ]; do
  case $line in
    DB_OWNER_PASSWORD=*|DB_PASSWORD=*|MINIO_ROOT_PASSWORD=*|MINIO_APP_SECRET_KEY=*|JWT_SECRET=*)
      secret=$(openssl rand -hex 32)
      line="${line%%=*}=$secret" ;;
    HTTP_PORT=*) line="HTTP_PORT=127.0.0.1:$http" ;;
    MAILPIT_PORT=*) line="MAILPIT_PORT=$mail" ;;
    APP_BASE_URL=*) line="APP_BASE_URL=http://127.0.0.1:$http" ;;
  esac
  printf '%s\n' "$line"
done <template.env >"$tmp"
ln "$tmp" .env
printf '已生成本机演示配置。运行 docker compose up -d --build 后访问：\n网站 http://127.0.0.1:%s/   手机 H5 http://127.0.0.1:%s/m/   邮箱 http://127.0.0.1:%s/\n' "$http" "$http" "$mail"
