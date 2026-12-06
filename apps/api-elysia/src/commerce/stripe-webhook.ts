import Stripe from "stripe";
import {
  ServiceUnavailableError,
  ValidationAppError,
} from "../errors/app-error";

export const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300;

export interface VerifiedStripeEvent {
  id: string;
  type: string;
  dataObject: Record<string, unknown>;
}

export interface StripeWebhookVerifier {
  verifyAndParse(
    rawBody: string,
    signatureHeader: string | null,
  ): Promise<VerifiedStripeEvent>;
}

export class CryptoStripeWebhookVerifier implements StripeWebhookVerifier {
  private readonly stripeClient: Stripe;

  constructor(
    private readonly webhookSecret: string,
    private readonly toleranceSeconds = STRIPE_WEBHOOK_TOLERANCE_SECONDS,
  ) {
    // Signature verification runs locally and does not require an active API key.
    this.stripeClient = new Stripe("sk_webhook_verify_only");
  }

  async verifyAndParse(
    rawBody: string,
    signatureHeader: string | null,
  ): Promise<VerifiedStripeEvent> {
    if (!this.webhookSecret) {
      throw new ServiceUnavailableError(
        "Stripe webhook secret is not configured",
      );
    }

    const signature = signatureHeader?.trim() ?? "";
    if (signature.length === 0) {
      throw new ValidationAppError("Missing Stripe-Signature header", {
        details: [
          {
            path: "headers.stripe-signature",
            message: "Stripe-Signature header is required",
          },
        ],
      });
    }

    try {
      const event = await this.stripeClient.webhooks.constructEventAsync(
        rawBody,
        signature,
        this.webhookSecret,
        this.toleranceSeconds,
      );

      const dataObj =
        event.data &&
        typeof event.data === "object" &&
        "object" in event.data &&
        typeof event.data.object === "object" &&
        event.data.object !== null
          ? (event.data.object as unknown as Record<string, unknown>)
          : {};

      return {
        id: event.id,
        type: event.type,
        dataObject: dataObj,
      };
    } catch (error) {
      if (error instanceof ServiceUnavailableError) {
        throw error;
      }
      throw new ValidationAppError("Invalid Stripe webhook signature", {
        details: [
          {
            path: "headers.stripe-signature",
            message: "Webhook signature verification failed",
          },
        ],
        cause: error,
      });
    }
  }
}

export interface WebhookEventProcessor {
  processStripeEvent(
    event: VerifiedStripeEvent,
  ): Promise<{ duplicate: boolean; touchedProductIds?: number[] }>;
}

export const noopWebhookEventProcessor: WebhookEventProcessor = {
  async processStripeEvent() {
    return { duplicate: false };
  },
};
