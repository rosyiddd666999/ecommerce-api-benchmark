import { Elysia } from "elysia";
import { RateLimitedError } from "../errors/app-error";
import { resolveClientIp } from "../http/client-ip";
import {
  applyRateLimitHeaders,
  type RateLimitConfig,
  type RateLimitStore,
  resolveRateLimitRule,
} from "../rate-limit/limiter";

export interface RateLimitPluginOptions {
  config: RateLimitConfig;
  store: RateLimitStore;
  trustProxy?: boolean;
  resolveUserId?: (
    context: unknown,
  ) => Promise<number | string | undefined> | number | string | undefined;
}

function defaultResolveUserId(context: unknown): number | string | undefined {
  if (typeof context !== "object" || context === null) {
    return undefined;
  }

  const maybeAuth = (context as { auth?: { userId?: number | string } }).auth;
  return maybeAuth?.userId;
}

/**
 * Enforce Redis/memory-backed tiered rate limits and attach X-RateLimit-* headers.
 */
export function createRateLimitPlugin(options: RateLimitPluginOptions) {
  const trustProxy = options.trustProxy ?? false;
  const keyPrefix = options.config.keyPrefix ?? "rl";
  const resolveUserId = options.resolveUserId ?? defaultResolveUserId;

  return new Elysia({ name: "rate-limit-plugin" }).onBeforeHandle(
    { as: "global" },
    async (context) => {
      if (!options.config.enabled) {
        return;
      }

      const { request, set, server } = context;
      const pathname = new URL(request.url).pathname;
      const rule = resolveRateLimitRule(request.method, pathname);
      if (!rule) {
        return;
      }

      let identifier: string;
      if (rule.keyType === "user") {
        const userId = await resolveUserId(context);
        if (userId === undefined) {
          // Public non-auth/non-product /api/v1/* endpoints (e.g. categories, /api/v1)
          // are not user-authenticated; skip "api" tier unless authenticated or orders tier.
          if (rule.tier === "api") {
            return;
          }
          const socketAddress = server?.requestIP(request)?.address;
          identifier = `ip:${resolveClientIp(request, socketAddress, trustProxy)}`;
        } else {
          identifier = `user:${String(userId)}`;
        }
      } else {
        const socketAddress = server?.requestIP(request)?.address;
        identifier = `ip:${resolveClientIp(request, socketAddress, trustProxy)}`;
      }

      const limit = options.config.limits[rule.tier];
      const bucketKey = `${keyPrefix}:${rule.tier}:${identifier}`;
      const decision = await options.store.consume(
        bucketKey,
        limit,
        options.config.windowSeconds,
      );

      applyRateLimitHeaders(set.headers, decision);

      if (!decision.allowed) {
        throw new RateLimitedError("Rate limit exceeded");
      }
    },
  );
}
