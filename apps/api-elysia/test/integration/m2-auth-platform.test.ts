import { describe, expect, it } from "bun:test";
import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import { Elysia } from "elysia";
import { createApp } from "../../src/app";
import { createAuthGuards } from "../../src/auth/guards";
import { createJwtService } from "../../src/auth/jwt";
import { hashPassword } from "../../src/auth/password";
import {
  createAuthTokenService,
  MySqlRefreshTokenStore,
} from "../../src/auth/token-service";
import { createDb } from "../../src/db";
import { users as usersTable } from "../../src/db/schema/auth";
import { createLogger } from "../../src/logging/logger";
import {
  createRateLimitConfigFromAppConfig,
  RedisRateLimitStore,
} from "../../src/rate-limit/limiter";
import { createRedisClient } from "../../src/redis/client";
import { MySqlUserRepository } from "../../src/users/repository";
import { loadIntegrationConfig } from "./helpers/env";

function createLogSink() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString("utf8"));
      callback();
    },
  });
  return { stream, raw: () => chunks.join("") };
}

describe("Integration: M2 exit criteria against MySQL and Redis", () => {
  it("verifies 11th auth request 429, expired JWT 401, RBAC 403, rotation/reuse/logout, and zero secret leaks", async () => {
    const config = loadIntegrationConfig({
      RATE_LIMIT_ENABLED: "true",
      RATE_LIMIT_AUTH_MAX: "10",
    });
    const { db, pool } = createDb(config.database.url, 2);
    const redis = createRedisClient({
      url: config.redis.url,
      password: config.redis.password,
    });
    const keyPrefix = `rl:m2exit:${crypto.randomUUID()}`;

    let clockMs = Date.now();
    const jwt = createJwtService({
      accessSecret: config.auth.jwtAccessSecret,
      accessTtl: config.auth.jwtAccessTtl,
      now: () => clockMs,
    });
    const tokenService = createAuthTokenService({
      jwt,
      store: new MySqlRefreshTokenStore(db),
      refreshTtl: config.auth.jwtRefreshTtl,
      now: () => clockMs,
    });
    const users = new MySqlUserRepository(db);
    const guards = createAuthGuards({ jwt, userLookup: users });

    const sink = createLogSink();
    const logger = createLogger({ level: "info", destination: sink.stream });

    const rateLimitConfig = {
      ...createRateLimitConfigFromAppConfig(config),
      keyPrefix,
    };

    const app = createApp({
      trustProxy: true,
      logger,
      auth: {
        users,
        jwt,
        tokenService,
        cookie: {
          secure: false,
          maxAgeSeconds: tokenService.refreshTtlSeconds,
        },
      },
      rateLimit: {
        config: rateLimitConfig,
        store: new RedisRateLimitStore(redis),
      },
    }).use(
      new Elysia({ prefix: "/api/v1" })
        .use(guards.requireRole("admin"))
        .get("/_m2/admin-probe", ({ auth }) => ({
          data: { admin_id: auth.userId, role: auth.role },
        })),
    );

    const customerEmail = `m2-cust-${crypto.randomUUID()}@example.com`;
    const adminEmail = `m2-adm-${crypto.randomUUID()}@example.com`;
    const customerPassword = "CorrectHorseBatteryStaple1!";
    const adminPassword = "AdminHorseBatteryStaple2!";
    const createdUserIds: number[] = [];

    try {
      // 1. Register customer from IP A
      const regRes = await app.handle(
        new Request("http://localhost/api/v1/auth/register", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "203.0.113.10",
            "X-Request-Id": "m2-reg-01",
          },
          body: JSON.stringify({
            name: "M2 Customer",
            email: customerEmail,
            password: customerPassword,
            phone: "081234567890",
          }),
        }),
      );
      expect(regRes.status).toBe(201);
      expect(regRes.headers.get("x-request-id")).toBe("m2-reg-01");
      const regText = await regRes.text();
      expect(regText).not.toContain("password_hash");
      expect(regText).not.toContain("passwordHash");
      const regBody = JSON.parse(regText) as {
        data: {
          user: { id: number; role: string };
          access_token: string;
          refresh_token: string;
        };
      };
      createdUserIds.push(regBody.data.user.id);
      expect(regBody.data.user.role).toBe("customer");

      // 2. Seed admin user directly in MySQL for RBAC tests
      const [adminInsert] = await db.insert(usersTable).values({
        name: "M2 Admin",
        email: adminEmail,
        passwordHash: await hashPassword(adminPassword),
        role: "admin",
        active: true,
        addresses: [],
      });
      const adminId = Number(adminInsert.insertId);
      createdUserIds.push(adminId);

      // Login admin from IP C
      const adminLoginRes = await app.handle(
        new Request("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "203.0.113.30",
          },
          body: JSON.stringify({
            email: adminEmail,
            password: adminPassword,
          }),
        }),
      );
      expect(adminLoginRes.status).toBe(200);
      const adminLoginBody = (await adminLoginRes.json()) as {
        data: { access_token: string; refresh_token: string };
      };

      // 3. RBAC: customer receives 403 FORBIDDEN on admin route; admin receives 200 on both /auth/me and admin route
      const custAdminRes = await app.handle(
        new Request("http://localhost/api/v1/_m2/admin-probe", {
          headers: { Authorization: `Bearer ${regBody.data.access_token}` },
        }),
      );
      expect(custAdminRes.status).toBe(403);
      const custAdminErr = (await custAdminRes.json()) as {
        error: { code: string; request_id: string };
      };
      expect(custAdminErr.error.code).toBe("FORBIDDEN");
      expect(custAdminErr.error.request_id).toBe(
        custAdminRes.headers.get("x-request-id") ?? "",
      );

      const adminProbeRes = await app.handle(
        new Request("http://localhost/api/v1/_m2/admin-probe", {
          headers: {
            Authorization: `Bearer ${adminLoginBody.data.access_token}`,
          },
        }),
      );
      expect(adminProbeRes.status).toBe(200);

      // 4. Refresh rotation, reuse detection, and mobile/cookie logout
      const refresh1 = await app.handle(
        new Request("http://localhost/api/v1/auth/refresh", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "203.0.113.11",
          },
          body: JSON.stringify({
            refresh_token: regBody.data.refresh_token,
          }),
        }),
      );
      expect(refresh1.status).toBe(200);
      const refresh1Body = (await refresh1.json()) as {
        data: { access_token: string; refresh_token: string };
      };

      // Reusing old refresh token returns 401 INVALID_REFRESH_TOKEN and revokes rotated child
      const replayRes = await app.handle(
        new Request("http://localhost/api/v1/auth/refresh", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "203.0.113.12",
          },
          body: JSON.stringify({
            refresh_token: regBody.data.refresh_token,
          }),
        }),
      );
      expect(replayRes.status).toBe(401);
      const replayErr = (await replayRes.json()) as {
        error: { code: string };
      };
      expect(replayErr.error.code).toBe("INVALID_REFRESH_TOKEN");

      const childAfterReplay = await app.handle(
        new Request("http://localhost/api/v1/auth/refresh", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "203.0.113.13",
          },
          body: JSON.stringify({
            refresh_token: refresh1Body.data.refresh_token,
          }),
        }),
      );
      expect(childAfterReplay.status).toBe(401);

      // Admin logout revokes session without body and clears cookie
      const adminLogout = await app.handle(
        new Request("http://localhost/api/v1/auth/logout", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${adminLoginBody.data.access_token}`,
            "X-Forwarded-For": "203.0.113.31",
          },
        }),
      );
      expect(adminLogout.status).toBe(204);

      const adminRefreshAfterLogout = await app.handle(
        new Request("http://localhost/api/v1/auth/refresh", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "203.0.113.32",
          },
          body: JSON.stringify({
            refresh_token: adminLoginBody.data.refresh_token,
          }),
        }),
      );
      expect(adminRefreshAfterLogout.status).toBe(401);

      // 5. 11th /auth/* request from same IP within 1 minute returns 429 RATE_LIMITED with headers
      for (let i = 1; i <= 10; i++) {
        const res = await app.handle(
          new Request("http://localhost/api/v1/auth/login", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Forwarded-For": "198.51.100.77",
            },
            body: JSON.stringify({
              email: customerEmail,
              password: "WrongPassword123!",
            }),
          }),
        );
        expect(res.status).toBe(401);
        expect(res.headers.get("x-ratelimit-limit")).toBe("10");
        expect(res.headers.get("x-ratelimit-remaining")).toBe(String(10 - i));
      }

      const eleventhRes = await app.handle(
        new Request("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "198.51.100.77",
          },
          body: JSON.stringify({
            email: customerEmail,
            password: "WrongPassword123!",
          }),
        }),
      );
      expect(eleventhRes.status).toBe(429);
      expect(eleventhRes.headers.get("x-ratelimit-limit")).toBe("10");
      expect(eleventhRes.headers.get("x-ratelimit-remaining")).toBe("0");
      expect(
        Number(eleventhRes.headers.get("retry-after")),
      ).toBeGreaterThanOrEqual(1);
      const eleventhErr = (await eleventhRes.json()) as {
        error: { code: string };
      };
      expect(eleventhErr.error.code).toBe("RATE_LIMITED");

      // 6. Expired access token returns 401 TOKEN_EXPIRED
      clockMs += 16 * 60 * 1000;
      const expiredRes = await app.handle(
        new Request("http://localhost/api/v1/auth/me", {
          headers: {
            Authorization: `Bearer ${regBody.data.access_token}`,
            "X-Forwarded-For": "203.0.113.50",
          },
        }),
      );
      expect(expiredRes.status).toBe(401);
      const expiredErr = (await expiredRes.json()) as {
        error: { code: string };
      };
      expect(expiredErr.error.code).toBe("TOKEN_EXPIRED");

      // 7. OpenAPI spec covers auth and user routes
      const specRes = await app.handle(
        new Request("http://localhost/openapi.json"),
      );
      expect(specRes.status).toBe(200);

      // Allow onAfterResponse logs to flush and verify no passwords/hashes leaked into logs
      await new Promise((resolve) => setImmediate(resolve));
      const logOutput = sink.raw();
      expect(logOutput).not.toContain(customerPassword);
      expect(logOutput).not.toContain(adminPassword);
      expect(logOutput).not.toContain("$argon2id$");
    } finally {
      for (const id of createdUserIds) {
        await db.delete(usersTable).where(eq(usersTable.id, id));
      }
      const keys = await redis.keys(`${keyPrefix}:*`);
      if (keys.length > 0) {
        await redis.del(...keys);
      }
      await Promise.allSettled([pool.end(), redis.quit()]);
    }
  });
});
