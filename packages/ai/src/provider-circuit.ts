import { randomUUID } from "node:crypto";

interface CircuitRedis {
  eval(script: string, keys: number, ...args: string[]): Promise<unknown>;
  exists(key: string): Promise<number>;
}

export interface ProviderCircuit {
  isOpen(provider: string): Promise<boolean>;
  record(provider: string, failed: boolean): Promise<void>;
}

const recordResult = `
if redis.call('EXISTS', KEYS[3]) == 1 then return end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local cutoff = now - 60000
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', cutoff)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', cutoff)
redis.call('ZADD', KEYS[1], now, ARGV[1])
redis.call('PEXPIRE', KEYS[1], 60000)
if ARGV[2] == '1' then
  redis.call('ZADD', KEYS[2], now, ARGV[1])
  redis.call('PEXPIRE', KEYS[2], 60000)
end
local total = redis.call('ZCARD', KEYS[1])
local failures = redis.call('ZCARD', KEYS[2])
if total >= 10 and failures * 10 > total * 3 then
  redis.call('SET', KEYS[3], '1', 'PX', 30000)
  redis.call('DEL', KEYS[1], KEYS[2])
end
`;

export function createRedisProviderCircuit(
  redis: CircuitRedis,
): ProviderCircuit {
  const key = (provider: string) => `notebook-studio:models:{${provider}}`;
  return {
    async isOpen(provider) {
      return (await redis.exists(`${key(provider)}:open`)) > 0;
    },
    async record(provider, failed) {
      const prefix = key(provider);
      await redis.eval(
        recordResult,
        3,
        `${prefix}:all`,
        `${prefix}:failures`,
        `${prefix}:open`,
        randomUUID(),
        failed ? "1" : "0",
      );
    },
  };
}
