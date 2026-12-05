export type NodeEnv = "development" | "test" | "production";
export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace";
export type PaymentProvider = "mock" | "stripe";

export interface AppConfig {
  nodeEnv: NodeEnv;
  port: number;
  appUrl: string;
  apiUrl: string;
  allowedOrigins: string[];
  trustProxy: boolean;
  logLevel: LogLevel;
  tz: string;
  database: {
    url: string;
    poolSize: number;
  };
  redis: {
    url: string;
    password: string;
  };
  s3: {
    endpoint: string;
    publicEndpoint: string;
    publicUrl: string;
    region: string;
    bucket: string;
    accessKey: string;
    secretKey: string;
    forcePathStyle: boolean;
  };
  auth: {
    jwtAccessSecret: string;
    jwtRefreshSecret: string;
    jwtAccessTtl: string;
    jwtRefreshTtl: string;
    cookieSecure: boolean;
    cookieDomain: string;
  };
  payments: {
    provider: PaymentProvider;
    shippingFlatIdr: number;
    stripeSecretKey: string;
    stripeWebhookSecret: string;
    stripeSuccessUrl: string;
    stripeCancelUrl: string;
  };
  queue: {
    prefix: string;
  };
  email: {
    smtpHost: string;
    smtpPort: number;
    smtpUser: string;
    smtpPassword: string;
    from: string;
  };
  admin: {
    email: string;
    password: string;
  };
  observability: {
    metricsEnabled: boolean;
    otelEnabled: boolean;
  };
  rateLimit: {
    enabled: boolean;
    authMax: number;
    ordersMax: number;
    productsMax: number;
    apiMax: number;
  };
  benchmarkMode: boolean;
}

export class ConfigValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid environment configuration:\n- ${issues.join("\n- ")}`);
    this.name = "ConfigValidationError";
    this.issues = issues;
  }
}

type EnvRecord = Record<string, string | undefined>;

const TTL_PATTERN = /^\d+[smhd]$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readRaw(env: EnvRecord, key: string): string | undefined {
  const value = env[key];
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseRequiredString(
  env: EnvRecord,
  key: string,
  issues: string[],
  options: { minLength?: number; isSecret?: boolean } = {},
): string {
  const value = readRaw(env, key);
  if (value === undefined) {
    issues.push(`${key}: required environment variable is missing`);
    return "";
  }
  if (options.minLength !== undefined && value.length < options.minLength) {
    issues.push(
      options.isSecret
        ? `${key}: secret must be at least ${options.minLength} characters`
        : `${key}: must be at least ${options.minLength} characters`,
    );
  }
  return value;
}

function parseOptionalString(
  env: EnvRecord,
  key: string,
  defaultValue = "",
): string {
  return readRaw(env, key) ?? defaultValue;
}

function parseBoolean(
  env: EnvRecord,
  key: string,
  defaultValue: boolean,
  issues: string[],
): boolean {
  const value = readRaw(env, key);
  if (value === undefined) {
    return defaultValue;
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  issues.push(`${key}: must be 'true' or 'false'`);
  return defaultValue;
}

function parseInteger(
  env: EnvRecord,
  key: string,
  defaultValue: number,
  issues: string[],
  bounds: { min: number; max?: number },
): number {
  const raw = readRaw(env, key);
  if (raw === undefined) {
    return defaultValue;
  }
  if (!/^-?\d+$/.test(raw)) {
    issues.push(`${key}: must be an integer`);
    return defaultValue;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < bounds.min) {
    issues.push(`${key}: must be an integer >= ${bounds.min}`);
    return defaultValue;
  }
  if (bounds.max !== undefined && parsed > bounds.max) {
    issues.push(`${key}: must be an integer <= ${bounds.max}`);
    return defaultValue;
  }
  return parsed;
}

function parseEnum<T extends string>(
  env: EnvRecord,
  key: string,
  allowed: readonly T[],
  defaultValue: T,
  issues: string[],
): T {
  const raw = readRaw(env, key);
  if (raw === undefined) {
    return defaultValue;
  }
  if ((allowed as readonly string[]).includes(raw)) {
    return raw as T;
  }
  issues.push(`${key}: must be one of ${allowed.join(", ")}`);
  return defaultValue;
}

function parseUrl(
  env: EnvRecord,
  key: string,
  allowedProtocols: readonly string[],
  issues: string[],
  options: { defaultValue?: string; containsSecret?: boolean } = {},
): string {
  const raw = readRaw(env, key) ?? options.defaultValue;
  if (raw === undefined) {
    issues.push(`${key}: required URL is missing`);
    return "";
  }
  try {
    const parsed = new URL(raw);
    if (!allowedProtocols.includes(parsed.protocol)) {
      issues.push(
        `${key}: URL protocol must be one of ${allowedProtocols.join(", ")}`,
      );
    }
    return raw;
  } catch {
    issues.push(
      options.containsSecret
        ? `${key}: must be a valid URL`
        : `${key}: must be a valid URL`,
    );
    return "";
  }
}

function parseOrigins(
  env: EnvRecord,
  key: string,
  defaultValue: string[],
  issues: string[],
): string[] {
  const raw = readRaw(env, key);
  if (raw === undefined) {
    return defaultValue;
  }
  const origins = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (origins.length === 0) {
    issues.push(`${key}: must contain at least one origin`);
    return defaultValue;
  }
  for (const origin of origins) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        issues.push(`${key}: origin must use http or https`);
      }
    } catch {
      issues.push(`${key}: contains an invalid origin URL`);
    }
  }
  return origins;
}

function parseTtl(
  env: EnvRecord,
  key: string,
  defaultValue: string,
  issues: string[],
): string {
  const value = readRaw(env, key) ?? defaultValue;
  if (!TTL_PATTERN.test(value)) {
    issues.push(`${key}: must match <number><s|m|h|d> (e.g. 15m, 7d)`);
  }
  return value;
}

/**
 * Parse and validate runtime configuration from environment variables.
 * Throws ConfigValidationError without including secret values in messages.
 */
export function loadConfig(rawEnv: EnvRecord = process.env): AppConfig {
  const issues: string[] = [];

  const nodeEnv = parseEnum<NodeEnv>(
    rawEnv,
    "NODE_ENV",
    ["development", "test", "production"],
    "development",
    issues,
  );
  const isProd = nodeEnv === "production";

  const port = parseInteger(rawEnv, "PORT", 3000, issues, {
    min: 1,
    max: 65535,
  });
  const appUrl = parseUrl(rawEnv, "APP_URL", ["http:", "https:"], issues, {
    defaultValue: "http://localhost:3000",
  });
  const apiUrl = parseUrl(rawEnv, "API_URL", ["http:", "https:"], issues, {
    defaultValue: appUrl || "http://localhost:3000",
  });
  const allowedOrigins = parseOrigins(
    rawEnv,
    "ALLOWED_ORIGINS",
    ["http://localhost:3001"],
    issues,
  );
  const trustProxy = parseBoolean(rawEnv, "TRUST_PROXY", false, issues);
  const logLevel = parseEnum<LogLevel>(
    rawEnv,
    "LOG_LEVEL",
    ["fatal", "error", "warn", "info", "debug", "trace"],
    "info",
    issues,
  );
  const tz = parseOptionalString(rawEnv, "TZ", "UTC");

  const databaseUrl = parseUrl(rawEnv, "DATABASE_URL", ["mysql:"], issues, {
    containsSecret: true,
  });
  const databasePoolSize = parseInteger(
    rawEnv,
    "DATABASE_POOL_SIZE",
    10,
    issues,
    { min: 1, max: 100 },
  );

  const redisUrl = parseUrl(
    rawEnv,
    "REDIS_URL",
    ["redis:", "rediss:"],
    issues,
    { containsSecret: true },
  );
  const redisPassword = parseOptionalString(rawEnv, "REDIS_PASSWORD");

  const s3Endpoint = parseUrl(
    rawEnv,
    "S3_ENDPOINT",
    ["http:", "https:"],
    issues,
  );
  const s3PublicEndpoint = parseUrl(
    rawEnv,
    "S3_PUBLIC_ENDPOINT",
    ["http:", "https:"],
    issues,
    { defaultValue: s3Endpoint || undefined },
  );
  const s3Bucket = parseRequiredString(rawEnv, "S3_BUCKET", issues, {
    minLength: 3,
  });
  const s3PublicUrl = parseUrl(
    rawEnv,
    "S3_PUBLIC_URL",
    ["http:", "https:"],
    issues,
    {
      defaultValue:
        s3PublicEndpoint && s3Bucket
          ? `${s3PublicEndpoint.replace(/\/$/, "")}/${s3Bucket}`
          : undefined,
    },
  );
  const s3Region = parseOptionalString(rawEnv, "S3_REGION", "us-east-1");
  const s3AccessKey = parseRequiredString(rawEnv, "S3_ACCESS_KEY", issues, {
    isSecret: true,
  });
  const s3SecretKey = parseRequiredString(rawEnv, "S3_SECRET_KEY", issues, {
    isSecret: true,
  });
  const s3ForcePathStyle = parseBoolean(
    rawEnv,
    "S3_FORCE_PATH_STYLE",
    true,
    issues,
  );

  const minJwtLen = isProd ? 32 : 8;
  const jwtAccessSecret = parseRequiredString(
    rawEnv,
    "JWT_ACCESS_SECRET",
    issues,
    { minLength: minJwtLen, isSecret: true },
  );
  const jwtRefreshSecret = parseRequiredString(
    rawEnv,
    "JWT_REFRESH_SECRET",
    issues,
    { minLength: minJwtLen, isSecret: true },
  );
  if (
    jwtAccessSecret.length > 0 &&
    jwtRefreshSecret.length > 0 &&
    jwtAccessSecret === jwtRefreshSecret
  ) {
    issues.push("JWT_REFRESH_SECRET: must differ from JWT_ACCESS_SECRET");
  }
  const jwtAccessTtl = parseTtl(rawEnv, "JWT_ACCESS_TTL", "15m", issues);
  const jwtRefreshTtl = parseTtl(rawEnv, "JWT_REFRESH_TTL", "7d", issues);
  const cookieSecure = parseBoolean(rawEnv, "COOKIE_SECURE", isProd, issues);
  const cookieDomain = parseOptionalString(rawEnv, "COOKIE_DOMAIN");

  const provider = parseEnum<PaymentProvider>(
    rawEnv,
    "PAYMENT_PROVIDER",
    ["mock", "stripe"],
    "mock",
    issues,
  );
  const shippingFlatIdr = parseInteger(
    rawEnv,
    "SHIPPING_FLAT_IDR",
    15_000,
    issues,
    { min: 0 },
  );
  const stripeSecretKey = parseOptionalString(rawEnv, "STRIPE_SECRET_KEY");
  const stripeWebhookSecret = parseOptionalString(
    rawEnv,
    "STRIPE_WEBHOOK_SECRET",
  );
  if (provider === "stripe") {
    if (!stripeSecretKey || stripeSecretKey.includes("replace_me")) {
      issues.push(
        "STRIPE_SECRET_KEY: valid key is required when PAYMENT_PROVIDER=stripe",
      );
    }
    if (!stripeWebhookSecret || stripeWebhookSecret.includes("replace_me")) {
      issues.push(
        "STRIPE_WEBHOOK_SECRET: valid secret is required when PAYMENT_PROVIDER=stripe",
      );
    }
  }
  const stripeSuccessUrl = parseUrl(
    rawEnv,
    "STRIPE_SUCCESS_URL",
    ["http:", "https:"],
    issues,
    { defaultValue: "http://localhost:3001/checkout/success" },
  );
  const stripeCancelUrl = parseUrl(
    rawEnv,
    "STRIPE_CANCEL_URL",
    ["http:", "https:"],
    issues,
    { defaultValue: "http://localhost:3001/checkout/cancel" },
  );

  const queuePrefix = parseOptionalString(rawEnv, "QUEUE_PREFIX", "ecommerce");
  const smtpHost = parseOptionalString(rawEnv, "SMTP_HOST", "127.0.0.1");
  const smtpPort = parseInteger(rawEnv, "SMTP_PORT", 1025, issues, {
    min: 1,
    max: 65535,
  });
  const smtpUser = parseOptionalString(rawEnv, "SMTP_USER");
  const smtpPassword = parseOptionalString(rawEnv, "SMTP_PASSWORD");
  const emailFrom = parseOptionalString(
    rawEnv,
    "EMAIL_FROM",
    "no-reply@example.test",
  );

  const adminEmail = parseOptionalString(
    rawEnv,
    "ADMIN_EMAIL",
    "admin@example.com",
  ).toLowerCase();
  if (!EMAIL_PATTERN.test(adminEmail)) {
    issues.push("ADMIN_EMAIL: must be a valid email address");
  }
  const adminPassword = parseOptionalString(
    rawEnv,
    "ADMIN_PASSWORD",
    "AdminPassword123!",
  );
  if (adminPassword.length < 12) {
    issues.push("ADMIN_PASSWORD: secret must be at least 12 characters");
  }

  const metricsEnabled = parseBoolean(rawEnv, "METRICS_ENABLED", true, issues);
  const otelEnabled = parseBoolean(rawEnv, "OTEL_ENABLED", false, issues);

  const rateLimitEnabled = parseBoolean(
    rawEnv,
    "RATE_LIMIT_ENABLED",
    true,
    issues,
  );
  const rateLimitAuthMax = parseInteger(
    rawEnv,
    "RATE_LIMIT_AUTH_MAX",
    10,
    issues,
    { min: 1 },
  );
  const rateLimitOrdersMax = parseInteger(
    rawEnv,
    "RATE_LIMIT_ORDERS_MAX",
    30,
    issues,
    { min: 1 },
  );
  const rateLimitProductsMax = parseInteger(
    rawEnv,
    "RATE_LIMIT_PRODUCTS_MAX",
    120,
    issues,
    { min: 1 },
  );
  const rateLimitApiMax = parseInteger(
    rawEnv,
    "RATE_LIMIT_API_MAX",
    300,
    issues,
    { min: 1 },
  );

  const benchmarkMode = parseBoolean(rawEnv, "BENCHMARK_MODE", false, issues);
  if (isProd && benchmarkMode) {
    issues.push("BENCHMARK_MODE: must never be true when NODE_ENV=production");
  }

  if (issues.length > 0) {
    throw new ConfigValidationError(issues);
  }

  return {
    nodeEnv,
    port,
    appUrl,
    apiUrl,
    allowedOrigins,
    trustProxy,
    logLevel,
    tz,
    database: {
      url: databaseUrl,
      poolSize: databasePoolSize,
    },
    redis: {
      url: redisUrl,
      password: redisPassword,
    },
    s3: {
      endpoint: s3Endpoint,
      publicEndpoint: s3PublicEndpoint,
      publicUrl: s3PublicUrl,
      region: s3Region,
      bucket: s3Bucket,
      accessKey: s3AccessKey,
      secretKey: s3SecretKey,
      forcePathStyle: s3ForcePathStyle,
    },
    auth: {
      jwtAccessSecret,
      jwtRefreshSecret,
      jwtAccessTtl,
      jwtRefreshTtl,
      cookieSecure,
      cookieDomain,
    },
    payments: {
      provider,
      shippingFlatIdr,
      stripeSecretKey,
      stripeWebhookSecret,
      stripeSuccessUrl,
      stripeCancelUrl,
    },
    queue: {
      prefix: queuePrefix,
    },
    email: {
      smtpHost,
      smtpPort,
      smtpUser,
      smtpPassword,
      from: emailFrom,
    },
    admin: {
      email: adminEmail,
      password: adminPassword,
    },
    observability: {
      metricsEnabled,
      otelEnabled,
    },
    rateLimit: {
      enabled: rateLimitEnabled,
      authMax: rateLimitAuthMax,
      ordersMax: rateLimitOrdersMax,
      productsMax: rateLimitProductsMax,
      apiMax: rateLimitApiMax,
    },
    benchmarkMode,
  };
}

/**
 * Return a log-safe snapshot of AppConfig with all credentials redacted.
 */
export function redactConfig(config: AppConfig) {
  return {
    nodeEnv: config.nodeEnv,
    port: config.port,
    appUrl: config.appUrl,
    apiUrl: config.apiUrl,
    allowedOrigins: config.allowedOrigins,
    trustProxy: config.trustProxy,
    logLevel: config.logLevel,
    tz: config.tz,
    database: {
      url: "[REDACTED]",
      poolSize: config.database.poolSize,
    },
    redis: {
      url: "[REDACTED]",
      password: config.redis.password ? "[REDACTED]" : "",
    },
    s3: {
      endpoint: config.s3.endpoint,
      publicEndpoint: config.s3.publicEndpoint,
      publicUrl: config.s3.publicUrl,
      region: config.s3.region,
      bucket: config.s3.bucket,
      accessKey: "[REDACTED]",
      secretKey: "[REDACTED]",
      forcePathStyle: config.s3.forcePathStyle,
    },
    auth: {
      jwtAccessSecret: "[REDACTED]",
      jwtRefreshSecret: "[REDACTED]",
      jwtAccessTtl: config.auth.jwtAccessTtl,
      jwtRefreshTtl: config.auth.jwtRefreshTtl,
      cookieSecure: config.auth.cookieSecure,
      cookieDomain: config.auth.cookieDomain,
    },
    payments: {
      provider: config.payments.provider,
      shippingFlatIdr: config.payments.shippingFlatIdr,
      stripeSecretKey: config.payments.stripeSecretKey ? "[REDACTED]" : "",
      stripeWebhookSecret: config.payments.stripeWebhookSecret
        ? "[REDACTED]"
        : "",
    },
    queue: config.queue,
    email: {
      smtpHost: config.email.smtpHost,
      smtpPort: config.email.smtpPort,
      smtpUser: config.email.smtpUser ? "[REDACTED]" : "",
      smtpPassword: config.email.smtpPassword ? "[REDACTED]" : "",
      from: config.email.from,
    },
    observability: config.observability,
    rateLimit: config.rateLimit,
    benchmarkMode: config.benchmarkMode,
  };
}
