export const SEED_PASSWORD_CONFIG = {
  algorithm: "argon2id",
  memoryCost: 19456,
  timeCost: 2,
} as const;

export const DEFAULT_CUSTOMER_PASSWORD = "CustomerPassword123!";

export interface SeedProfile {
  categoryCount: number;
  productCount: number;
  userCount: number;
  couponCount: number;
  benchmarkProductsPrefix: number;
  analyzeTables: boolean;
}

export const DEV_SEED_PROFILE: SeedProfile = {
  categoryCount: 50,
  productCount: 10_000,
  userCount: 1_000,
  couponCount: 5,
  benchmarkProductsPrefix: 100,
  analyzeTables: true,
};

export const TEST_SEED_PROFILE: SeedProfile = {
  categoryCount: 3,
  productCount: 20,
  userCount: 5,
  couponCount: 2,
  benchmarkProductsPrefix: 10,
  analyzeTables: false,
};

/**
 * Deterministic Mulberry32 PRNG so seed data is reproducible without extra dependencies.
 */
export function createRng(seed = 42): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function hashSeedPassword(password: string): Promise<string> {
  return Bun.password.hash(password, SEED_PASSWORD_CONFIG);
}

export interface SeedBuildOptions {
  profile: SeedProfile;
  adminEmail: string;
  adminPasswordHash: string;
  customerPasswordHash: string;
  randomSeed?: number;
}

export function buildSeedDataset(options: SeedBuildOptions) {
  const {
    profile,
    adminEmail,
    adminPasswordHash,
    customerPasswordHash,
    randomSeed = 42,
  } = options;
  const rng = createRng(randomSeed);

  const categoryRows = Array.from(
    { length: profile.categoryCount },
    (_, index) => {
      const id = index + 1;
      const padded = String(id).padStart(2, "0");
      return {
        id,
        name: `Category ${padded}`,
        slug: `category-${padded}`,
        imageKey: `categories/${id}.webp`,
      };
    },
  );

  const userRows = Array.from({ length: profile.userCount }, (_, index) => {
    const id = index + 1;
    const isAdmin = id === 1;
    return {
      id,
      name: isAdmin ? "Admin User" : `Customer ${id}`,
      email: isAdmin ? adminEmail.toLowerCase() : `customer${id}@example.test`,
      phone: `0812${String(id).padStart(8, "0")}`,
      passwordHash: isAdmin ? adminPasswordHash : customerPasswordHash,
      role: (isAdmin ? "admin" : "customer") as "admin" | "customer",
      active: true,
      addresses: [
        {
          recipient: isAdmin ? "Admin User" : `Customer ${id}`,
          phone: `0812${String(id).padStart(8, "0")}`,
          street: `Jl. Contoh No. ${id}`,
          city: "Bandung",
          postal_code: "40123",
          country: "ID",
          is_default: true,
        },
      ],
    };
  });

  const colorPalette = ["black", "white", "navy", "olive", "sand"];
  const productRows = Array.from(
    { length: profile.productCount },
    (_, index) => {
      const id = index + 1;
      const isBenchProduct = id <= profile.benchmarkProductsPrefix;
      const categoryId = isBenchProduct
        ? 1
        : (index % profile.categoryCount) + 1;
      // Price steps of 1,000 IDR within 10,000 - 5,000,000 IDR.
      const price = (10 + Math.floor(rng() * 4991)) * 1000;
      const hasDiscount = id % 4 === 0;
      const priceAfterDiscount = hasDiscount ? Math.floor(price * 0.9) : null;
      const quantity = isBenchProduct ? 1_000_000 : 10 + Math.floor(rng() * 91);
      const colors = isBenchProduct
        ? ["black", "white"]
        : [
            colorPalette[id % colorPalette.length] ?? "black",
            colorPalette[(id + 1) % colorPalette.length] ?? "white",
          ];

      return {
        id,
        categoryId,
        title: `Product ${String(id).padStart(5, "0")}`,
        slug: `product-${String(id).padStart(5, "0")}`,
        description: `Deterministic catalog description for product ${id} in category ${categoryId}.`,
        price,
        priceAfterDiscount,
        quantity,
        sold: 0,
        colors,
        imageCoverKey: `products/${id}/cover.webp`,
        images: [] as string[],
        ratingsAverage: null,
        ratingsQuantity: 0,
        active: true,
      };
    },
  );

  const now = Date.now();
  const oneYearMs = 365 * 24 * 60 * 60 * 1000;
  const baseCoupons = [
    {
      id: 1,
      code: "HEMAT10",
      type: "percent" as const,
      value: 10,
      minPurchase: 100_000,
      maxDiscount: 50_000,
      quota: 1000,
      perUserLimit: 1,
      startsAt: new Date(now - 86_400_000),
      expiresAt: new Date(now + oneYearMs),
      active: true,
      createdBy: 1,
    },
    {
      id: 2,
      code: "POTONG20K",
      type: "fixed" as const,
      value: 20_000,
      minPurchase: 150_000,
      maxDiscount: null,
      quota: 500,
      perUserLimit: 2,
      startsAt: new Date(now - 86_400_000),
      expiresAt: new Date(now + oneYearMs),
      active: true,
      createdBy: 1,
    },
    {
      id: 3,
      code: "WELCOME20",
      type: "percent" as const,
      value: 20,
      minPurchase: 200_000,
      maxDiscount: 100_000,
      quota: 250,
      perUserLimit: 1,
      startsAt: new Date(now - 86_400_000),
      expiresAt: new Date(now + oneYearMs),
      active: true,
      createdBy: 1,
    },
    {
      id: 4,
      code: "FLAT50K",
      type: "fixed" as const,
      value: 50_000,
      minPurchase: 300_000,
      maxDiscount: null,
      quota: null,
      perUserLimit: 3,
      startsAt: new Date(now - 86_400_000),
      expiresAt: new Date(now + oneYearMs),
      active: true,
      createdBy: 1,
    },
    {
      id: 5,
      code: "EXPIRED15",
      type: "percent" as const,
      value: 15,
      minPurchase: 50_000,
      maxDiscount: 30_000,
      quota: 100,
      perUserLimit: 1,
      startsAt: new Date(now - 30 * 86_400_000),
      expiresAt: new Date(now - 86_400_000),
      active: false,
      createdBy: 1,
    },
  ];

  const couponRows = baseCoupons.slice(0, profile.couponCount);

  return {
    categories: categoryRows,
    users: userRows,
    products: productRows,
    coupons: couponRows,
  };
}
