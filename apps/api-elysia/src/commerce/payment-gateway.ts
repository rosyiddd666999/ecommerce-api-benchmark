import Stripe from "stripe";
import type { AppConfig, PaymentProvider } from "../config/env";
import type { PaymentCheckoutMetadata } from "./order-repository";

export interface PaymentCheckoutLineItem {
  title: string;
  quantity: number;
  unitAmountIdr: number;
}

export interface PaymentCheckoutSessionInput {
  orderId: number;
  userId: number;
  amountIdr: number;
  customerEmail?: string | null;
  items: PaymentCheckoutLineItem[];
  discountIdr: number;
  taxIdr: number;
  shippingIdr: number;
}

export interface PaymentGateway {
  readonly provider: PaymentProvider;
  createCheckoutSession(
    input: PaymentCheckoutSessionInput,
  ): Promise<PaymentCheckoutMetadata>;
  buildCheckoutMetadata(
    orderId: number,
    sessionId: string | null,
  ): PaymentCheckoutMetadata;
}

export interface MockPaymentProviderOptions {
  baseUrl?: string;
}

/**
 * Deterministic offline payment gateway for local development, CI, and tests (ADR-0006).
 */
export class MockPaymentProvider implements PaymentGateway {
  readonly provider = "mock" as const;
  private readonly baseUrl: string;

  constructor(options: MockPaymentProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "http://localhost:3001").replace(
      /\/+$/,
      "",
    );
  }

  async createCheckoutSession(
    input: PaymentCheckoutSessionInput,
  ): Promise<PaymentCheckoutMetadata> {
    const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    const sessionId = `cs_mock_${input.orderId}_${suffix}`;
    const checkoutUrl = `${this.baseUrl}/checkout/mock?session_id=${encodeURIComponent(sessionId)}&order_id=${input.orderId}`;

    return {
      provider: this.provider,
      checkout_url: checkoutUrl,
      session_id: sessionId,
    };
  }

  buildCheckoutMetadata(
    orderId: number,
    sessionId: string | null,
  ): PaymentCheckoutMetadata {
    const resolvedSessionId = sessionId ?? `cs_mock_${orderId}`;
    return {
      provider: this.provider,
      session_id: resolvedSessionId,
      checkout_url: `${this.baseUrl}/checkout/mock?session_id=${encodeURIComponent(resolvedSessionId)}&order_id=${orderId}`,
    };
  }
}

export interface StripeCheckoutClient {
  checkout: {
    sessions: {
      create(
        params: Stripe.Checkout.SessionCreateParams,
      ): Promise<{ id: string; url: string | null }>;
    };
  };
}

export interface StripePaymentProviderOptions {
  secretKey: string;
  successUrl: string;
  cancelUrl: string;
  client?: StripeCheckoutClient;
}

/**
 * Real Stripe Checkout Sessions payment provider using server-computed IDR totals.
 */
export class StripePaymentProvider implements PaymentGateway {
  readonly provider = "stripe" as const;
  private readonly client: StripeCheckoutClient;
  private readonly successUrl: string;
  private readonly cancelUrl: string;

  constructor(options: StripePaymentProviderOptions) {
    this.successUrl = options.successUrl;
    this.cancelUrl = options.cancelUrl;
    this.client =
      options.client ??
      new Stripe(options.secretKey, {
        maxNetworkRetries: 1,
        timeout: 10_000,
      });
  }

  async createCheckoutSession(
    input: PaymentCheckoutSessionInput,
  ): Promise<PaymentCheckoutMetadata> {
    if (!Number.isSafeInteger(input.amountIdr) || input.amountIdr < 0) {
      throw new Error("Order amount must be a non-negative integer");
    }

    const totalItemCount = input.items.reduce(
      (sum, item) => sum + item.quantity,
      0,
    );
    const metadata: Record<string, string> = {
      order_id: String(input.orderId),
      user_id: String(input.userId),
      total_idr: String(input.amountIdr),
    };

    const session = await this.client.checkout.sessions.create({
      mode: "payment",
      client_reference_id: String(input.orderId),
      customer_email: input.customerEmail ?? undefined,
      line_items: [
        {
          price_data: {
            currency: "idr",
            // Stripe represents IDR amounts with two decimal sub-units (* 100).
            unit_amount: input.amountIdr * 100,
            product_data: {
              name: `Order #${input.orderId} (${totalItemCount} item${totalItemCount === 1 ? "" : "s"})`,
            },
          },
          quantity: 1,
        },
      ],
      metadata,
      payment_intent_data: {
        metadata,
      },
      success_url: this.successUrl,
      cancel_url: this.cancelUrl,
    });

    if (!session.url) {
      throw new Error("Stripe Checkout Session did not return a redirect URL");
    }

    return {
      provider: this.provider,
      checkout_url: session.url,
      session_id: session.id,
    };
  }

  buildCheckoutMetadata(
    _orderId: number,
    sessionId: string | null,
  ): PaymentCheckoutMetadata {
    const resolvedSessionId = sessionId ?? "";
    return {
      provider: this.provider,
      session_id: resolvedSessionId,
      checkout_url: resolvedSessionId
        ? `https://checkout.stripe.com/c/pay/${encodeURIComponent(resolvedSessionId)}`
        : this.cancelUrl,
    };
  }
}

export function createPaymentGateway(
  paymentsConfig: AppConfig["payments"],
  appUrl: string,
): PaymentGateway {
  if (paymentsConfig.provider === "stripe") {
    return new StripePaymentProvider({
      secretKey: paymentsConfig.stripeSecretKey,
      successUrl: paymentsConfig.stripeSuccessUrl,
      cancelUrl: paymentsConfig.stripeCancelUrl,
    });
  }

  return new MockPaymentProvider({ baseUrl: appUrl });
}
