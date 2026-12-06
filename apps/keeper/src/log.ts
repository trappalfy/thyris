import { pino, type Logger } from "pino";

/**
 * Process logger. Never logs the keeper secret, the alert webhook (it carries a bot token),
 * RPC URLs (they may carry an API key) or anything that pairs a wallet with an IP (§10).
 */
export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { svc: "keeper" },
    redact: {
      paths: ["keypair", "secret", "webhook", "alertWebhookUrl", "rpcUrl", "wsUrl", "redisUrl", "ip", "*.keypair", "*.secret"],
      remove: true,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export type { Logger };

export function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

/**
 * A failed send in words an operator can act on: the RPC message, its cause (the instruction error) and the
 * program's own error line from the preflight logs, e.g. "Error Code: OracleNotReady. Error Number: 6012".
 */
export function txErrorDetail(e: unknown): string {
  const parts = [errMsg(e)];
  const cause = (e as { cause?: unknown } | null)?.cause;
  if (cause) parts.push(errMsg(cause));
  const logs = (e as { context?: { logs?: readonly string[] } } | null)?.context?.logs ?? [];
  const line = logs.find((l) => /AnchorError|Error Code:|custom program error|insufficient|failed:/.test(l));
  if (line) parts.push(line.replace(/^Program log: /, ""));
  return [...new Set(parts)].join(" | ");
}
