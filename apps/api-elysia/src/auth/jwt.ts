import { errors, jwtVerify, SignJWT } from "jose";
import { TokenExpiredError, UnauthenticatedError } from "../errors/app-error";
import { parseDurationSeconds } from "./duration";

export type UserRole = "customer" | "admin";

export interface AccessTokenClaims {
  userId: number;
  role: UserRole;
  sid: string;
}

export interface VerifiedAccessToken extends AccessTokenClaims {
  iat: number;
  exp: number;
}

export interface JwtServiceOptions {
  accessSecret: string;
  accessTtl: string;
  now?: () => number;
}

export interface JwtService {
  signAccessToken(claims: AccessTokenClaims): Promise<string>;
  verifyAccessToken(token: string): Promise<VerifiedAccessToken>;
  readonly accessTtlSeconds: number;
}

/**
 * Create stateless HS256 JWT signer/verifier carrying sub, role, sid, and exp claims.
 */
export function createJwtService(options: JwtServiceOptions): JwtService {
  const secretKey = new TextEncoder().encode(options.accessSecret);
  const accessTtlSeconds = parseDurationSeconds(options.accessTtl);
  const now = options.now ?? (() => Date.now());

  return {
    accessTtlSeconds,

    async signAccessToken(claims: AccessTokenClaims): Promise<string> {
      const issuedAtSec = Math.floor(now() / 1000);
      return new SignJWT({
        role: claims.role,
        sid: claims.sid,
      })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setSubject(String(claims.userId))
        .setIssuedAt(issuedAtSec)
        .setExpirationTime(issuedAtSec + accessTtlSeconds)
        .sign(secretKey);
    },

    async verifyAccessToken(token: string): Promise<VerifiedAccessToken> {
      try {
        const currentDate = new Date(now());
        const { payload } = await jwtVerify(token, secretKey, {
          algorithms: ["HS256"],
          currentDate,
        });

        const userId = Number(payload.sub);
        const role = payload.role;
        const sid = payload.sid;

        if (
          !Number.isInteger(userId) ||
          userId <= 0 ||
          (role !== "customer" && role !== "admin") ||
          typeof sid !== "string" ||
          sid.length === 0 ||
          typeof payload.exp !== "number"
        ) {
          throw new UnauthenticatedError("Invalid access token claims");
        }

        return {
          userId,
          role,
          sid,
          iat: typeof payload.iat === "number" ? payload.iat : 0,
          exp: payload.exp,
        };
      } catch (error) {
        if (error instanceof errors.JWTExpired) {
          throw new TokenExpiredError("Access token has expired");
        }
        if (error instanceof UnauthenticatedError) {
          throw error;
        }
        throw new UnauthenticatedError("Invalid access token");
      }
    },
  };
}
