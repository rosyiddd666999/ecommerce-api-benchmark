import { describe, expect, it } from "bun:test";
import { createApp } from "../../src/app";
import { createJwtService } from "../../src/auth/jwt";
import { hashPassword } from "../../src/auth/password";
import {
  createAuthTokenService,
  MemoryRefreshTokenStore,
} from "../../src/auth/token-service";
import { MemoryUserRepository } from "../../src/users/repository";

function createMemoryAuthApp() {
  const users = new MemoryUserRepository();
  const jwt = createJwtService({
    accessSecret: "unit-auth-routes-access-secret-32-chars",
    accessTtl: "15m",
  });
  const tokenStore = new MemoryRefreshTokenStore();

  // Keep MemoryRefreshTokenStore's user snapshot synced with MemoryUserRepository
  const syncedUsers: MemoryUserRepository = Object.assign(users, {
    async createCustomer(
      input: Parameters<MemoryUserRepository["createCustomer"]>[0],
    ) {
      const created = await MemoryUserRepository.prototype.createCustomer.call(
        users,
        input,
      );
      tokenStore.setUser({
        id: created.id,
        role: created.role,
        active: created.active,
      });
      return created;
    },
  });

  const tokenService = createAuthTokenService({
    jwt,
    store: tokenStore,
    refreshTtl: "7d",
  });

  const app = createApp({
    auth: {
      users: syncedUsers,
      jwt,
      tokenService,
      cookie: {
        secure: false,
        maxAgeSeconds: tokenService.refreshTtlSeconds,
      },
    },
  });

  return { app, users: syncedUsers, tokenStore };
}

describe("Auth and user profile routes (unit)", () => {
  it("registers, logs in, refreshes via cookie and body, logs out without body, and updates profile", async () => {
    const { app } = createMemoryAuthApp();

    // 1. Register rejects weak password (missing digit)
    const weakPwRes = await app.handle(
      new Request("http://localhost/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Budi Santoso",
          email: "budi@example.com",
          password: "OnlyLettersPassword!",
        }),
      }),
    );
    expect(weakPwRes.status).toBe(400);

    // 2. Register ignores client-supplied role (mass-assignment protection), lowercases email, sets HttpOnly cookie, omits password_hash
    const registerRes = await app.handle(
      new Request("http://localhost/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Budi Santoso",
          email: "Budi@Example.com",
          password: "CorrectHorseBatteryStaple1!",
          phone: "081234567890",
          role: "admin",
        }),
      }),
    );
    expect(registerRes.status).toBe(201);
    const setCookie = registerRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("refresh_token=");
    expect(setCookie.toLowerCase()).toContain("httponly");
    expect(setCookie.toLowerCase()).toContain("samesite=lax");
    expect(setCookie).toContain("Path=/api/v1/auth");

    const registerText = await registerRes.text();
    expect(registerText).not.toContain("password_hash");
    const registerBody = JSON.parse(registerText) as {
      data: {
        user: { email: string; role: string; active: boolean };
        access_token: string;
        refresh_token: string;
      };
    };
    expect(registerBody.data.user.email).toBe("budi@example.com");
    expect(registerBody.data.user.role).toBe("customer");
    expect(registerBody.data.user.active).toBe(true);

    // 4. Duplicate email returns 409 CONFLICT
    const dupRes = await app.handle(
      new Request("http://localhost/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Budi Clone",
          email: "budi@example.com",
          password: "CorrectHorseBatteryStaple1!",
        }),
      }),
    );
    expect(dupRes.status).toBe(409);

    // 5. Login invalid password -> generic 401 UNAUTHENTICATED
    const badLogin = await app.handle(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "budi@example.com",
          password: "WrongPassword123!",
        }),
      }),
    );
    expect(badLogin.status).toBe(401);
    const badLoginJson = (await badLogin.json()) as {
      error: { code: string; message: string };
    };
    expect(badLoginJson.error.code).toBe("UNAUTHENTICATED");
    expect(badLoginJson.error.message).toBe("Invalid email or password");

    // 6. Login succeeds
    const loginRes = await app.handle(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "budi@example.com",
          password: "CorrectHorseBatteryStaple1!",
        }),
      }),
    );
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as {
      data: { access_token: string; refresh_token: string };
    };

    // 7. Refresh via cookie ONLY (no JSON body)
    const refreshCookieRes = await app.handle(
      new Request("http://localhost/api/v1/auth/refresh", {
        method: "POST",
        headers: {
          Cookie: `refresh_token=${loginBody.data.refresh_token}`,
        },
      }),
    );
    expect(refreshCookieRes.status).toBe(200);
    const refreshCookieBody = (await refreshCookieRes.json()) as {
      data: { access_token: string; refresh_token: string };
    };
    expect(refreshCookieBody.data.refresh_token).not.toBe(
      loginBody.data.refresh_token,
    );

    // 8. Refresh via JSON body (mobile)
    const refreshMobileRes = await app.handle(
      new Request("http://localhost/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          refresh_token: refreshCookieBody.data.refresh_token,
        }),
      }),
    );
    expect(refreshMobileRes.status).toBe(200);
    const refreshMobileBody = (await refreshMobileRes.json()) as {
      data: { access_token: string; refresh_token: string };
    };

    // 9. GET /auth/me & PATCH /users/me address validation
    const meRes = await app.handle(
      new Request("http://localhost/api/v1/auth/me", {
        headers: {
          Authorization: `Bearer ${refreshMobileBody.data.access_token}`,
        },
      }),
    );
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as {
      data: { email: string; phone: string | null; addresses: unknown[] };
    };
    expect(meJson.data.email).toBe("budi@example.com");
    expect(meJson.data.phone).toBe("081234567890");
    expect(meJson.data.addresses).toEqual([]);

    const badAddressRes = await app.handle(
      new Request("http://localhost/api/v1/users/me", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${refreshMobileBody.data.access_token}`,
        },
        body: JSON.stringify({
          addresses: [
            {
              recipient: "Budi",
              phone: "081234567890",
              street: "Jl. Satu 1",
              city: "Bandung",
              postal_code: "40123",
              country: "ID",
              is_default: false,
            },
          ],
        }),
      }),
    );
    expect(badAddressRes.status).toBe(400);

    const patchOk = await app.handle(
      new Request("http://localhost/api/v1/users/me", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${refreshMobileBody.data.access_token}`,
        },
        body: JSON.stringify({
          name: "Budi Updated",
          addresses: [
            {
              recipient: "Budi Updated",
              phone: "081234567890",
              street: "Jl. Contoh No. 1",
              city: "Bandung",
              postal_code: "40123",
              country: "ID",
              is_default: true,
            },
          ],
        }),
      }),
    );
    expect(patchOk.status).toBe(200);
    const patchJson = (await patchOk.json()) as {
      data: { name: string; addresses: Array<{ city: string }> };
    };
    expect(patchJson.data.name).toBe("Budi Updated");
    expect(patchJson.data.addresses[0]?.city).toBe("Bandung");

    // 10. Logout without body revokes session and clears cookie, remains idempotent
    const logoutRes = await app.handle(
      new Request("http://localhost/api/v1/auth/logout", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${refreshMobileBody.data.access_token}`,
        },
      }),
    );
    expect(logoutRes.status).toBe(204);
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");

    const logoutAgain = await app.handle(
      new Request("http://localhost/api/v1/auth/logout", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${refreshMobileBody.data.access_token}`,
        },
      }),
    );
    expect(logoutAgain.status).toBe(204);

    // Refresh token from logged-out session is now rejected
    const refreshAfterLogout = await app.handle(
      new Request("http://localhost/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          refresh_token: refreshMobileBody.data.refresh_token,
        }),
      }),
    );
    expect(refreshAfterLogout.status).toBe(401);
  });

  it("rejects login for inactive user with generic 401", async () => {
    const { app, users } = createMemoryAuthApp();
    users.seedUser({
      name: "Disabled",
      email: "disabled@example.com",
      phone: null,
      passwordHash: await hashPassword("CorrectHorseBatteryStaple1!"),
      role: "customer",
      active: false,
      addresses: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await app.handle(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "disabled@example.com",
          password: "CorrectHorseBatteryStaple1!",
        }),
      }),
    );
    expect(res.status).toBe(401);
  });
});
