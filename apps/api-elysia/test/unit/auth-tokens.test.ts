import { describe, expect, it } from "bun:test";
import { parseDurationMs, parseDurationSeconds } from "../../src/auth/duration";
import { createJwtService } from "../../src/auth/jwt";
import {
  createAuthTokenService,
  hashRefreshToken,
  MemoryRefreshTokenStore,
} from "../../src/auth/token-service";
import {
  InvalidRefreshTokenError,
  TokenExpiredError,
  UnauthenticatedError,
} from "../../src/errors/app-error";

const ACCESS_SECRET = "unit-test-access-secret-32-chars-ok";

describe("Duration parser", () => {
  it("parses s/m/h/d strings accurately and rejects malformed formats", () => {
    expect(parseDurationMs("15m")).toBe(15 * 60 * 1000);
    expect(parseDurationSeconds("7d")).toBe(7 * 24 * 60 * 60);
    expect(() => parseDurationMs("0m")).toThrow();
    expect(() => parseDurationMs("15x")).toThrow();
  });
});

describe("JWT access token service", () => {
  it("signs and verifies sub, role, sid, and exp claims", async () => {
    const nowMs = 1_700_000_000_000;
    const jwt = createJwtService({
      accessSecret: ACCESS_SECRET,
      accessTtl: "15m",
      now: () => nowMs,
    });

    const token = await jwt.signAccessToken({
      userId: 42,
      role: "admin",
      sid: "11111111-1111-4111-8111-111111111111",
    });

    const verified = await jwt.verifyAccessToken(token);
    expect(verified.userId).toBe(42);
    expect(verified.role).toBe("admin");
    expect(verified.sid).toBe("11111111-1111-4111-8111-111111111111");
    expect(verified.exp - verified.iat).toBe(900);
  });

  it("throws 401 TOKEN_EXPIRED when expired and 401 UNAUTHENTICATED when invalid", async () => {
    let clockMs = 1_700_000_000_000;
    const jwt = createJwtService({
      accessSecret: ACCESS_SECRET,
      accessTtl: "15m",
      now: () => clockMs,
    });

    const token = await jwt.signAccessToken({
      userId: 7,
      role: "customer",
      sid: "sess-1",
    });

    clockMs += 16 * 60 * 1000;
    await expect(jwt.verifyAccessToken(token)).rejects.toBeInstanceOf(
      TokenExpiredError,
    );

    const wrongSecretJwt = createJwtService({
      accessSecret: "different-secret-value-for-test-only",
      accessTtl: "15m",
      now: () => 1_700_000_000_000,
    });
    await expect(
      wrongSecretJwt.verifyAccessToken(token),
    ).rejects.toBeInstanceOf(UnauthenticatedError);
    await expect(jwt.verifyAccessToken("not.a.jwt")).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
  });
});

describe("AuthTokenService rotation, reuse detection, and revocation", () => {
  it("stores SHA-256 hash instead of raw token, rotates while preserving sid, and revokes family on reuse", async () => {
    let clockMs = 1_700_000_000_000;
    const jwt = createJwtService({
      accessSecret: ACCESS_SECRET,
      accessTtl: "15m",
      now: () => clockMs,
    });
    const store = new MemoryRefreshTokenStore();
    store.setUser({ id: 10, role: "customer", active: true });

    const service = createAuthTokenService({
      jwt,
      store,
      refreshTtl: "7d",
      now: () => clockMs,
    });

    const issued = await service.issueSessionTokens({
      userId: 10,
      role: "customer",
      ip: "127.0.0.1",
      userAgent: "bun-test",
    });

    const claims = await jwt.verifyAccessToken(issued.accessToken);
    expect(claims.sid).toBe(issued.sessionId);
    expect(store.records).toHaveLength(1);
    expect(store.records[0]?.tokenHash).toBe(
      hashRefreshToken(issued.refreshToken),
    );
    expect(store.records[0]?.tokenHash).not.toBe(issued.refreshToken);

    clockMs += 60_000;
    const rotated = await service.refreshSession({
      refreshToken: issued.refreshToken,
    });
    expect(rotated.sessionId).toBe(issued.sessionId);
    expect(rotated.refreshToken).not.toBe(issued.refreshToken);
    expect(store.records).toHaveLength(2);
    expect(store.records[0]?.revokedAt).not.toBeNull();
    expect(store.records[0]?.replacedById).toBe(store.records[1]?.id);
    expect(store.records[1]?.revokedAt).toBeNull();

    // Replay of already-rotated token triggers reuse detection and revokes active child
    await expect(
      service.refreshSession({ refreshToken: issued.refreshToken }),
    ).rejects.toBeInstanceOf(InvalidRefreshTokenError);
    expect(store.records[1]?.revokedAt).not.toBeNull();

    // Subsequent use of child token is now rejected too
    await expect(
      service.refreshSession({ refreshToken: rotated.refreshToken }),
    ).rejects.toBeInstanceOf(InvalidRefreshTokenError);
  });

  it("revokes only the targeted session on logout and stays idempotent", async () => {
    const nowMs = 1_700_000_000_000;
    const jwt = createJwtService({
      accessSecret: ACCESS_SECRET,
      accessTtl: "15m",
      now: () => nowMs,
    });
    const store = new MemoryRefreshTokenStore();
    store.setUser({ id: 25, role: "customer", active: true });

    const service = createAuthTokenService({
      jwt,
      store,
      refreshTtl: "7d",
      now: () => nowMs,
    });

    const sessionA = await service.issueSessionTokens({
      userId: 25,
      role: "customer",
    });
    const sessionB = await service.issueSessionTokens({
      userId: 25,
      role: "customer",
    });

    expect(await service.revokeSession(25, sessionA.sessionId)).toBe(1);
    expect(await service.revokeSession(25, sessionA.sessionId)).toBe(0);

    await expect(
      service.refreshSession({ refreshToken: sessionA.refreshToken }),
    ).rejects.toBeInstanceOf(InvalidRefreshTokenError);

    const sessionBRefreshed = await service.refreshSession({
      refreshToken: sessionB.refreshToken,
    });
    expect(sessionBRefreshed.sessionId).toBe(sessionB.sessionId);
  });
});
