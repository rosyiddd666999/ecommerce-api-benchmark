import { Elysia, t } from "elysia";
import {
  clearRefreshTokenCookie,
  type RefreshCookieConfig,
  setRefreshTokenCookie,
} from "../auth/cookies";
import { createAuthGuards } from "../auth/guards";
import type { JwtService } from "../auth/jwt";
import {
  hashPassword,
  isStrongPassword,
  verifyDummyPassword,
  verifyPassword,
} from "../auth/password";
import type { AuthTokenService } from "../auth/token-service";
import {
  InvalidRefreshTokenError,
  UnauthenticatedError,
  ValidationAppError,
} from "../errors/app-error";
import { resolveClientIp } from "../http/client-ip";
import {
  toPublicUserProfile,
  toPublicUserSummary,
  type UserRepository,
} from "../users/repository";

export interface AuthRoutesDeps {
  users: UserRepository;
  jwt: JwtService;
  tokenService: AuthTokenService;
  cookie: RefreshCookieConfig;
  trustProxy: boolean;
}

export const AuthUserSummarySchema = t.Object({
  id: t.Number(),
  name: t.String(),
  email: t.String(),
  role: t.Union([t.Literal("customer"), t.Literal("admin")]),
  active: t.Boolean(),
  created_at: t.String(),
});

export const AddressSchema = t.Object(
  {
    recipient: t.String({ minLength: 2, maxLength: 150 }),
    phone: t.String({ minLength: 8, maxLength: 32 }),
    street: t.String({ minLength: 3, maxLength: 255 }),
    city: t.String({ minLength: 2, maxLength: 100 }),
    postal_code: t.String({ minLength: 3, maxLength: 20 }),
    country: t.String({ minLength: 2, maxLength: 2 }),
    is_default: t.Boolean(),
  },
  { additionalProperties: false },
);

export const AuthUserProfileSchema = t.Object({
  id: t.Number(),
  name: t.String(),
  email: t.String(),
  phone: t.Nullable(t.String()),
  role: t.Union([t.Literal("customer"), t.Literal("admin")]),
  active: t.Boolean(),
  addresses: t.Array(AddressSchema),
  created_at: t.String(),
});

export function createAuthRoutesPlugin(deps: AuthRoutesDeps) {
  const guards = createAuthGuards({
    jwt: deps.jwt,
    userLookup: deps.users,
  });

  const publicAuth = new Elysia({ name: "auth-public-routes", prefix: "/auth" })
    .post(
      "/register",
      async ({ body, cookie, request, server, set }) => {
        const trimmedName = body.name.trim();
        if (trimmedName.length < 2) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "body.name",
                message: "Name must be at least 2 characters",
              },
            ],
          });
        }

        if (!isStrongPassword(body.password)) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "body.password",
                message:
                  "Password must be 12-128 characters and include at least one letter and one number",
              },
            ],
          });
        }

        const passwordHash = await hashPassword(body.password);
        const user = await deps.users.createCustomer({
          name: trimmedName,
          email: body.email,
          phone: body.phone,
          passwordHash,
        });

        const ip = resolveClientIp(
          request,
          server?.requestIP(request)?.address,
          deps.trustProxy,
        );
        const tokens = await deps.tokenService.issueSessionTokens({
          userId: user.id,
          role: user.role,
          ip,
          userAgent: request.headers.get("user-agent")?.slice(0, 255) ?? null,
        });

        setRefreshTokenCookie(
          cookie.refresh_token,
          tokens.refreshToken,
          deps.cookie,
        );
        set.status = 201;

        return {
          data: {
            user: toPublicUserSummary(user),
            access_token: tokens.accessToken,
            refresh_token: tokens.refreshToken,
          },
        };
      },
      {
        body: t.Object(
          {
            name: t.String({ minLength: 2, maxLength: 150 }),
            email: t.String({ format: "email", maxLength: 200 }),
            password: t.String({ minLength: 12, maxLength: 128 }),
            phone: t.Optional(t.String({ minLength: 8, maxLength: 32 })),
          },
          { additionalProperties: false },
        ),
        response: {
          201: t.Object({
            data: t.Object({
              user: AuthUserSummarySchema,
              access_token: t.String(),
              refresh_token: t.String(),
            }),
          }),
        },
        detail: {
          tags: ["Auth"],
          summary: "Register a customer account",
        },
      },
    )
    .post(
      "/login",
      async ({ body, cookie, request, server }) => {
        const user = await deps.users.findByEmail(body.email);
        if (!user?.active) {
          await verifyDummyPassword(body.password);
          throw new UnauthenticatedError("Invalid email or password");
        }

        const validPassword = await verifyPassword(
          body.password,
          user.passwordHash,
        );
        if (!validPassword) {
          throw new UnauthenticatedError("Invalid email or password");
        }

        const ip = resolveClientIp(
          request,
          server?.requestIP(request)?.address,
          deps.trustProxy,
        );
        const tokens = await deps.tokenService.issueSessionTokens({
          userId: user.id,
          role: user.role,
          ip,
          userAgent: request.headers.get("user-agent")?.slice(0, 255) ?? null,
        });

        setRefreshTokenCookie(
          cookie.refresh_token,
          tokens.refreshToken,
          deps.cookie,
        );

        return {
          data: {
            user: toPublicUserSummary(user),
            access_token: tokens.accessToken,
            refresh_token: tokens.refreshToken,
          },
        };
      },
      {
        body: t.Object(
          {
            email: t.String({ format: "email", maxLength: 200 }),
            password: t.String({ minLength: 1, maxLength: 128 }),
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            data: t.Object({
              user: AuthUserSummarySchema,
              access_token: t.String(),
              refresh_token: t.String(),
            }),
          }),
        },
        detail: {
          tags: ["Auth"],
          summary: "Authenticate with email and password",
        },
      },
    )
    .post(
      "/refresh",
      async ({ body, cookie, request, server }) => {
        const cookieToken =
          typeof cookie.refresh_token?.value === "string"
            ? cookie.refresh_token.value
            : undefined;
        const rawRefreshToken = body?.refresh_token ?? cookieToken;

        if (!rawRefreshToken) {
          throw new InvalidRefreshTokenError();
        }

        const ip = resolveClientIp(
          request,
          server?.requestIP(request)?.address,
          deps.trustProxy,
        );
        const rotated = await deps.tokenService.refreshSession({
          refreshToken: rawRefreshToken,
          ip,
          userAgent: request.headers.get("user-agent")?.slice(0, 255) ?? null,
        });

        setRefreshTokenCookie(
          cookie.refresh_token,
          rotated.refreshToken,
          deps.cookie,
        );

        return {
          data: {
            access_token: rotated.accessToken,
            refresh_token: rotated.refreshToken,
          },
        };
      },
      {
        body: t.Optional(
          t.Object(
            {
              refresh_token: t.Optional(t.String({ minLength: 1 })),
            },
            { additionalProperties: false },
          ),
        ),
        cookie: t.Cookie({
          refresh_token: t.Optional(t.String()),
        }),
        response: {
          200: t.Object({
            data: t.Object({
              access_token: t.String(),
              refresh_token: t.String(),
            }),
          }),
        },
        detail: {
          tags: ["Auth"],
          summary: "Rotate refresh token and issue a new access token",
        },
      },
    );

  const protectedAuth = new Elysia({
    name: "auth-protected-routes",
    prefix: "/auth",
  })
    .use(guards.requireAuth())
    .post(
      "/logout",
      async ({ auth, cookie, set }) => {
        await deps.tokenService.revokeSession(auth.userId, auth.sid);
        clearRefreshTokenCookie(cookie.refresh_token, deps.cookie);
        set.status = 204;
      },
      {
        cookie: t.Cookie({
          refresh_token: t.Optional(t.String()),
        }),
        detail: {
          tags: ["Auth"],
          summary: "Revoke current session tokens and clear refresh cookie",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .get(
      "/me",
      async ({ auth }) => {
        const user = await deps.users.findById(auth.userId);
        if (!user?.active) {
          throw new UnauthenticatedError("Authentication required");
        }
        return {
          data: toPublicUserProfile(user),
        };
      },
      {
        response: {
          200: t.Object({
            data: AuthUserProfileSchema,
          }),
        },
        detail: {
          tags: ["Auth"],
          summary: "Get the current authenticated user's profile",
          security: [{ bearerAuth: [] }],
        },
      },
    );

  return new Elysia({ name: "auth-routes" }).use(publicAuth).use(protectedAuth);
}
