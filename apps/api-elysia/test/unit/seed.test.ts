import { describe, expect, it } from "bun:test";
import {
  buildSeedDataset,
  DEV_SEED_PROFILE,
  TEST_SEED_PROFILE,
} from "../../src/db/seed/data";

describe("Deterministic seed dataset", () => {
  it("builds reproducible dev/benchmark dataset with 50/10k/1k/5 counts", () => {
    const first = buildSeedDataset({
      profile: DEV_SEED_PROFILE,
      adminEmail: "Admin@Example.com",
      adminPasswordHash: "admin-hash",
      customerPasswordHash: "customer-hash",
    });
    const second = buildSeedDataset({
      profile: DEV_SEED_PROFILE,
      adminEmail: "Admin@Example.com",
      adminPasswordHash: "admin-hash",
      customerPasswordHash: "customer-hash",
    });

    expect(first.categories).toHaveLength(50);
    expect(first.products).toHaveLength(10_000);
    expect(first.users).toHaveLength(1_000);
    expect(first.coupons).toHaveLength(5);

    expect(first.users[0]?.id).toBe(1);
    expect(first.users[0]?.role).toBe("admin");
    expect(first.users[0]?.email).toBe("admin@example.com");
    expect(first.users[1]?.role).toBe("customer");

    for (const product of first.products.slice(0, 100)) {
      expect(product.categoryId).toBe(1);
      expect(product.quantity).toBe(1_000_000);
      expect(product.colors).toContain("black");
    }

    expect(first.products.slice(0, 25)).toEqual(second.products.slice(0, 25));
  });

  it("builds compact test dataset with 3/20/5/2 counts", () => {
    const dataset = buildSeedDataset({
      profile: TEST_SEED_PROFILE,
      adminEmail: "admin@example.com",
      adminPasswordHash: "admin-hash",
      customerPasswordHash: "customer-hash",
    });

    expect(dataset.categories).toHaveLength(3);
    expect(dataset.products).toHaveLength(20);
    expect(dataset.users).toHaveLength(5);
    expect(dataset.coupons).toHaveLength(2);
  });
});
