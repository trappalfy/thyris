import { pino, type Logger } from "pino";

/**
 * Process logger. Privacy rule (§10): never log a wallet / Test funds owner together with an IP.
 * Request logging in api.ts logs route patterns only (no params, no IP).
 */
export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { svc: "indexer" },
    redact: {
      paths: ["req.remoteAddress", "req.remotePort", "req.ip", "req.ips", "req.url", "req.headers", "ip", "owner", "wallet"],
      remove: true,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export type { Logger };
