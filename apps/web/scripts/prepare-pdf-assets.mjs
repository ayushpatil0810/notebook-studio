import { cp, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, URL } from "node:url";

const resolve = createRequire(import.meta.url).resolve;
const root = dirname(resolve("pdfjs-dist/package.json"));
const output = fileURLToPath(new URL("../public/pdf-assets/", import.meta.url));
await mkdir(output, { recursive: true });
await Promise.all([
  cp(
    join(root, "build", "pdf.worker.min.mjs"),
    join(output, "pdf.worker.min.mjs"),
  ),
  ...["cmaps", "standard_fonts", "wasm"].map((name) =>
    cp(join(root, name), join(output, name), { recursive: true }),
  ),
]);
