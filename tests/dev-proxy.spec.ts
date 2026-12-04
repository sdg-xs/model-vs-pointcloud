import assert from "node:assert/strict";
import { createServer as createHttpServer, request } from "node:http";
import { createServer } from "vite";
const upstream = createHttpServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ origin: req.headers.origin, body: Buffer.concat(chunks).toString() }));
});
await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
const upstreamPort = (upstream.address() as any).port;
const vite = await createServer({
  configFile: "vite.config.ts", logLevel: "error",
  server: { port: 0, proxy: { "/api": { target: `http://127.0.0.1:${upstreamPort}` } } },
});
try {
  await vite.listen();
  const port = (vite.httpServer!.address() as any).port;
  const scanWorker = await fetch(`http://127.0.0.1:${port}/scan-points-worker.js`);
  assert.equal(scanWorker.status, 200);
  assert.match(scanWorker.headers.get("content-type") ?? "", /javascript/);
  assert.match(await scanWorker.text(), /decodeScanPoints/);
  for (const method of ["GET", "POST"]) {
    for (const origin of ["http://127.0.0.1:5173", "http://localhost:5173", "https://foreign.example"]) {
      const response = await fetch(`http://127.0.0.1:${port}/api/state`, {
        method, headers: { Origin: origin, "Content-Type": "application/json" },
        ...(method === "POST" ? { body: '{"proof":"streamed-body"}' } : {}),
      });
      const seen = await response.json();
      assert.equal(seen.origin, origin.startsWith("http://") ? "http://127.0.0.1:8765" : origin, `${method} ${origin}`);
      if (method === "POST") assert.equal(seen.body, '{"proof":"streamed-body"}');
    }
  }
  for (const origin of ["http://127.0.0.1:5173", "https://foreign.example"]) {
    const seen: any = await new Promise((resolve, reject) => {
      const req = request(`http://127.0.0.1:${port}/api/state`, {
        method: "POST", headers: { Origin: origin, Expect: "100-continue", "Content-Type": "application/json" },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString())));
      });
      req.on("error", reject);
      req.end('{"proof":"expect-continue"}');
    });
    assert.equal(seen.origin, origin.startsWith("http://") ? "http://127.0.0.1:8765" : origin, `Expect100 ${origin}`);
    assert.equal(seen.body, '{"proof":"expect-continue"}');
  }
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  const outage = await fetch(`http://127.0.0.1:${port}/api/state`);
  assert.equal(outage.status, 503);
  assert.equal(outage.headers.get("x-service-unreachable"), "1");
  assert.deepEqual(await outage.json(), { detail: "The application service could not be reached" });
  console.log("PASS real Vite proxy GET/POST trusted-origin translation, foreign-origin preservation and outage signalling");
} finally {
  await vite.close();
  if (upstream.listening) await new Promise<void>((resolve) => upstream.close(() => resolve()));
}
