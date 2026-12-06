import { Elysia, t } from "elysia";
import { createAuthGuards } from "../auth/guards";
import type { JwtService } from "../auth/jwt";
import { ValidationAppError } from "../errors/app-error";
import { toPublicUserProfile, type UserRepository } from "../users/repository";
import { AddressSchema, AuthUserProfileSchema } from "./auth";

export interface UsersRoutesDeps {
  users: UserRepository;
  jwt: JwtService;
}

export function createUsersRoutesPlugin(deps: UsersRoutesDeps) {
  const guards = createAuthGuards({
    jwt: deps.jwt,
    userLookup: deps.users,
  });

  return new Elysia({ name: "users-routes", prefix: "/users" })
    .use(guards.requireAuth())
    .patch(
      "/me",
      async ({ auth, body }) => {
        if (body.name !== undefined && body.name.trim().length < 2) {
          throw new ValidationAppError("Request validation failed", {
            details: [
              {
                path: "body.name",
                message: "Name must be at least 2 characters",
              },
            ],
          });
        }

        if (body.addresses !== undefined && body.addresses.length > 0) {
          const defaultCount = body.addresses.filter(
            (a) => a.is_default,
          ).length;
          if (defaultCount !== 1) {
            throw new ValidationAppError("Request validation failed", {
              details: [
                {
                  path: "body.addresses",
                  message: "Exactly one address must have is_default = true",
                },
              ],
            });
          }
        }

        const updated = await deps.users.updateProfile(auth.userId, {
          name: body.name,
          phone: body.phone,
          addresses: body.addresses,
        });

        return {
          data: toPublicUserProfile(updated),
        };
      },
      {
        body: t.Object(
          {
            name: t.Optional(t.String({ minLength: 2, maxLength: 150 })),
            phone: t.Optional(
              t.Union([t.String({ minLength: 8, maxLength: 32 }), t.Null()]),
            ),
            addresses: t.Optional(t.Array(AddressSchema, { maxItems: 10 })),
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            data: AuthUserProfileSchema,
          }),
        },
        detail: {
          tags: ["Users"],
          summary: "Update current user's name, phone, or saved addresses",
          security: [{ bearerAuth: [] }],
        },
      },
    );
}
