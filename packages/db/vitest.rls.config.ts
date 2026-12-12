import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/rls-isolation.test.ts", "tests/**/*.integration.test.ts"],
  },
});
