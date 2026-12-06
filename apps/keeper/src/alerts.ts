import type { AlertEvent, Condition, Severity } from "./monitor";
import { errMsg, type Logger } from "./log";

export type WebhookKind = "telegram" | "discord" | "generic";

/**
 * ALERT_WEBHOOK_URL forms [OWNER]:
 *  Telegram: https://api.telegram.org/bot<token>/sendMessage?chat_id=<chat id>
 *  Discord:  https://discord.com/api/webhooks/<id>/<token>
 *  anything else gets {"text": "..."} as JSON.
 * The URL carries a token: it is never logged.
 */
export function webhookKind(url: string): WebhookKind {
  try {
    const u = new URL(url);
    if (u.hostname === "api.telegram.org") return "telegram";
    if (/(^|\.)discord(app)?\.com$/.test(u.hostname) && u.pathname.startsWith("/api/webhooks/")) return "discord";
  } catch {
    /* fall through */
  }
  return "generic";
}

export function webhookBody(kind: WebhookKind, url: string, text: string): Record<string, unknown> {
  switch (kind) {
    case "telegram": {
      const chatId = new URL(url).searchParams.get("chat_id");
      return { chat_id: chatId, text, disable_web_page_preview: true };
    }
    case "discord":
      return { content: text.slice(0, 1900), allowed_mentions: { parse: [] } };
    case "generic":
      return { text };
  }
}

export type Send = (text: string) => Promise<void>;

export function webhookSender(url: string | undefined, fetchFn: typeof fetch = fetch): Send | null {
  if (!url) return null;
  const kind = webhookKind(url);
  return async (text) => {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(webhookBody(kind, url, text)),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`webhook answered ${res.status}`);
  };
}

const icon = (s: Severity) => (s === "critical" ? "[critical]" : "[warn]");

export interface AlerterOptions {
  /** prefix on every message, e.g. "thyris keeper (mainnet-beta, paper)" */
  source: string;
  /** repeat an active condition this often */
  remindMs?: number;
  /** send at most this many messages per minute; the rest are summarized */
  maxPerMinute?: number;
  now?: () => number;
}

/**
 * Turns conditions into messages: one when a condition starts, a reminder while it lasts,
 * one when it clears. Events are sent once per key per remind window. Without a webhook
 * everything still goes to the log, so a missing ALERT_WEBHOOK_URL never hides a problem there.
 */
export class Alerter {
  private active = new Map<string, { c: Condition; since: number; lastSent: number }>();
  private eventsSent = new Map<string, number>();
  private window: number[] = [];
  private dropped = 0;
  private readonly remindMs: number;
  private readonly maxPerMinute: number;
  private readonly now: () => number;

  constructor(
    private readonly send: Send | null,
    private readonly log: Logger,
    private readonly o: AlerterOptions,
  ) {
    this.remindMs = o.remindMs ?? 30 * 60_000;
    this.maxPerMinute = o.maxPerMinute ?? 12;
    this.now = o.now ?? Date.now;
  }

  get activeCount(): number {
    return this.active.size;
  }

  activeList(): Condition[] {
    return [...this.active.values()].map((a) => a.c);
  }

  /** Replace the set of conditions owned by `scope` (keys are expected to be unique across scopes). */
  async sync(conds: Condition[], scope = ""): Promise<void> {
    const t = this.now();
    const seen = new Set<string>();
    for (const c of conds) {
      const key = scope + c.key;
      seen.add(key);
      const a = this.active.get(key);
      if (!a) {
        this.active.set(key, { c, since: t, lastSent: t });
        await this.emit(`${icon(c.severity)} ${c.text}`, c.severity);
      } else {
        a.c = c;
        if (t - a.lastSent >= this.remindMs) {
          a.lastSent = t;
          const mins = Math.round((t - a.since) / 60_000);
          await this.emit(`${icon(c.severity)} still: ${c.text} (${mins} min)`, c.severity);
        }
      }
    }
    for (const [key, a] of this.active) {
      if (!key.startsWith(scope) || seen.has(key)) continue;
      this.active.delete(key);
      await this.emit(`[ok] resolved: ${a.c.text}`, "warn");
    }
  }

  async event(e: AlertEvent): Promise<void> {
    const t = this.now();
    const last = this.eventsSent.get(e.key);
    if (last !== undefined && t - last < this.remindMs) return;
    this.eventsSent.set(e.key, t);
    if (this.eventsSent.size > 5000) this.eventsSent.clear();
    await this.emit(`${icon(e.severity)} ${e.text}`, e.severity);
  }

  private async emit(text: string, severity: Severity): Promise<void> {
    const line = `${this.o.source}: ${text}`;
    if (severity === "critical") this.log.error({ alert: true }, line);
    else this.log.warn({ alert: true }, line);
    if (!this.send) return;
    const t = this.now();
    this.window = this.window.filter((x) => t - x < 60_000);
    if (this.window.length >= this.maxPerMinute) {
      this.dropped++;
      return;
    }
    let body = line;
    if (this.dropped > 0) {
      body += `\n(${this.dropped} more alert(s) were rate limited; see keeper logs)`;
      this.dropped = 0;
    }
    this.window.push(t);
    try {
      await this.send(body);
    } catch (e) {
      this.log.warn({ err: errMsg(e).slice(0, 120) }, "alert webhook failed");
    }
  }
}
