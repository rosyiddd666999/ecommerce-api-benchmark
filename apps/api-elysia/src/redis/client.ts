import Redis, { type RedisOptions } from "ioredis";

export interface CreateRedisClientOptions {
  url: string;
  password?: string;
  enableOfflineQueue?: boolean;
  maxRetriesPerRequest?: number | null;
}

export function createRedisClient(options: CreateRedisClientOptions): Redis {
  const redisOptions: RedisOptions = {
    password: options.password || undefined,
    lazyConnect: true,
    enableOfflineQueue: options.enableOfflineQueue ?? false,
    maxRetriesPerRequest:
      options.maxRetriesPerRequest === undefined
        ? 1
        : options.maxRetriesPerRequest,
    connectTimeout: 2000,
  };

  return new Redis(options.url, redisOptions);
}
