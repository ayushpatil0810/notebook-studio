import eslint from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";
import { workspaceImports } from "./tooling/workspace-imports.mjs";

export default defineConfig(
  globalIgnores([
    "**/.local/**",
    "**/.next/**",
    "**/.turbo/**",
    "**/coverage/**",
    "**/dist/**",
    "**/next-env.d.ts",
    "apps/web/public/pdf-assets/**",
  ]),
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["apps/**/*.{js,mjs,ts,tsx}", "packages/**/*.{js,mjs,ts,tsx}"],
    plugins: { workspace: { rules: { imports: workspaceImports } } },
    rules: { "workspace/imports": "error" },
  },
);
