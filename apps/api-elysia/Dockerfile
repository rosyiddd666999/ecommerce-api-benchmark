# syntax=docker/dockerfile:1

FROM oven/bun:1.3.14-slim AS deps
WORKDIR /app

COPY package.json bun.lock ./
COPY apps/api-elysia/package.json ./apps/api-elysia/package.json

RUN bun install --frozen-lockfile --production

FROM oven/bun:1.3.14-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production

COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/api-elysia/package.json ./apps/api-elysia/package.json
COPY --from=deps /app/apps/api-elysia/node_modules ./apps/api-elysia/node_modules
COPY apps/api-elysia/src ./apps/api-elysia/src

WORKDIR /app/apps/api-elysia
USER bun
EXPOSE 3000

ENTRYPOINT ["bun"]
CMD ["run", "start"]
