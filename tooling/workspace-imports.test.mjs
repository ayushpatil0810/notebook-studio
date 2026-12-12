import { fileURLToPath, URL } from "node:url";
import { Linter } from "eslint";
import { describe, expect, test } from "vitest";
import { workspaceImports } from "./workspace-imports.mjs";

const linter = new Linter();
const config = {
  plugins: { workspace: { rules: { imports: workspaceImports } } },
  rules: { "workspace/imports": "error" },
};

function lintIn(workspace, code) {
  const filename = fileURLToPath(
    new URL(`../${workspace}/src/example.mjs`, import.meta.url),
  );
  return linter.verify(code, config, { filename });
}

describe("workspace boundaries", () => {
  test("permits declared package directions and local relative imports", () => {
    expect(
      lintIn("packages/ai", 'import "@repo/db"; import "./prompts.mjs";'),
    ).toEqual([]);
    expect(
      lintIn("packages/db", 'export * from "@repo/shared/errors";'),
    ).toEqual([]);
  });

  test("blocks imports across app or package boundaries", () => {
    expect(lintIn("apps/web", 'import("@repo/worker");')).toMatchObject([
      { messageId: "forbidden" },
    ]);
    expect(lintIn("packages/shared", 'import "@repo/db";')).toMatchObject([
      { messageId: "forbidden" },
    ]);
    expect(
      lintIn("packages/security", 'export * from "../../shared/src/env.mjs";'),
    ).toMatchObject([{ messageId: "relative" }]);
  });

  test("applies the same rules to Next.js and static template imports", () => {
    expect(lintIn("packages/shared", 'import "next/server";')).toMatchObject([
      { messageId: "next" },
    ]);
    expect(lintIn("apps/worker", "import(`@repo/web`);")).toMatchObject([
      { messageId: "forbidden" },
    ]);
  });
});
