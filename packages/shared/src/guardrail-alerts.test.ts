import { expect, test, vi } from "vitest";
import { createGuardrailAlerts } from "./guardrail-alerts.js";

test("routes only threshold crossings and sends operational counts to PagerDuty", async () => {
  const redis = {
    eval: vi
      .fn()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(22)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1),
  };
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(null, { status: 202 }));
  const warn = vi.fn();
  const alerts = createGuardrailAlerts({
    routingKey: "fixture",
    redis,
    request,
    warn,
    source: "test",
  });
  await alerts.citations(4);
  await alerts.citations(18);
  await alerts.citations(3);
  await alerts.event({ rule: "classifier_unavailable", action: "allow" });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0]?.[0]).toBe(
    "https://events.pagerduty.com/v2/enqueue",
  );
  expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({
    dedup_key: "notebook-studio:strippedInvalidCitations",
    payload: { source: "test", custom_details: { count: 22 } },
  });
  expect(redis.eval.mock.calls[3]?.at(-2)).toBe("1");
  expect(warn).not.toHaveBeenCalled();
});
