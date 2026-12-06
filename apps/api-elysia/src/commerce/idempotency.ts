import { createHash } from "node:crypto";
import type { ShippingAddress } from "../db/schema/commerce";
import { ValidationAppError } from "../errors/app-error";
import type { CheckoutItemInput } from "./order-repository";

export const MAX_IDEMPOTENCY_KEY_LENGTH = 100;

export function extractIdempotencyKey(request: Request): string {
  const raw = request.headers.get("idempotency-key");
  const trimmed = raw?.trim() ?? "";

  if (trimmed.length === 0 || trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new ValidationAppError("Request validation failed", {
      details: [
        {
          path: "headers.idempotency-key",
          message: `Idempotency-Key header is required (1-${MAX_IDEMPOTENCY_KEY_LENGTH} characters)`,
        },
      ],
    });
  }

  return trimmed;
}

export function computeCheckoutPayloadHash(input: {
  items?: CheckoutItemInput[];
  shippingAddress?: ShippingAddress;
  couponCode?: string | null;
}): string {
  const canonical = {
    mode: input.items !== undefined ? "direct" : "cart",
    items:
      input.items !== undefined
        ? input.items.map((item) => ({
            product_id: item.productId,
            quantity: item.quantity,
            color: item.color?.trim() || null,
          }))
        : null,
    shipping_address: input.shippingAddress
      ? {
          recipient: input.shippingAddress.recipient.trim(),
          phone: input.shippingAddress.phone.trim(),
          street: input.shippingAddress.street.trim(),
          city: input.shippingAddress.city.trim(),
          postal_code: input.shippingAddress.postal_code.trim(),
          country: input.shippingAddress.country.trim().toUpperCase(),
        }
      : null,
    coupon_code: input.couponCode?.trim().toUpperCase() || null,
  };

  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
