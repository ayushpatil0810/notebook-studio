import { randomUUID } from "node:crypto";

type AlertRedis = {
  eval(script: string, keys: number, ...args: string[]): Promise<unknown>;
};

const policy = {
  classifier_unavailable: {
    limit: 1,
    severity: "critical",
    summary: "Notebook Studio classifier unavailable",
  },
  GUARDRAIL_BLOCKED: {
    limit: 10,
    severity: "warning",
    summary: "Notebook Studio guardrail block spike",
  },
  strippedInvalidCitations: {
    limit: 20,
    severity: "warning",
    summary: "Notebook Studio invalid citation spike",
  },
} as const;

const observe = `
local count = redis.call('INCRBY', KEYS[1], ARGV[1])
if count == tonumber(ARGV[1]) then redis.call('EXPIRE', KEYS[1], 300) end
if count < tonumber(ARGV[2]) then return 0 end
if not redis.call('SET', KEYS[2], ARGV[3], 'NX', 'EX', 300) then return 0 end
return count
`;

export function createGuardrailAlerts({
  routingKey,
  redis,
  warn,
  source,
  request = fetch,
}: {
  routingKey: string | undefined;
  redis: AlertRedis;
  warn: (rule: string) => void;
  source: string;
  request?: typeof fetch;
}) {
  async function report(rule: keyof typeof policy, count = 1) {
    if (!routingKey || !Number.isSafeInteger(count) || count < 1) return;
    const { limit, severity, summary } = policy[rule];
    const key = `{guardrail-alert:${rule}}`;
    const claim = randomUUID();
    let total: unknown;
    try {
      total = await redis.eval(
        observe,
        2,
        `${key}:count`,
        `${key}:delivery`,
        String(count),
        String(limit),
        claim,
      );
    } catch {
      warn(rule);
      return;
    }
    if (typeof total !== "number" || total < 1) return;
    try {
      const response = await request(
        "https://events.pagerduty.com/v2/enqueue",
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(2500),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            routing_key: routingKey,
            event_action: "trigger",
            dedup_key: `notebook-studio:${rule}`,
            payload: {
              summary,
              source,
              severity,
              custom_details: { count: total },
            },
          }),
        },
      );
      await response.body?.cancel();
      if (response.status !== 202)
        throw new Error("PagerDuty rejected guardrail event");
    } catch {
      warn(rule);
      await redis
        .eval(
          "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('DEL', KEYS[1]) end",
          1,
          `${key}:delivery`,
          claim,
        )
        .catch(() => warn(rule));
    }
  }

  return {
    event({ rule, action }: { rule: string; action: string }) {
      if (rule === "classifier_unavailable")
        return report("classifier_unavailable");
      if (action === "block") return report("GUARDRAIL_BLOCKED");
      return Promise.resolve();
    },
    citations(count: number) {
      return report("strippedInvalidCitations", count);
    },
  };
}
