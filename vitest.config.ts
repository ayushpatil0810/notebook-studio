import { posix } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

const workspaceProjects = [
  "apps/web",
  "apps/worker",
  "packages/ai",
  "packages/db",
  "packages/security",
  "packages/shared",
];

export default defineConfig({
  test: {
    projects: [
      { test: { name: "workspace", include: ["tooling/**/*.test.mjs"] } },
      ...workspaceProjects.map((workspace) => ({
        test: {
          name: posix.basename(workspace),
          include: [`${workspace}/**/*.test.{ts,tsx}`],
          exclude: [
            ...configDefaults.exclude,
            "packages/db/tests/rls-isolation.test.ts",
            "packages/db/tests/**/*.integration.test.ts",
          ],
        },
      })),
    ],
  },
});
