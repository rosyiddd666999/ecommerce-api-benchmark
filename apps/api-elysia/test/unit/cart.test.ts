import { describe, expect, it } from "bun:test";
import { createTestClient } from "../helpers/api-client";
import { createTestAppBundle } from "../helpers/test-app";

async function registerCustomer(
  api: ReturnType<typeof createTestClient>,
  email: string,
) {
  const res = await api.api.v1.auth.register.post({
    name: "Cart Customer",
    email,
    password: "CorrectHorseBatteryStaple1!",
  });
  expect(res.status).toBe(201);
  return {
    token: res.data?.data.access_token ?? "",
    userId: res.data?.data.user.id ?? 0,
  };
}

describe("Cart API routes (unit)", () => {
  it("enforces authentication, validates stock/color, increments same product/color, computes live totals, and isolates ownership", async () => {
    const bundle = createTestAppBundle();
    const api = createTestClient(bundle.app);

    const unauth = await api.api.v1.cart.get();
    expect(unauth.status).toBe(401);

    const cat = await bundle.categories.create({ name: "Audio Gear" });
    const discounted = await bundle.products.create({
      title: "Studio Headphones",
      description:
        "Reference studio headphones with replaceable earpads and cable.",
      price: 2_000_000,
      priceAfterDiscount: 1_600_000,
      quantity: 5,
      categoryId: cat.id,
      colors: ["black", "silver"],
      active: true,
    });
    const colorless = await bundle.products.create({
      title: "Audio Stand",
      description:
        "Weighted machined aluminum stand designed for desk audio equipment.",
      price: 250_000,
      priceAfterDiscount: null,
      quantity: 3,
      categoryId: cat.id,
      colors: [],
      active: true,
    });
    const inactive = await bundle.products.create({
      title: "Discontinued Cable",
      description:
        "Discontinued braided cable not visible to customers for checkout.",
      price: 100_000,
      quantity: 10,
      categoryId: cat.id,
      colors: [],
      active: false,
    });

    const buyer = await registerCustomer(api, "buyer@example.com");
    const other = await registerCustomer(api, "other@example.com");
    const buyerHeaders = { authorization: `Bearer ${buyer.token}` };
    const otherHeaders = { authorization: `Bearer ${other.token}` };

    // Empty cart created lazily
    const initialCart = await api.api.v1.cart.get({ headers: buyerHeaders });
    expect(initialCart.status).toBe(200);
    expect(initialCart.data?.data.items).toEqual([]);
    expect(initialCart.data?.data.subtotal).toBe(0);
    expect(initialCart.data?.data.total_items).toBe(0);

    // Invalid color rejected
    const badColor = await api.api.v1.cart.items.post(
      { product_id: discounted.id, quantity: 1, color: "purple" },
      { headers: buyerHeaders },
    );
    expect(badColor.status).toBe(400);

    // Inactive product rejected with 404
    const addInactive = await api.api.v1.cart.items.post(
      { product_id: inactive.id, quantity: 1 },
      { headers: buyerHeaders },
    );
    expect(addInactive.status).toBe(404);

    // Add item using effective discounted unit price
    const add1 = await api.api.v1.cart.items.post(
      { product_id: discounted.id, quantity: 2, color: "black" },
      { headers: buyerHeaders },
    );
    expect(add1.status).toBe(200);
    expect(add1.data?.data.items.length).toBe(1);
    expect(add1.data?.data.items[0]?.unit_price).toBe(1_600_000);
    expect(add1.data?.data.items[0]?.line_total).toBe(3_200_000);
    expect(add1.data?.data.items[0]?.available_stock).toBe(5);
    expect(add1.data?.data.subtotal).toBe(3_200_000);
    expect(add1.data?.data.total_items).toBe(2);

    // Adding same product+color increments quantity instead of duplicating line
    const add2 = await api.api.v1.cart.items.post(
      { product_id: discounted.id, quantity: 2, color: "black" },
      { headers: buyerHeaders },
    );
    expect(add2.status).toBe(200);
    expect(add2.data?.data.items.length).toBe(1);
    expect(add2.data?.data.items[0]?.quantity).toBe(4);
    expect(add2.data?.data.items[0]?.line_total).toBe(6_400_000);

    // Incrementing past available stock returns 409 INSUFFICIENT_STOCK
    const addOverStock = await api.api.v1.cart.items.post(
      { product_id: discounted.id, quantity: 2, color: "black" },
      { headers: buyerHeaders },
    );
    expect(addOverStock.status).toBe(409);

    // Add colorless product twice -> increments quantity seamlessly
    await api.api.v1.cart.items.post(
      { product_id: colorless.id, quantity: 1 },
      { headers: buyerHeaders },
    );
    const addColorless2 = await api.api.v1.cart.items.post(
      { product_id: colorless.id, quantity: 2 },
      { headers: buyerHeaders },
    );
    expect(addColorless2.status).toBe(200);
    expect(addColorless2.data?.data.items.length).toBe(2);
    expect(addColorless2.data?.data.total_items).toBe(7);
    expect(addColorless2.data?.data.subtotal).toBe(4 * 1_600_000 + 3 * 250_000);

    const firstItemId = add1.data?.data.items[0]?.id ?? 0;

    // Cross-user isolation on PATCH and DELETE
    const crossPatch = await api.api.v1.cart
      .items({ id: firstItemId })
      .patch({ quantity: 1 }, { headers: otherHeaders });
    expect(crossPatch.status).toBe(404);

    const crossDelete = await api.api.v1.cart
      .items({ id: firstItemId })
      .delete(undefined, { headers: otherHeaders });
    expect(crossDelete.status).toBe(404);

    // Update item quantity and validate stock bound
    const overPatch = await api.api.v1.cart
      .items({ id: firstItemId })
      .patch({ quantity: 6 }, { headers: buyerHeaders });
    expect(overPatch.status).toBe(409);

    const okPatch = await api.api.v1.cart
      .items({ id: firstItemId })
      .patch({ quantity: 3 }, { headers: buyerHeaders });
    expect(okPatch.status).toBe(200);
    expect(okPatch.data?.data.items[0]?.quantity).toBe(3);

    // Live price update reflected on GET /cart
    await bundle.products.update(discounted.id, { priceAfterDiscount: null });
    const liveCart = await api.api.v1.cart.get({ headers: buyerHeaders });
    expect(liveCart.data?.data.items[0]?.unit_price).toBe(2_000_000);
    expect(liveCart.data?.data.subtotal).toBe(3 * 2_000_000 + 3 * 250_000);

    // Remove single item
    const removed = await api.api.v1.cart
      .items({ id: firstItemId })
      .delete(undefined, { headers: buyerHeaders });
    expect(removed.status).toBe(200);
    expect(removed.data?.data.items.length).toBe(1);

    // Clear entire cart
    const cleared = await api.api.v1.cart.delete(undefined, {
      headers: buyerHeaders,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.data?.data.items).toEqual([]);
    expect(cleared.data?.data.subtotal).toBe(0);
    expect(cleared.data?.data.total_items).toBe(0);
  });
});
