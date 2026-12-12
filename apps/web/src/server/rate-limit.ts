import { AppError } from "@repo/shared/errors";
import { z } from "zod";
import { redisClient } from "./redis.js";

export const API_LIMIT = 120;
const WINDOW_MS = 60_000;
const resultSchema = z.tuple([
  z.union([z.literal(0), z.literal(1)]),
  z.number().int().nonnegative(),
  z.number().int().nonnegative(),
]);

const slidingWindow = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
local count = redis.call('ZCARD', KEYS[1])
local allowed = 0
if count < limit then
  redis.call('ZADD', KEYS[1], now, ARGV[3])
  redis.call('PEXPIRE', KEYS[1], window)
  count = count + 1
  allowed = 1
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
local reset = math.ceil((tonumber(oldest[2]) + window) / 1000)
return {allowed, limit - count, reset}
`;

export interface RateLimit {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
}

export async function applyRateLimit(
  key: string,
  requestId: string,
  limit = API_LIMIT,
  windowMs = WINDOW_MS,
): Promise<RateLimit> {
  try {
    const [allowed, remaining, resetAt] = resultSchema.parse(
      await redisClient().eval(
        slidingWindow,
        1,
        `notebook-studio:rate:${key}`,
        windowMs,
        limit,
        requestId,
      ),
    );
    return { allowed: allowed === 1, limit, remaining, resetAt };
  } catch {
    throw new AppError(
      "PROVIDER_UNAVAILABLE",
      "Rate limiting is temporarily unavailable.",
      503,
    );
  }
}
