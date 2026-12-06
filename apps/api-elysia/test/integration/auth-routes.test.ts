import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { createApp } from "../../src/app";
import { createJwtService } from "../../src/auth/jwt";
import {
  createAuthTokenService,
  MySqlRefreshTokenStore,
} from "../../src/auth/token-service";
import { createDb } from "../../src/db";
import { users as usersTable } from "../../src/db/schema/auth";
import { MySqlUserRepository } from "../../src/users/repository";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: Auth routes & PATCH /users/me against MySQL", () => {
  it("completes full register -> login -> refresh -> me -> profile update -> logout flow", async () => {
    const config = loadIntegrationConfig();
    const { db, pool } = createDb(config.database.url, 2);
    const jwt = createJwtService({
      accessSecret: config.auth.jwtAccessSecret,
      accessTtl: config.auth.jwtAccessTtl,
    });
    const tokenService = createAuthTokenService({
      jwt,
      store: new MySqlRefreshTokenStore(db),
      refreshTtl: config.auth.jwtRefreshTtl,
    });
    const users = new MySqlUserRepository(db);

    const app = createApp({
      auth: {
        users,
        jwt,
        tokenService,
        cookie: {
          secure: false,
          maxAgeSeconds: tokenService.refreshTtlSeconds,
        },
      },
    });

    const email = `auth-flow-${crypto.randomUUID()}@example.com`;
    let createdUserId = 0;

    try {
      const registerRes = await app.handle(
        new Request("http://localhost/api/v1/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Integration Customer",
            email,
            password: "CorrectHorseBatteryStaple1!",
            phone: "081299988877",
          }),
        }),
      );
      expect(registerRes.status).toBe(201);
      const registerBody = (await registerRes.json()) as {
        data: {
          user: { id: number; email: string; role: string };
          access_token: string;
          refresh_token: string;
        };
      };
      createdUserId = registerBody.data.user.id;
      expect(registerBody.data.user.role).toBe("customer");

      const loginRes = await app.handle(
        new Request("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email,
            password: "CorrectHorseBatteryStaple1!",
          }),
        }),
      );
      expect(loginRes.status).toBe(200);
      const loginBody = (await loginRes.json()) as {
        data: { access_token: string; refresh_token: string };
      };

      const refreshRes = await app.handle(
        new Request("http://localhost/api/v1/auth/refresh", {
          method: "POST",
          headers: {
            Cookie: `refresh_token=${loginBody.data.refresh_token}`,
          },
        }),
      );
      expect(refreshRes.status).toBe(200);
      const refreshBody = (await refreshRes.json()) as {
        data: { access_token: string; refresh_token: string };
      };

      const patchRes = await app.handle(
        new Request("http://localhost/api/v1/users/me", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${refreshBody.data.access_token}`,
          },
          body: JSON.stringify({
            name: "Integration Updated",
            addresses: [
              {
                recipient: "Integration Updated",
                phone: "081299988877",
                street: "Jl. Merdeka 10",
                city: "Jakarta",
                postal_code: "10110",
                country: "ID",
                is_default: true,
              },
            ],
          }),
        }),
      );
      expect(patchRes.status).toBe(200);

      const meRes = await app.handle(
        new Request("http://localhost/api/v1/auth/me", {
          headers: {
            Authorization: `Bearer ${refreshBody.data.access_token}`,
          },
        }),
      );
      expect(meRes.status).toBe(200);
      const meText = await meRes.text();
      expect(meText).not.toContain("passwordHash");
      expect(meText).not.toContain("password_hash");
      const meJson = JSON.parse(meText) as {
        data: { name: string; addresses: Array<{ city: string }> };
      };
      expect(meJson.data.name).toBe("Integration Updated");
      expect(meJson.data.addresses[0]?.city).toBe("Jakarta");

      const logoutRes = await app.handle(
        new Request("http://localhost/api/v1/auth/logout", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${refreshBody.data.access_token}`,
          },
        }),
      );
      expect(logoutRes.status).toBe(204);

      const postLogoutRefresh = await app.handle(
        new Request("http://localhost/api/v1/auth/refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            refresh_token: refreshBody.data.refresh_token,
          }),
        }),
      );
      expect(postLogoutRefresh.status).toBe(401);
    } finally {
      if (createdUserId > 0) {
        await db.delete(usersTable).where(eq(usersTable.id, createdUserId));
      }
      await pool.end();
    }
  });
});
