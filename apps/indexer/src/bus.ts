import type { StreamChannel, StreamMessage } from "@thyris/core";
import type { Redis } from "ioredis";
import type { Logger } from "./log";
import { BASE58_RE, normalizeOwner } from "./util";

export interface StreamClient {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  readonly bufferedAmount: number;
  readonly readyState: number;
}

const MINT = "[1-9A-HJ-NP-Za-km-z]{32,44}";
const CHANNEL_RE = new RegExp(`^(markets|pool|solUsd|price:${MINT}|candles:${MINT}:(1m|5m|15m|1h)|account:[^:\\s]{1,64})$`);

/** Validate and normalize a channel name from a client. */
export function parseChannel(s: unknown): StreamChannel | null {
  if (typeof s !== "string" || s.length > 120 || !CHANNEL_RE.test(s)) return null;
  if (s.startsWith("account:")) {
    const owner = normalizeOwner(s.slice("account:".length));
    return owner ? (`account:${owner}` as StreamChannel) : null;
  }
  if (s.startsWith("price:") && !BASE58_RE.test(s.slice(6))) return null;
  return s as StreamChannel;
}

export const REDIS_STREAM_CHANNEL = "thyris:stream";
const MAX_BUFFERED = 2 * 1024 * 1024;
const KILL_BUFFERED = 8 * 1024 * 1024;
export const MAX_CHANNELS_PER_CLIENT = 300;

/**
 * Fan-out of stream messages to WebSocket clients by channel. With Redis, the leader publishes on
 * `thyris:stream` and every instance (leader included) delivers to its own clients; without Redis
 * delivery is local.
 */
export class StreamHub {
  private readonly subs = new Map<string, Set<StreamClient>>();
  private readonly clients = new Map<StreamClient, Set<string>>();
  private redisOk = false;
  sent = 0;
  dropped = 0;
  /** every message seen on this instance (local publish or Redis), for follower caches */
  onMessage: ((channel: string, raw: string) => void) | null = null;

  constructor(
    private readonly log: Logger,
    private readonly pub?: Redis | null,
    sub?: Redis | null,
  ) {
    if (pub && sub) {
      sub.on("message", (ch: string, raw: string) => {
        if (ch !== REDIS_STREAM_CHANNEL) return;
        try {
          const { c, m } = JSON.parse(raw) as { c: string; m: string };
          this.deliverRaw(c, m);
        } catch {
          /* ignore */
        }
      });
      sub
        .subscribe(REDIS_STREAM_CHANNEL)
        .then(() => (this.redisOk = true))
        .catch((e: unknown) => this.log.warn({ err: String(e) }, "redis subscribe failed, local delivery only"));
    }
  }

  get clientCount() {
    return this.clients.size;
  }

  addClient(c: StreamClient) {
    this.clients.set(c, new Set());
  }

  removeClient(c: StreamClient) {
    const chans = this.clients.get(c);
    if (chans) for (const ch of chans) this.subs.get(ch)?.delete(c);
    for (const ch of chans ?? []) if (this.subs.get(ch)?.size === 0) this.subs.delete(ch);
    this.clients.delete(c);
  }

  subscribe(c: StreamClient, channels: StreamChannel[]): StreamChannel[] {
    const mine = this.clients.get(c);
    if (!mine) return [];
    const added: StreamChannel[] = [];
    for (const ch of channels) {
      if (mine.has(ch)) continue;
      if (mine.size >= MAX_CHANNELS_PER_CLIENT) break;
      mine.add(ch);
      let set = this.subs.get(ch);
      if (!set) this.subs.set(ch, (set = new Set()));
      set.add(c);
      added.push(ch);
    }
    return added;
  }

  unsubscribe(c: StreamClient, channels: StreamChannel[]) {
    const mine = this.clients.get(c);
    if (!mine) return;
    for (const ch of channels) {
      mine.delete(ch);
      const set = this.subs.get(ch);
      set?.delete(c);
      if (set && set.size === 0) this.subs.delete(ch);
    }
  }

  hasSubscribers(channel: string): boolean {
    // with Redis, other instances may have subscribers we cannot see
    return (this.pub && this.redisOk) || (this.subs.get(channel)?.size ?? 0) > 0;
  }

  /** Publish to every subscriber of `channel` on every instance. */
  publish(channel: StreamChannel, msg: StreamMessage) {
    const raw = JSON.stringify(msg);
    if (this.pub && this.redisOk) {
      this.pub.publish(REDIS_STREAM_CHANNEL, JSON.stringify({ c: channel, m: raw })).catch(() => this.deliverRaw(channel, raw));
      return;
    }
    this.deliverRaw(channel, raw);
  }

  /** Send to one client only (snapshots on subscribe, errors). */
  sendTo(c: StreamClient, msg: StreamMessage) {
    this.write(c, JSON.stringify(msg));
  }

  private deliverRaw(channel: string, raw: string) {
    this.onMessage?.(channel, raw);
    const set = this.subs.get(channel);
    if (!set) return;
    for (const c of set) this.write(c, raw);
  }

  private write(c: StreamClient, raw: string) {
    if (c.readyState !== 1) return;
    if (c.bufferedAmount > KILL_BUFFERED) {
      c.close(1013, "too slow");
      return;
    }
    if (c.bufferedAmount > MAX_BUFFERED) {
      this.dropped++;
      return;
    }
    try {
      c.send(raw);
      this.sent++;
    } catch {
      this.dropped++;
    }
  }
}
