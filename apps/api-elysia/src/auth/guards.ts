import { eq } from "drizzle-orm";
import { Elysia } from "elysia";
import type { Database } from "../db";
import { users } from "../db/schema/auth";
import { ForbiddenError, UnauthenticatedError } from "../errors/app-error";
import type { JwtService, UserRole } from "./jwt";

export interface AuthContext {
  userId: number;
  role: UserRole;
  sid: string;
}

export interface AuthUserState {
  id: number;
  role: UserRole;
  active: boolean;
}

export interface AuthUserLookup {
  findById(userId: number): Promise<AuthUserState | null>;
}

export class MySqlAuthUserLookup implements AuthUserLookup {
  constructor(private readonly db: Database) {}

  async findById(userId: number): Promise<AuthUserState | null> {
    const [row] = await this.db
      .select({
        id: users.id,
        role: users.role,
        active: users.active,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      role: row.role,
      active: row.active,
    };
  }
}

export class MemoryAuthUserLookup implements AuthUserLookup {
  private readonly usersById = new Map<number, AuthUserState>();

  setUser(user: AuthUserState): void {
    this.usersById.set(user.id, user);
  }

  async findById(userId: number): Promise<AuthUserState | null> {
    return this.usersById.get(userId) ?? null;
  }
}

/**
 * Extract bearer token from Authorization header (case-insensitive "Bearer <token>").
 */
export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) {
    return null;
  }

  const spaceIdx = header.indexOf(" ");
  if (spaceIdx <= 0) {
    return null;
  }

  const scheme = header.slice(0, spaceIdx);
  if (scheme.toLowerCase() !== "bearer") {
    return null;
  }

  const token = header.slice(spaceIdx + 1).trim();
  return token.length > 0 ? token : null;
}

export interface AuthGuardDeps {
  jwt: JwtService;
  userLookup?: AuthUserLookup;
}

/**
 * Verify bearer JWT access token and optional live user active/role state.
 */
export async function authenticateRequest(
  request: Request,
  deps: AuthGuardDeps,
): Promise<AuthContext> {
  const token = extractBearerToken(request);
  if (!token) {
    throw new UnauthenticatedError("Authentication required");
  }

  const claims = await deps.jwt.verifyAccessToken(token);

  if (deps.userLookup) {
    const user = await deps.userLookup.findById(claims.userId);
    if (!user?.active) {
      throw new UnauthenticatedError("Authentication required");
    }

    return {
      userId: user.id,
      role: user.role,
      sid: claims.sid,
    };
  }

  return {
    userId: claims.userId,
    role: claims.role,
    sid: claims.sid,
  };
}

/**
 * Create composable Elysia RBAC plugins (requireAuth and requireRole) preserving strict auth inference.
 */
export function createAuthGuards(deps: AuthGuardDeps) {
  const authenticate = (request: Request) => authenticateRequest(request, deps);

  const requireAuth = () =>
    new Elysia({ name: "auth-guard" }).resolve(
      { as: "scoped" },
      async ({ request }): Promise<{ auth: AuthContext }> => ({
        auth: await authenticate(request),
      }),
    );

  const requireRole = (roles: UserRole | readonly UserRole[]) => {
    const roleList = Array.isArray(roles) ? [...roles].sort() : [roles];
    const allowedRoles = new Set<UserRole>(roleList);

    return new Elysia({
      name: `role-guard:${roleList.join(",")}`,
      seed: roleList.join(","),
    }).resolve(
      { as: "scoped" },
      async ({ request }): Promise<{ auth: AuthContext }> => {
        const auth = await authenticate(request);
        if (!allowedRoles.has(auth.role)) {
          throw new ForbiddenError("Insufficient permissions");
        }
        return { auth };
      },
    );
  };

  return {
    authenticate,
    requireAuth,
    requireRole,
  };
}
