import { Elysia, t } from "elysia";
import type { ProductCache } from "../cache/product-cache";
import type {
  StripeWebhookVerifier,
  WebhookEventProcessor,
} from "../commerce/stripe-webhook";
import { ValidationAppError } from "../errors/app-error";
import type { AppLogger } from "../logging/logger";

export interface WebhooksRoutesDeps {
  webhookVerifier: StripeWebhookVerifier;
  webhookProcessor: WebhookEventProcessor;
  productCache?: ProductCache;
  logger: AppLogger;
}

export function createWebhooksRoutesPlugin(deps: WebhooksRoutesDeps) {
  return new Elysia({ name: "webhooks-routes", prefix: "/webhooks" }).post(
    "/stripe",
    async ({ body, request }) => {
      if (typeof body !== "string" || body.length === 0) {
        throw new ValidationAppError("Invalid Stripe webhook payload", {
          details: [
            { path: "body", message: "Expected raw JSON string payload" },
          ],
        });
      }

      const event = await deps.webhookVerifier.verifyAndParse(
        body,
        request.headers.get("stripe-signature"),
      );

      deps.logger.info(
        { event_id: event.id, event_type: event.type },
        "Verified Stripe webhook event received",
      );

      const result = await deps.webhookProcessor.processStripeEvent(event);
      if (!result.duplicate && result.touchedProductIds?.length) {
        await Promise.all(
          result.touchedProductIds.map((productId) =>
            deps.productCache?.invalidateProduct(productId),
          ),
        );
      }

      return {
        data: {
          received: true,
          event_id: event.id,
          duplicate: result.duplicate,
        },
      };
    },
    {
      // Critical: retain exact raw text payload before any JSON parsing for HMAC check.
      parse: "text",
      response: {
        200: t.Object({
          data: t.Object({
            received: t.Boolean(),
            event_id: t.String(),
            duplicate: t.Boolean(),
          }),
        }),
      },
      detail: {
        tags: ["Webhooks"],
        summary: "Receive verified Stripe webhook events",
        parameters: [
          {
            name: "Stripe-Signature",
            in: "header",
            required: true,
            schema: { type: "string" },
            description: "Stripe webhook signature header",
          },
        ],
      },
    },
  );
}
