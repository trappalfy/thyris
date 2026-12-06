import { createServer, type Server } from "node:http";

/**
 * GET /health on 127.0.0.1 by default: role, mode, last cycle, action counters, active alerts.
 * No keys, URLs, wallets or IPs in the body. Returns 503 when the last cycle is older than 30 s.
 */
export function startHealth(host: string, port: number, report: () => { ok: boolean } & Record<string, unknown>): Server | null {
  if (port === 0) return null;
  const server = createServer((req, res) => {
    if (req.method !== "GET" || (req.url !== "/health" && req.url !== "/")) {
      res.writeHead(404).end();
      return;
    }
    let body: { ok: boolean } & Record<string, unknown>;
    try {
      body = report();
    } catch {
      body = { ok: false };
    }
    res.writeHead(body.ok ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  });
  server.listen(port, host);
  return server;
}
