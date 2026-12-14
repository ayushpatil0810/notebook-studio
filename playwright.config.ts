import { defineConfig } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 3307);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "e2e",
  use: {
    baseURL,
    viewport: { width: 1440, height: 960 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    actionTimeout: 18_000,
    navigationTimeout: 25_000,
    ...(process.env.PLAYWRIGHT_CHANNEL
      ? { channel: process.env.PLAYWRIGHT_CHANNEL }
      : {}),
  },
  timeout: 110_000,
  expect: { timeout: 16_000 },
  workers: 1,
  webServer: {
    command: "node tooling/e2e/serve.mjs",
    url: baseURL,
    timeout: 90_000,
  },
});
