FROM node:22-bookworm AS build
WORKDIR /app
ENV TMPDIR=/app/.cache
RUN mkdir -p "$TMPDIR"
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=flux-backend-npm,target=/root/.npm npm_config_nodedir=/usr/local ONNXRUNTIME_NODE_INSTALL=skip npm ci \
    --no-audit --no-fund --fetch-retries=4 --fetch-timeout=240000
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --offline --no-audit --no-fund

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    SQLITE_DB_PATH=/app/data/flux.db \
    DEFAULT_WORKSPACE_PATH=/workspace-data/default \
    SKILLS_DIR=/app/skills \
    FLUX_CACHE_DIR=/app/.cache
COPY package.json package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY src/db/migrations ./src/db/migrations
EXPOSE 3010
CMD ["npm", "start"]
