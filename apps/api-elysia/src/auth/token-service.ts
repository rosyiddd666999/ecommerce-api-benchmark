import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "../db";
import { refreshTokens, users } from "../db/schema/auth";
import { InvalidRefreshTokenError } from "../errors/app-error";
import { parseDurationMs } from "./duration";
import type { JwtService, UserRole } from "./jwt";

export interface RefreshTokenRecord {
  id: number;
  userId: number;
  sessionId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: number | null;
  userAgent: string | null;
  ip: string | null;
  createdAt: Date;
}

export interface TokenUserSnapshot {
  id: number;
  role: UserRole;
  active: boolean;
}

export type RotateStoreResult =
  | { status: "not_found" }
  | { status: "inactive" }
  | { status: "reused" }
  | { status: "expired" }
  | {
      status: "ok";
      user: TokenUserSnapshot;
      sessionId: string;
    };

export interface RefreshTokenStore {
  create(input: {
    userId: number;
    sessionId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent?: string | null;
    ip?: string | null;
  }): Promise<number>;
  rotate(input: {
    tokenHash: string;
    nextTokenHash: string;
    nextExpiresAt: Date;
    userAgent?: string | null;
    ip?: string | null;
    now: Date;
  }): Promise<RotateStoreResult>;
  revokeSession(userId: number, sessionId: string, now: Date): Promise<number>;
  revokeAllUserSessions(userId: number, now: Date): Promise<number>;
}

/**
 * Hash an opaque refresh token using SHA-256 hex digest (64 chars).
 * Raw refresh tokens are never persisted in MySQL.
 */
export function hashRefreshToken(rawToken: string): string {
  return new Bun.CryptoHasher("sha256").update(rawToken).digest("hex");
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function generateOpaqueRefreshToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  return `rt_${toBase64Url(bytes)}`;
}

/**
 * MySQL-backed transactional refresh token store using row-level locking on rotation.
 */
export class MySqlRefreshTokenStore implements RefreshTokenStore {
  constructor(private readonly db: Database) {}

  async create(input: {
    userId: number;
    sessionId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent?: string | null;
    ip?: string | null;
  }): Promise<number> {
    const [result] = await this.db.insert(refreshTokens).values({
      userId: input.userId,
      sessionId: input.sessionId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      userAgent: input.userAgent ?? null,
      ip: input.ip ?? null,
    });
    return Number(result.insertId);
  }

  async rotate(input: {
    tokenHash: string;
    nextTokenHash: string;
    nextExpiresAt: Date;
    userAgent?: string | null;
    ip?: string | null;
    now: Date;
  }): Promise<RotateStoreResult> {
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, input.tokenHash))
        .for("update");

      if (!existing) {
        return { status: "not_found" } satisfies RotateStoreResult;
      }

      if (existing.revokedAt !== null) {
        // Reuse detected: revoke every active token in this session family before rejecting.
        await tx
          .update(refreshTokens)
          .set({ revokedAt: input.now })
          .where(
            and(
              eq(refreshTokens.userId, existing.userId),
              eq(refreshTokens.sessionId, existing.sessionId),
              isNull(refreshTokens.revokedAt),
            ),
          );
        return { status: "reused" } satisfies RotateStoreResult;
      }

      const [user] = await tx
        .select({
          id: users.id,
          role: users.role,
          active: users.active,
        })
        .from(users)
        .where(eq(users.id, existing.userId))
        .limit(1);

      if (!user?.active) {
        await tx
          .update(refreshTokens)
          .set({ revokedAt: input.now })
          .where(
            and(
              eq(refreshTokens.userId, existing.userId),
              eq(refreshTokens.sessionId, existing.sessionId),
              isNull(refreshTokens.revokedAt),
            ),
          );
        return { status: "inactive" } satisfies RotateStoreResult;
      }

      if (existing.expiresAt.getTime() <= input.now.getTime()) {
        await tx
          .update(refreshTokens)
          .set({ revokedAt: input.now })
          .where(eq(refreshTokens.id, existing.id));
        return { status: "expired" } satisfies RotateStoreResult;
      }

      const [inserted] = await tx.insert(refreshTokens).values({
        userId: existing.userId,
        sessionId: existing.sessionId,
        tokenHash: input.nextTokenHash,
        expiresAt: input.nextExpiresAt,
        userAgent: input.userAgent ?? existing.userAgent,
        ip: input.ip ?? existing.ip,
      });
      const nextId = Number(inserted.insertId);

      await tx
        .update(refreshTokens)
        .set({
          revokedAt: input.now,
          replacedById: nextId,
        })
        .where(eq(refreshTokens.id, existing.id));

      return {
        status: "ok",
        user: {
          id: user.id,
          role: user.role,
          active: user.active,
        },
        sessionId: existing.sessionId,
      } satisfies RotateStoreResult;
    });
  }

  async revokeSession(
    userId: number,
    sessionId: string,
    now: Date,
  ): Promise<number> {
    const [result] = await this.db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(
        and(
          eq(refreshTokens.userId, userId),
          eq(refreshTokens.sessionId, sessionId),
          isNull(refreshTokens.revokedAt),
        ),
      );
    return Number(result.affectedRows ?? 0);
  }

  async revokeAllUserSessions(userId: number, now: Date): Promise<number> {
    const [result] = await this.db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(
        and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)),
      );
    return Number(result.affectedRows ?? 0);
  }
}

/**
 * In-memory refresh token store preserving rotation, replacement linkage, and reuse revocation semantics for unit tests.
 */
export class MemoryRefreshTokenStore implements RefreshTokenStore {
  private nextId = 1;
  readonly records: RefreshTokenRecord[] = [];
  private readonly users = new Map<number, TokenUserSnapshot>();

  setUser(user: TokenUserSnapshot): void {
    this.users.set(user.id, user);
  }

  async create(input: {
    userId: number;
    sessionId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent?: string | null;
    ip?: string | null;
  }): Promise<number> {
    const id = this.nextId++;
    this.records.push({
      id,
      userId: input.userId,
      sessionId: input.sessionId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
      replacedById: null,
      userAgent: input.userAgent ?? null,
      ip: input.ip ?? null,
      createdAt: new Date(),
    });
    return id;
  }

  async rotate(input: {
    tokenHash: string;
    nextTokenHash: string;
    nextExpiresAt: Date;
    userAgent?: string | null;
    ip?: string | null;
    now: Date;
  }): Promise<RotateStoreResult> {
    const existing = this.records.find((r) => r.tokenHash === input.tokenHash);
    if (!existing) {
      return { status: "not_found" };
    }

    if (existing.revokedAt !== null) {
      for (const rec of this.records) {
        if (
          rec.userId === existing.userId &&
          rec.sessionId === existing.sessionId &&
          rec.revokedAt === null
        ) {
          rec.revokedAt = input.now;
        }
      }
      return { status: "reused" };
    }

    const user = this.users.get(existing.userId);
    if (!user?.active) {
      for (const rec of this.records) {
        if (
          rec.userId === existing.userId &&
          rec.sessionId === existing.sessionId &&
          rec.revokedAt === null
        ) {
          rec.revokedAt = input.now;
        }
      }
      return { status: "inactive" };
    }

    if (existing.expiresAt.getTime() <= input.now.getTime()) {
      existing.revokedAt = input.now;
      return { status: "expired" };
    }

    const nextId = await this.create({
      userId: existing.userId,
      sessionId: existing.sessionId,
      tokenHash: input.nextTokenHash,
      expiresAt: input.nextExpiresAt,
      userAgent: input.userAgent ?? existing.userAgent,
      ip: input.ip ?? existing.ip,
    });
    existing.revokedAt = input.now;
    existing.replacedById = nextId;

    return {
      status: "ok",
      user,
      sessionId: existing.sessionId,
    };
  }

  async revokeSession(
    userId: number,
    sessionId: string,
    now: Date,
  ): Promise<number> {
    let count = 0;
    for (const rec of this.records) {
      if (
        rec.userId === userId &&
        rec.sessionId === sessionId &&
        rec.revokedAt === null
      ) {
        rec.revokedAt = now;
        count += 1;
      }
    }
    return count;
  }

  async revokeAllUserSessions(userId: number, now: Date): Promise<number> {
    let count = 0;
    for (const rec of this.records) {
      if (rec.userId === userId && rec.revokedAt === null) {
        rec.revokedAt = now;
        count += 1;
      }
    }
    return count;
  }
}

export interface AuthTokenPair {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  refreshExpiresAt: Date;
}

export interface AuthTokenServiceOptions {
  jwt: JwtService;
  store: RefreshTokenStore;
  refreshTtl: string;
  now?: () => number;
}

export interface AuthTokenService {
  readonly refreshTtlSeconds: number;
  issueSessionTokens(input: {
    userId: number;
    role: UserRole;
    sessionId?: string;
    userAgent?: string | null;
    ip?: string | null;
  }): Promise<AuthTokenPair>;
  refreshSession(input: {
    refreshToken: string;
    userAgent?: string | null;
    ip?: string | null;
  }): Promise<AuthTokenPair & { user: TokenUserSnapshot }>;
  revokeSession(userId: number, sessionId: string): Promise<number>;
  revokeAllUserSessions(userId: number): Promise<number>;
}

/**
 * Issue JWT access tokens + rotating SHA-256 hashed refresh tokens bound by session ID (sid).
 */
export function createAuthTokenService(
  options: AuthTokenServiceOptions,
): AuthTokenService {
  const refreshTtlMs = parseDurationMs(options.refreshTtl);
  const refreshTtlSeconds = Math.floor(refreshTtlMs / 1000);
  const now = options.now ?? (() => Date.now());

  return {
    refreshTtlSeconds,

    async issueSessionTokens(input) {
      const sessionId = input.sessionId ?? crypto.randomUUID();
      const refreshToken = generateOpaqueRefreshToken();
      const tokenHash = hashRefreshToken(refreshToken);
      const refreshExpiresAt = new Date(now() + refreshTtlMs);

      await options.store.create({
        userId: input.userId,
        sessionId,
        tokenHash,
        expiresAt: refreshExpiresAt,
        userAgent: input.userAgent,
        ip: input.ip,
      });

      const accessToken = await options.jwt.signAccessToken({
        userId: input.userId,
        role: input.role,
        sid: sessionId,
      });

      return {
        accessToken,
        refreshToken,
        sessionId,
        refreshExpiresAt,
      };
    },

    async refreshSession(input) {
      const trimmed = input.refreshToken.trim();
      if (!trimmed) {
        throw new InvalidRefreshTokenError();
      }

      const currentMs = now();
      const currentDate = new Date(currentMs);
      const nextRefreshToken = generateOpaqueRefreshToken();
      const nextExpiresAt = new Date(currentMs + refreshTtlMs);

      const outcome = await options.store.rotate({
        tokenHash: hashRefreshToken(trimmed),
        nextTokenHash: hashRefreshToken(nextRefreshToken),
        nextExpiresAt,
        userAgent: input.userAgent,
        ip: input.ip,
        now: currentDate,
      });

      if (outcome.status !== "ok") {
        throw new InvalidRefreshTokenError();
      }

      const accessToken = await options.jwt.signAccessToken({
        userId: outcome.user.id,
        role: outcome.user.role,
        sid: outcome.sessionId,
      });

      return {
        user: outcome.user,
        accessToken,
        refreshToken: nextRefreshToken,
        sessionId: outcome.sessionId,
        refreshExpiresAt: nextExpiresAt,
      };
    },

    async revokeSession(userId, sessionId) {
      return options.store.revokeSession(userId, sessionId, new Date(now()));
    },

    async revokeAllUserSessions(userId) {
      return options.store.revokeAllUserSessions(userId, new Date(now()));
    },
  };
}
