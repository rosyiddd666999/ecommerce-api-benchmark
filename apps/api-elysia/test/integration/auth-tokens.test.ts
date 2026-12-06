import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { createJwtService } from "../../src/auth/jwt";
import {
  createAuthTokenService,
  hashRefreshToken,
  MySqlRefreshTokenStore,
} from "../../src/auth/token-service";
import { createDb } from "../../src/db";
import { refreshTokens, users } from "../../src/db/schema/auth";
import { InvalidRefreshTokenError } from "../../src/errors/app-error";
import { loadIntegrationConfig } from "./helpers/env";

describe("Integration: MySQL refresh token rotation and revocation", () => {
  it("persists hashed refresh tokens, rotates replaced_by_id, and revokes session on reuse", async () => {
    const config = loadIntegrationConfig();
    const { db, pool } = createDb(config.database.url, 2);
    const jwt = createJwtService({
      accessSecret: config.auth.jwtAccessSecret,
      accessTtl: config.auth.jwtAccessTtl,
    });
    const service = createAuthTokenService({
      jwt,
      store: new MySqlRefreshTokenStore(db),
      refreshTtl: config.auth.jwtRefreshTtl,
    });

    const uniqueEmail = `tokens-${crypto.randomUUID()}@example.com`;
    let userId = 0;

    try {
      const [inserted] = await db.insert(users).values({
        name: "Token Test User",
        email: uniqueEmail,
        passwordHash: "precomputed-hash-not-used",
        role: "customer",
        active: true,
      });
      userId = Number(inserted.insertId);

      const s1 = await service.issueSessionTokens({
        userId,
        role: "customer",
        ip: "127.0.0.1",
      });
      const s2 = await service.issueSessionTokens({
        userId,
        role: "customer",
        ip: "127.0.0.1",
      });

      const rowsBefore = await db
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.userId, userId));
      expect(rowsBefore).toHaveLength(2);
      expect(
        rowsBefore.some(
          (r) => r.tokenHash === hashRefreshToken(s1.refreshToken),
        ),
      ).toBe(true);
      expect(rowsBefore.every((r) => r.tokenHash !== s1.refreshToken)).toBe(
        true,
      );

      const rotated = await service.refreshSession({
        refreshToken: s1.refreshToken,
      });
      expect(rotated.sessionId).toBe(s1.sessionId);

      const [oldRow] = await db
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, hashRefreshToken(s1.refreshToken)));
      const [newRow] = await db
        .select()
        .from(refreshTokens)
        .where(
          eq(refreshTokens.tokenHash, hashRefreshToken(rotated.refreshToken)),
        );

      expect(oldRow?.revokedAt).not.toBeNull();
      expect(oldRow?.replacedById).toBe(newRow?.id);
      expect(newRow?.sessionId).toBe(s1.sessionId);
      expect(newRow?.revokedAt).toBeNull();

      if (!newRow) {
        throw new Error("Expected rotated refresh token row to exist");
      }

      // Replaying old token revokes the active rotated token in session 1
      await expect(
        service.refreshSession({ refreshToken: s1.refreshToken }),
      ).rejects.toBeInstanceOf(InvalidRefreshTokenError);

      const [childAfterReuse] = await db
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.id, newRow.id));
      expect(childAfterReuse?.revokedAt).not.toBeNull();

      // Session 2 remains unaffected and can still be explicitly revoked via logout
      expect(await service.revokeSession(userId, s2.sessionId)).toBe(1);
      expect(await service.revokeSession(userId, s2.sessionId)).toBe(0);
    } finally {
      if (userId > 0) {
        await db.delete(users).where(eq(users.id, userId));
      }
      await pool.end();
    }
  });
});
