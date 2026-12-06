import { openapi } from "@elysiajs/openapi";

export function createOpenApiPlugin() {
  return openapi({
    path: "/docs",
    specPath: "/openapi.json",
    exclude: {
      paths: ["/docs", "/openapi.json"],
    },
    documentation: {
      info: {
        title: "Niche E-Commerce REST API",
        version: "0.1.0",
        description:
          "Modular e-commerce REST API (v1) built with Bun, ElysiaJS, Drizzle ORM, MySQL, Redis, and MinIO.",
      },
      tags: [
        {
          name: "System",
          description: "Liveness, readiness, and API metadata",
        },
        { name: "Auth", description: "Authentication and session management" },
        { name: "Users", description: "Authenticated user profile endpoints" },
        { name: "Categories", description: "Product category catalog" },
        {
          name: "Products",
          description: "Product catalog management and browsing",
        },
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "JWT",
          },
        },
      },
    },
  });
}
