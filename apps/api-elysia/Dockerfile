# syntax=docker/dockerfile:1

FROM oven/bun:1.4.5-slim AS deps
WORKDIR /app

COPY package.json bun.lock ./
COPY apps/api-elysia/package.json ./apps/api-elysia/package.json
COPY benchmarks/shared/package.json ./benchmarks/shared/package.json
COPY benchmarks/api-elysia-raw/package.json ./benchmarks/api-elysia-raw/package.json

RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.5-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production

COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/api-elysia/package.json ./apps/api-elysia/package.json
COPY --from=deps /app/apps/api-elysia/node_modules ./apps/api-elysia/node_modules
COPY apps/api-elysia/drizzle ./apps/api-elysia/drizzle
COPY apps/api-elysia/src ./apps/api-elysia/src

WORKDIR /app/apps/api-elysia
USER bun
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["bun"]
CMD ["run", "start"]
