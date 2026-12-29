# DustNote 生产 Docker 部署（一体化：web 静态 + nginx + API 单容器）
# docker compose up -d --build
#
# 此 Dockerfile 为一体部署，docker-compose.yml 默认使用本文件。
# server/Dockerfile 为「仅 API」镜像，仅在需要拆分部署时使用。

# ─── Stage 1: 全量构建 ───
FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS builder
# 镜像源（中国网络通过 --cn 传入 Aliyun/npmmirror，国外保持官方源）
ARG APK_MIRROR=dl-cdn.alpinelinux.org
ARG NPM_REGISTRY=
RUN if [ "$APK_MIRROR" != "dl-cdn.alpinelinux.org" ]; then \
      sed -i "s|dl-cdn.alpinelinux.org|${APK_MIRROR}|g" /etc/apk/repositories; \
    fi
WORKDIR /app
RUN npm install -g pnpm@9.12.0

# better-sqlite3 在 musl 上没有预编译包，必须源码编译
RUN apk add --no-cache python3 make g++

# 安装依赖
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY shared/package.json shared/tsconfig.json shared/
COPY server/package.json server/tsconfig.json server/
COPY client-core/package.json client-core/tsconfig.json client-core/
COPY web/package.json web/tsconfig.json web/tsconfig.app.json web/tsconfig.node.json web/vite.config.ts web/tailwind.config.js web/postcss.config.js web/index.html web/
RUN if [ -n "$NPM_REGISTRY" ]; then pnpm config set registry "$NPM_REGISTRY"; fi \
  && pnpm install --frozen-lockfile

# 构建
COPY shared/src shared/src
# shared 下被 web/desktop 构建配置直接 import 的单文件资源（设计 token 源）。
# COPY 是白名单语义——漏一个文件则 docker 构建 ENOENT，而 CI 全源树与本地
# vite build 都不暴露（v2.5.46 服务器升级连撞两次：先 tokens.css 再此文件）
COPY shared/styles shared/styles
COPY shared/tailwind-colors.mjs shared/
COPY server/src server/src
COPY client-core/src client-core/src
COPY web/src web/src
COPY web/public web/public
# web 的 build 脚本经 scripts/esbuild-binary.mjs 起 vite（Windows 上把 esbuild 二进制
# 挪到临时目录）；COPY 白名单漏了它，镜像构建就在 web build 阶段 ENOENT。
# docker:check 会校验「构建脚本 node ../scripts/... 引用的文件」都被 COPY 覆盖。
COPY scripts/esbuild-binary.mjs scripts/
COPY scripts/gen-precompressed.mjs scripts/
RUN pnpm --filter @dustnote/shared build
RUN pnpm --filter @dustnote/client-core build
RUN pnpm --filter @dustnote/server build
RUN pnpm --filter @dustnote/web build

# 生产依赖独立部署（flatten node_modules；--prod 剔除 devDependencies，减小镜像体积）
RUN pnpm --filter @dustnote/server deploy --prod /prod-server

# ─── Stage 2: 运行（全容器非 root，审计 SEC-008）───
# 基础镜像 digest 固定：运行 `pnpm pin-digests`（需本机 docker）把 FROM 行
# 改写为 node:22-alpine@sha256:...，防上游 tag 被重指带来的供应链漂移
FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402
RUN apk add --no-cache nginx supervisor tini curl

# Server（pnpm deploy 已含 @dustnote/shared 依赖 + 编译产物）
COPY --from=builder /prod-server /app/server

# Web 静态
COPY --from=builder /app/web/dist /app/web-dist

# §3.9/§15 + 审计 SEC-008：容器内不保留任何 root 进程——
# supervisor/nginx/node 全部以 dustnote 运行，nginx 监听 8080（非特权端口，
# 无需 CAP_NET_BIND_SERVICE；容器外映射见 docker-compose.yml = ${PORT}:8080）。
# 备份目录必须在镜像里就建好并属主正确：compose 用命名卷挂 /app/server/backups，
# Docker 初始化空卷时继承镜像里该目录的属主——镜像里没有这个目录时挂载点会建成
# root:root，非 root 的 dustnote 写不进去，每日备份与破坏性迁移前备份都会失败
# （2.5.55 升级实锤：迁移 22 的备份门槛把服务卡在重启循环）。
RUN adduser -D -h /app dustnote \
  && mkdir -p /app/server/data /app/server/backups /run/nginx \
  && chown -R dustnote:dustnote /app/server /run/nginx /var/lib/nginx /var/log/nginx \
  && chmod 700 /app/server/data

# 环境
ENV NODE_ENV=production PORT=3210
ENV DB_PATH=/app/server/data/dustnote.db
ENV WEB_ORIGIN=http://localhost

# nginx + supervisor
COPY deploy/nginx.conf /etc/nginx/http.d/default.conf
COPY deploy/supervisord.conf /etc/supervisord.conf

USER dustnote
EXPOSE 8080

# 审计 TEST-007：容器自带 HEALTHCHECK，覆盖不经 docker compose 的裸 `docker run`
# 场景（compose.yml 另有等价 healthcheck）。curl 探本机 nginx 8080 的健康端点。
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://localhost:8080/api/v1/health >/dev/null || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["supervisord", "-c", "/etc/supervisord.conf"]
