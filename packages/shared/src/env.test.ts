import { describe, expect, test } from "vitest";
import { loadEnv } from "./env.js";
import { AppError } from "./errors.js";

const localEnv = {
  APP_URL: "http://localhost:3000",
  DATABASE_URL: "postgresql://app_user@localhost/notebook_studio",
  REDIS_URL: "redis://localhost:6379",
  BETTER_AUTH_SECRET: "a".repeat(32),
  BETTER_AUTH_URL: "http://localhost:3000",
  S3_BUCKET: "notebook-studio-dev",
  S3_ACCESS_KEY_ID: "dev-store-user",
  S3_SECRET_ACCESS_KEY: "fixture-only",
  CACHE_DELIMITER_SECRET: "b".repeat(32),
  SSRF_EGRESS_PROXY_URL: "http://localhost:4750",
};

describe("loadEnv", () => {
  test("parses the local template's flags, numbers, and empty optional keys", () => {
    const config = loadEnv({
      ...localEnv,
      S3_FORCE_PATH_STYLE: "true",
      CLAMAV_ENABLED: "false",
      OPENAI_API_KEY: "",
    });
    expect(config).toMatchObject({
      S3_FORCE_PATH_STYLE: true,
      CLAMAV_ENABLED: false,
      CLAMAV_PORT: 3310,
    });
    expect(config.OPENAI_API_KEY).toBeUndefined();
    expect(loadEnv(localEnv)).toMatchObject({
      AI_MODEL_PRICES_PER_MILLION: {},
      CLAMAV_ENABLED: true,
      GROUNDING_EVAL_ENABLED: false,
      GUARDRAIL_TIMEOUT_MS: 800,
      LONG_CONTEXT_TOKEN_THRESHOLD: 200000,
      S3_FORCE_PATH_STYLE: false,
    });
  });

  test("reports invalid key names without exposing their input values", () => {
    const invalid = "bad-fixture-value";
    expect(() =>
      loadEnv({ ...localEnv, DATABASE_URL: invalid, CLAMAV_ENABLED: "0" }),
    ).toThrowError(AppError);
    expect(() => loadEnv({ ...localEnv, DATABASE_URL: invalid })).toThrowError(
      "Invalid environment variables: DATABASE_URL",
    );
    expect(() =>
      loadEnv({
        ...localEnv,
        BETTER_AUTH_SECRET: "replace-with-a-long-fixture-placeholder",
      }),
    ).toThrowError(/BETTER_AUTH_SECRET/);
  });

  test("enforces production scanner and classifier settings", () => {
    expect(() =>
      loadEnv({ ...localEnv, NODE_ENV: "production", CLAMAV_ENABLED: "false" }),
    ).toThrowError(/CLAMAV_ENABLED.*GUARDRAIL_PROVIDER/);
    expect(() =>
      loadEnv({
        ...localEnv,
        NODE_ENV: "production",
        GUARDRAIL_PROVIDER: "lakera",
      }),
    ).toThrowError(/LAKERA_API_KEY/);
    expect(
      loadEnv({
        ...localEnv,
        NODE_ENV: "production",
        GUARDRAIL_PROVIDER: "lakera",
        LAKERA_API_KEY: "fixture-only",
      }).NODE_ENV,
    ).toBe("production");
  });
});
