#!/usr/bin/env bash
#
# 从 GitHub 拉取最新镜像并更新 DustNote（ghcr.io 预构建镜像部署）
#
# 用法（在部署目录执行即可，脚本会自己定位仓库根的 compose 与 .env）：
#   bash deploy/update-ghcr.sh              # 查 GitHub 最新 release → 改 .env → pull → 重建 → 校验
#   bash deploy/update-ghcr.sh 2.5.56       # 指定版本
#   bash deploy/update-ghcr.sh --check      # 只对比当前/最新版本，不做任何变更
#
# 行为：
#   1. 从 https://api.github.com/repos/<repo>/releases/latest 取最新 tag（可用 GITHUB_TOKEN 提升限额）
#   2. 校验该版本的镜像 tag 在 ghcr.io 上确实存在，不存在就停手（不猜、不回退到 latest）
#   3. 把 .env 的 IMAGE_TAG 与 SERVER_VERSION 改成该版本
#   4. docker compose pull → up -d → 等 /api/v1/health 报出目标版本
#   5. 起不来就把 .env 改回原版本并重建旧容器，退出码 1
#
# 可用环境变量：COMPOSE_FILE / ENV_FILE / DUSTNOTE_REPO / DUSTNOTE_IMAGE / GITHUB_TOKEN
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT_DIR=$(cd "${SCRIPT_DIR}/.." && pwd)
REPO="${DUSTNOTE_REPO:-Hermitweb/dustnote}"
IMAGE="${DUSTNOTE_IMAGE:-ghcr.io/hermitweb/dustnote}"
IMAGE_REPO="${IMAGE#*/}"
COMPOSE_FILE="${COMPOSE_FILE:-${ROOT_DIR}/docker-compose.ghcr.yml}"
ENV_FILE="${ENV_FILE:-${ROOT_DIR}/.env}"

log() { printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*"; }
die() {
  printf '[FAIL] %s\n' "$*" >&2
  exit 1
}

usage() {
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
}

CHECK_ONLY=0
TARGET_ARG=""
for a in "$@"; do
  case "$a" in
    --check) CHECK_ONLY=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    -*) die "未知参数: $a（--help 看用法）" ;;
    *) TARGET_ARG="$a" ;;
  esac
done

[ -f "$COMPOSE_FILE" ] || die "找不到 compose 文件: $COMPOSE_FILE（在部署目录执行，或设置 COMPOSE_FILE）"
[ -f "$ENV_FILE" ] || die "找不到环境文件: $ENV_FILE（先 cp .env.example .env 并填写 JWT_SECRET）"
command -v docker >/dev/null 2>&1 || die "没有 docker"
docker compose version >/dev/null 2>&1 || die "需要 docker compose v2"
command -v curl >/dev/null 2>&1 || die "没有 curl"

env_get() {
  # 读取 .env 里某个键的当前值（没有则输出空）
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -1
}

env_set() {
  # 有则改，无则追加
  if grep -q "^$1=" "$ENV_FILE"; then
    sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"
  else
    printf '\n%s=%s\n' "$1" "$2" >>"$ENV_FILE"
  fi
}

latest_version() {
  local api="https://api.github.com/repos/${REPO}/releases/latest"
  local json tag
  if [ -n "${GITHUB_TOKEN:-}" ]; then
    json=$(curl -fsSL --max-time 20 -H "Authorization: Bearer ${GITHUB_TOKEN}" \
      -H 'Accept: application/vnd.github+json' "$api") ||
      die "查询 GitHub 最新 release 失败（网络/限额？可设 GITHUB_TOKEN 后重试）"
  else
    json=$(curl -fsSL --max-time 20 -H 'Accept: application/vnd.github+json' "$api") ||
      die "查询 GitHub 最新 release 失败（网络/限额？可设 GITHUB_TOKEN 后重试）"
  fi
  tag=$(printf '%s' "$json" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)
  [ -n "$tag" ] || die "GitHub 返回里没有 tag_name"
  printf '%s' "${tag#v}"
}

image_tag_exists() {
  # 匿名校验 ghcr.io 上是否存在该版本 tag（镜像仓库是公开的，无需登录）
  local ver="$1" tok code
  tok=$(curl -fsSL --max-time 20 \
    "https://ghcr.io/token?scope=repository:${IMAGE_REPO}:pull&service=ghcr.io" |
    sed -n 's/.*"token":"\([^"]*\)".*/\1/p') || return 1
  [ -n "$tok" ] || return 1
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -I \
    -H "Authorization: Bearer ${tok}" \
    -H 'Accept: application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.docker.distribution.manifest.v2+json' \
    "https://ghcr.io/v2/${IMAGE_REPO}/manifests/${ver}")
  [ "$code" = "200" ]
}

# ── 1. 确定目标版本 ───────────────────────────────────────────────
if [ -n "$TARGET_ARG" ]; then
  TARGET="${TARGET_ARG#v}"
else
  log "查询 GitHub 最新 release（${REPO}）..."
  TARGET=$(latest_version)
fi
if ! [[ "$TARGET" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  die "版本号格式非法: $TARGET（需要 X.Y.Z）"
fi

CUR_TAG=$(env_get IMAGE_TAG)
CUR_VER=$(env_get SERVER_VERSION)

if [ "$CHECK_ONLY" = 1 ]; then
  log "当前: IMAGE_TAG=${CUR_TAG:-<空,默认 latest>}  SERVER_VERSION=${CUR_VER:-<空>}"
  log "目标: ${TARGET}"
  if [ "$CUR_TAG" = "$TARGET" ] && [ "$CUR_VER" = "$TARGET" ]; then
    log "已是最新版本"
  else
    log "可更新到 ${TARGET}（执行 bash deploy/update-ghcr.sh ${TARGET}）"
  fi
  exit 0
fi

# ── 2. 校验镜像存在 ───────────────────────────────────────────────
log "校验 ${IMAGE}:${TARGET} 是否已在 ghcr.io 上..."
if ! image_tag_exists "$TARGET"; then
  die "ghcr.io 上还没有 ${IMAGE_REPO}:${TARGET} 这个 tag：该版本可能尚未触发镜像构建（见 .github/workflows/docker-image.yml），或版本号写错"
fi

# ── 3. 改 .env 并重建（失败自动回滚）────────────────────────────────
OLD_TAG="${CUR_TAG:-latest}"
OLD_VER="${CUR_VER:-$TARGET}"

restore() {
  log "回滚到 IMAGE_TAG=${OLD_TAG} SERVER_VERSION=${OLD_VER}"
  env_set IMAGE_TAG "$OLD_TAG"
  env_set SERVER_VERSION "$OLD_VER"
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d dustnote >/dev/null 2>&1 || true
}

if [ "$CUR_TAG" = "$TARGET" ] && [ "$CUR_VER" = "$TARGET" ]; then
  log "已是最新版本 ${TARGET}，仍执行 pull 校验镜像并重建容器"
fi

env_set IMAGE_TAG "$TARGET"
env_set SERVER_VERSION "$TARGET"

log "拉取镜像 ${IMAGE}:${TARGET} ..."
if ! docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" pull dustnote; then
  restore
  die "镜像拉取失败，已回滚到原版本"
fi

log "重建容器 ..."
if ! docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d dustnote; then
  restore
  die "容器重建失败，已回滚到原版本"
fi

# ── 4. 健康校验：容器自报版本必须等于目标版本 ─────────────────────
PORT_VAL=$(env_get PORT)
PORT_VAL="${PORT_VAL:-8080}"
log "等待 /api/v1/health 报出 version=${TARGET} ..."
for _ in $(seq 1 45); do
  body=$(curl -fsS --max-time 3 "http://127.0.0.1:${PORT_VAL}/api/v1/health" 2>/dev/null || true)
  live=$(printf '%s' "$body" | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
  if [ "$live" = "$TARGET" ]; then
    log "✓ 更新完成：health version=${TARGET}"
    exit 0
  fi
  sleep 2
done

restore
die "新版本未在 90 秒内就绪（health.version 未变为 ${TARGET}），已回滚到原版本；查看日志：docker logs dustnote"
