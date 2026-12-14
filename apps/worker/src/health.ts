import { once } from "node:events";
import { createServer } from "node:http";
export async function startHealth(checks: readonly (() => boolean)[]) {
  const server = createServer((request, response) => {
    if (request.method !== "GET" || request.url !== "/api/health") {
      response.writeHead(404).end();
      return;
    }
    const ready = checks.every((check) => check());
    response
      .writeHead(ready ? 200 : 503, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json",
      })
      .end(JSON.stringify({ status: ready ? "ready" : "unavailable" }));
  });
  server.listen(3001, "127.0.0.1");
  await once(server, "listening");
  return () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
}
