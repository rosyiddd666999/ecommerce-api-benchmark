import { Elysia, t } from "elysia";
import { type AuthRoutesDeps, createAuthRoutesPlugin } from "./auth";
import { createUsersRoutesPlugin } from "./users";

const API_VERSION = "0.1.0";

export type ApiV1Deps = AuthRoutesDeps;

export function createApiV1Plugin(deps: ApiV1Deps) {
  return new Elysia({ name: "api-v1", prefix: "/api/v1" })
    .get(
      "/",
      () => ({
        data: {
          name: "niche-ecommerce-api",
          version: API_VERSION,
          status: "ok",
        },
      }),
      {
        response: {
          200: t.Object({
            data: t.Object({
              name: t.String(),
              version: t.String(),
              status: t.String(),
            }),
          }),
        },
        detail: {
          tags: ["System"],
          summary: "API v1 root metadata",
        },
      },
    )
    .use(createAuthRoutesPlugin(deps))
    .use(createUsersRoutesPlugin({ users: deps.users, jwt: deps.jwt }));
}
