import { describe, expect, it } from "bun:test";
import { Elysia } from "elysia";
import { createApp } from "../../src/app";
import {
  createAuthGuards,
  extractBearerToken,
  MemoryAuthUserLookup,
} from "../../src/auth/guards";
import { createJwtService } from "../../src/auth/jwt";

const ACCESS_SECRET = "rbac-unit-test-access-secret-value";

function buildRbacTestApp(nowFn: () => number = () => Date.now()) {
  const jwt = createJwtService({
    accessSecret: ACCESS_SECRET,
    accessTtl: "15m",
    now: nowFn,
  });
  const userLookup = new MemoryAuthUserLookup();
  userLookup.setUser({ id: 1, role: "customer", active: true });
  userLookup.setUser({ id: 2, role: "admin", active: true });
  userLookup.setUser({ id: 3, role: "customer", active: false });

  const guards = createAuthGuards({ jwt, userLookup });

  const routes = new Elysia({ prefix: "/api/v1" })
    .use(guards.requireAuth())
    .get("/_rbac/me", ({ auth }) => ({
      data: { user_id: auth.userId, role: auth.role, sid: auth.sid },
    }))
    .use(guards.requireRole("admin"))
    .post("/_rbac/admin-only", ({ auth }) => ({
      data: { admin_id: auth.userId, role: auth.role },
    }));

  const customerRoutes = new Elysia({ prefix: "/api/v1" })
    .use(guards.requireRole(["customer", "admin"]))
    .get("/_rbac/customer-area", ({ auth }) => ({
      data: { user_id: auth.userId, role: auth.role },
    }));

  const app = createApp({ jwt }).use(routes).use(customerRoutes);
  return { app, jwt, userLookup };
}

describe("extractBearerToken", () => {
  it("extracts Bearer tokens case-insensitively and rejects invalid schemes", () => {
    expect(
      extractBearerToken(
        new Request("http://localhost/", {
          headers: { Authorization: "Bearer abc.def.ghi" },
        }),
      ),
    ).toBe("abc.def.ghi");
    expect(
      extractBearerToken(
        new Request("http://localhost/", {
          headers: { Authorization: "bearer token-1" },
        }),
      ),
    ).toBe("token-1");
    expect(
      extractBearerToken(
        new Request("http://localhost/", {
          headers: { Authorization: "Basic dXNlcjpwYXNz" },
        }),
      ),
    ).toBeNull();
    expect(
      extractBearerToken(
        new Request("http://localhost/", {
          headers: { Authorization: "Bearer   " },
        }),
      ),
    ).toBeNull();
  });
});

describe("RBAC auth guards", () => {
  it("returns 401 UNAUTHENTICATED when bearer token is missing or invalid", async () => {
    const { app } = buildRbacTestApp();

    const missing = await app.handle(
      new Request("http://localhost/api/v1/_rbac/me"),
    );
    expect(missing.status).toBe(401);
    const missingBody = (await missing.json()) as { error: { code: string } };
    expect(missingBody.error.code).toBe("UNAUTHENTICATED");

    const malformed = await app.handle(
      new Request("http://localhost/api/v1/_rbac/me", {
        headers: { Authorization: "Bearer invalid.jwt.token" },
      }),
    );
    expect(malformed.status).toBe(401);
    const malformedBody = (await malformed.json()) as {
      error: { code: string };
    };
    expect(malformedBody.error.code).toBe("UNAUTHENTICATED");
  });

  it("returns 401 TOKEN_EXPIRED for expired tokens and 401 UNAUTHENTICATED for inactive users", async () => {
    let nowMs = 1_700_000_000_000;
    const { app, jwt } = buildRbacTestApp(() => nowMs);

    const activeToken = await jwt.signAccessToken({
      userId: 1,
      role: "customer",
      sid: "sid-active",
    });
    const inactiveToken = await jwt.signAccessToken({
      userId: 3,
      role: "customer",
      sid: "sid-inactive",
    });

    const inactiveRes = await app.handle(
      new Request("http://localhost/api/v1/_rbac/me", {
        headers: { Authorization: `Bearer ${inactiveToken}` },
      }),
    );
    expect(inactiveRes.status).toBe(401);
    const inactiveBody = (await inactiveRes.json()) as {
      error: { code: string };
    };
    expect(inactiveBody.error.code).toBe("UNAUTHENTICATED");

    nowMs += 16 * 60 * 1000;
    const expiredRes = await app.handle(
      new Request("http://localhost/api/v1/_rbac/me", {
        headers: { Authorization: `Bearer ${activeToken}` },
      }),
    );
    expect(expiredRes.status).toBe(401);
    const expiredBody = (await expiredRes.json()) as {
      error: { code: string };
    };
    expect(expiredBody.error.code).toBe("TOKEN_EXPIRED");
  });

  it("returns 403 FORBIDDEN when customer hits admin route and allows admin on both customer and admin routes", async () => {
    const nowMs = 1_700_000_000_000;
    const { app, jwt } = buildRbacTestApp(() => nowMs);

    const customerToken = await jwt.signAccessToken({
      userId: 1,
      role: "customer",
      sid: "sid-cust",
    });
    const adminToken = await jwt.signAccessToken({
      userId: 2,
      role: "admin",
      sid: "sid-adm",
    });

    const custOnCustomer = await app.handle(
      new Request("http://localhost/api/v1/_rbac/customer-area", {
        headers: { Authorization: `Bearer ${customerToken}` },
      }),
    );
    expect(custOnCustomer.status).toBe(200);
    expect(await custOnCustomer.json()).toEqual({
      data: { user_id: 1, role: "customer" },
    });

    const custOnAdmin = await app.handle(
      new Request("http://localhost/api/v1/_rbac/admin-only", {
        method: "POST",
        headers: { Authorization: `Bearer ${customerToken}` },
      }),
    );
    expect(custOnAdmin.status).toBe(403);
    const forbiddenBody = (await custOnAdmin.json()) as {
      error: { code: string };
    };
    expect(forbiddenBody.error.code).toBe("FORBIDDEN");

    const adminOnCustomer = await app.handle(
      new Request("http://localhost/api/v1/_rbac/customer-area", {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
    );
    expect(adminOnCustomer.status).toBe(200);
    expect(await adminOnCustomer.json()).toEqual({
      data: { user_id: 2, role: "admin" },
    });

    const adminOnAdmin = await app.handle(
      new Request("http://localhost/api/v1/_rbac/admin-only", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
    );
    expect(adminOnAdmin.status).toBe(200);
    expect(await adminOnAdmin.json()).toEqual({
      data: { admin_id: 2, role: "admin" },
    });
  });
});
