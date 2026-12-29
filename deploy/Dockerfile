# syntax=docker/dockerfile:1
FROM node:24-slim AS toolchain
RUN corepack enable && corepack prepare pnpm@11.22.0 --activate

FROM toolchain AS build
WORKDIR /build
COPY package.json pnpm-lock.yaml tsconfig*.json ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY src/shared/contracts/sync.ts src/shared/contracts/ai.ts src/shared/contracts/community.ts ./src/shared/contracts/
COPY server/package.json server/tsconfig.json ./server/
COPY server/src/ ./server/src/
RUN pnpm exec tsc -p server/tsconfig.json

COPY server/admin-ui/index.html server/admin-ui/vite.config.ts server/admin-ui/tsconfig.json ./server/admin-ui/
COPY server/admin-ui/src/ ./server/admin-ui/src/
RUN pnpm exec tsc --noEmit -p server/admin-ui/tsconfig.json && \
    pnpm exec vite build --config server/admin-ui/vite.config.ts && \
    test -s server/dist/admin/index.html

FROM toolchain AS production-deps
WORKDIR /app
COPY server/package.json ./
RUN pnpm install --prod --ignore-scripts --no-frozen-lockfile

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production BIND_HOST=0.0.0.0 PORT=18780 DATA_DIR=/app/data ADMIN_DIST_DIR=/app/dist/admin
RUN mkdir -p /app/data && chown node:node /app/data && chmod 700 /app/data
COPY --from=production-deps /app/package.json ./
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /build/server/dist ./dist
USER node
EXPOSE 18780
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:18780/api/v1/health',{signal:AbortSignal.timeout(4000)}).then(async r=>{if(!r.ok||!(await r.json()).ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "dist/server/src/index.js"]
