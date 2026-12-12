import { Redis } from "ioredis";
import { webEnv } from "./env.js";
import { appLogger } from "./logger.js";

export function createRedis() {
  const redis = new Redis(webEnv().REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 4_000,
    commandTimeout: 5_000,
  });
  redis.on("error", () =>
    appLogger().warn({ service: "redis" }, "Redis connection error"),
  );
  return redis;
}

let client: Redis | undefined;

export function redisClient() {
  client ??= createRedis();
  return client;
}
