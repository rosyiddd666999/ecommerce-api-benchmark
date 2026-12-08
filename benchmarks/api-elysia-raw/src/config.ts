export interface RawBenchmarkConfig {
  nodeEnv: string;
  port: number;
  databaseUrl: string;
  databasePoolSize: number;
  shippingFlatIdr: number;
  s3PublicUrl: string;
  stripeSuccessBaseUrl: string;
  benchmarkMode: boolean;
}

export function loadRawBenchmarkConfig(
  env: Record<string, string | undefined> = process.env,
): RawBenchmarkConfig {
  const nodeEnv = (env.NODE_ENV ?? "development").trim().toLowerCase();
  const benchmarkMode =
    (env.BENCHMARK_MODE ?? "false").trim().toLowerCase() === "true";

  if (nodeEnv === "production" && benchmarkMode) {
    throw new Error(
      "FATAL: BENCHMARK_MODE=true is forbidden when NODE_ENV=production",
    );
  }

  const port = Number(env.PORT ?? 3000);
  const databasePoolSize = Number(env.DATABASE_POOL_SIZE ?? 10);
  const shippingFlatIdr = Number(env.SHIPPING_FLAT_IDR ?? 15_000);
  const databaseUrl =
    env.DATABASE_URL ?? "mysql://app:app@127.0.0.1:3306/ecommerce";
  const s3PublicUrl = (
    env.S3_PUBLIC_URL ?? "http://localhost:9000/ecommerce"
  ).replace(/\/+$/, "");
  const stripeSuccessUrl =
    env.STRIPE_SUCCESS_URL ?? "http://localhost:3001/checkout/success";
  const stripeSuccessBaseUrl = stripeSuccessUrl.replace(
    /\/checkout\/success\/?$/,
    "",
  );

  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: ${String(env.PORT)}`);
  }
  if (!Number.isSafeInteger(databasePoolSize) || databasePoolSize < 1) {
    throw new Error(
      `Invalid DATABASE_POOL_SIZE: ${String(env.DATABASE_POOL_SIZE)}`,
    );
  }
  if (!Number.isSafeInteger(shippingFlatIdr) || shippingFlatIdr < 0) {
    throw new Error(
      `Invalid SHIPPING_FLAT_IDR: ${String(env.SHIPPING_FLAT_IDR)}`,
    );
  }

  return {
    nodeEnv,
    port,
    databaseUrl,
    databasePoolSize,
    shippingFlatIdr,
    s3PublicUrl,
    stripeSuccessBaseUrl,
    benchmarkMode,
  };
}
