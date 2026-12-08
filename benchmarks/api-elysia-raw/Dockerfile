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

ENV NODE_ENV=benchmark
ENV BENCHMARK_MODE=true

COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/benchmarks/api-elysia-raw/package.json ./benchmarks/api-elysia-raw/package.json
COPY --from=deps /app/benchmarks/api-elysia-raw/node_modules ./benchmarks/api-elysia-raw/node_modules
COPY benchmarks/api-elysia-raw/src ./benchmarks/api-elysia-raw/src

WORKDIR /app/benchmarks/api-elysia-raw
USER bun
EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=5 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["bun"]
CMD ["run", "start"]
