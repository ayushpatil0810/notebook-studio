import { spawnSync } from "node:child_process";
import process from "node:process";

const result = spawnSync(
  process.execPath,
  [
    "node_modules/vitest/vitest.mjs",
    "run",
    "--project",
    "web",
    "apps/web/tests/chat.integration.test.ts",
    "-t",
    "runs Promptfoo",
  ],
  {
    stdio: "inherit",
    env: { ...process.env, WEB_INTEGRATION: "1", CHAT_SECURITY_EVAL: "1" },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
