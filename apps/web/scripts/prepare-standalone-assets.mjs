import { cp } from "node:fs/promises";
import { URL } from "node:url";

const app = new URL("../", import.meta.url);
const standalone = new URL(".next/standalone/apps/web/", app);

await Promise.all([
  cp(new URL(".next/static/", app), new URL(".next/static/", standalone), {
    recursive: true,
  }),
  cp(new URL("public/", app), new URL("public/", standalone), {
    recursive: true,
  }),
]);
