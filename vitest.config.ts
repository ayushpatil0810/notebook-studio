import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "workspace", include: ["tooling/**/*.test.mjs"] } },
      { test: { name: "web", include: ["apps/web/**/*.test.{ts,tsx}"] } },
      { test: { name: "worker", include: ["apps/worker/**/*.test.ts"] } },
      { test: { name: "shared", include: ["packages/shared/**/*.test.ts"] } },
    ],
  },
});
