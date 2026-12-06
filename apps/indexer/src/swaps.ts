/**
 * Swap stream: one RPC websocket, `logsSubscribe({ mentions: [pool] })` per market. BuyEvent /
 * SellEvent from `Program data:` lines feed volume (SOL) and trade counts into candles and the
 * rolling 1h/24h stats. Boost buy-and-burn is excluded. Resubscribes after reconnects. If the
 * endpoint refuses subscriptions, the affected markets keep using GeckoTerminal stats.
 */
import WebSocket from "ws";
import type { CandleService } from "./candleService";
import { swapsFromLogs } from "./events";
import type { Logger } from "./log";
import { STREAM_GAP_TOLERANCE, type MarketStore } from "./state";
import { Lru, errMsg, nowSec } from "./util";

interface Sub {
  mint: string;
  pool: string;
  reqId: number | null;
  subId: number | null;
  state: "pending" | "live" | "failed";
  failedAt: number;
}

interface LogsNotification {
  method?: string;
  params?: {
    subscription: number;
    result: { context: { slot: number }; value: { signature: string; err: unknown; logs: string[] | null } };
  };
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
}

const SUBSCRIBE_SPACING_MS = 250;
const RETRY_FAILED_AFTER_S = 600;

export class SwapStream {
  private ws: WebSocket | null = null;
  private running = false;
  private subs = new Map<string, Sub>(); // by mint
  private bySubId = new Map<number, Sub>();
  private byReqId = new Map<number, { sub: Sub; op: "subscribe" | "unsubscribe" }>();
  private reqId = 0;
  private seen = new Lru<string, true>(20_000);
  private retry = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  private lastPong = 0;
  private queue: Sub[] = [];
  private pumping = false;
  connected = false;
  connectedAt = 0;
  lastMessageAt = 0;
  lastSwapAt = 0;
  swaps = 0;
  boostSkipped = 0;
  refused = 0;
  lastErr: string | null = null;

  constructor(
    private readonly url: string,
    private readonly store: MarketStore,
    private readonly candles: CandleService,
    private readonly log: Logger,
    private readonly maxSubs: number,
    private readonly programId: string,
  ) {}

  get liveCount() {
    let n = 0;
    for (const s of this.subs.values()) if (s.state === "live") n++;
    return n;
  }

  get wanted() {
    return Math.min(this.store.markets.size, this.maxSubs);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.connect();
    this.syncTimer = setInterval(() => this.sync(), 5000);
  }

  stop() {
    this.running = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.ws?.removeAllListeners();
    this.ws?.terminate();
    this.ws = null;
    this.connected = false;
  }

  private connect() {
    if (!this.running) return;
    const ws = new WebSocket(this.url, { handshakeTimeout: 10_000, maxPayload: 8 * 1024 * 1024 });
    this.ws = ws;
    ws.on("open", () => {
      this.connected = true;
      this.connectedAt = nowSec();
      this.retry = 0;
      this.lastPong = Date.now();
      this.log.info("swap stream connected");
      for (const s of this.subs.values()) {
        s.state = "pending";
        s.subId = null;
        s.reqId = null;
      }
      this.bySubId.clear();
      this.byReqId.clear();
      this.queue = [];
      this.sync();
      this.pingTimer = setInterval(() => this.keepAlive(), 15_000);
    });
    ws.on("pong", () => (this.lastPong = Date.now()));
    ws.on("message", (raw) => this.onMessage(raw.toString()));
    ws.on("error", (e) => {
      this.lastErr = errMsg(e);
    });
    ws.on("close", () => {
      this.connected = false;
      if (this.pingTimer) clearInterval(this.pingTimer);
      const lost = nowSec();
      for (const m of this.store.markets.values()) if (m.streamSince !== null) m.streamLostAt ??= lost;
      for (const s of this.subs.values()) if (s.state !== "failed") s.state = "pending";
      if (!this.running) return;
      const delay = Math.min(30_000, 1000 * 2 ** this.retry++);
      this.log.warn({ delay, err: this.lastErr }, "swap stream closed, reconnecting");
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    });
  }

  private keepAlive() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const silentFor = Date.now() - Math.max(this.lastPong, this.lastMessageAt * 1000);
    if (silentFor > 45_000) {
      this.lastErr = "keepalive timeout";
      ws.terminate();
      return;
    }
    ws.ping();
  }

  /** Align subscriptions with the market set (called on add/remove and every 5 s). */
  sync() {
    const markets = this.store.list();
    const wantMints = new Set(markets.slice(0, this.maxSubs).map((m) => m.mint));
    for (const [mint, s] of this.subs) {
      if (!wantMints.has(mint)) {
        this.unsubscribe(s);
        this.subs.delete(mint);
      }
    }
    const now = nowSec();
    for (const m of markets) {
      if (!wantMints.has(m.mint)) continue;
      let s = this.subs.get(m.mint);
      if (!s) this.subs.set(m.mint, (s = { mint: m.mint, pool: m.meta.pool, reqId: null, subId: null, state: "pending", failedAt: 0 }));
      if (s.state === "failed" && now - s.failedAt > RETRY_FAILED_AFTER_S) s.state = "pending";
      if (s.state === "pending" && s.reqId === null && !this.queue.includes(s)) this.queue.push(s);
    }
    void this.pump();
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length && this.connected && this.ws?.readyState === WebSocket.OPEN) {
        const s = this.queue.shift()!;
        if (!this.subs.has(s.mint) || s.reqId !== null || s.state !== "pending") continue;
        const id = ++this.reqId;
        s.reqId = id;
        this.byReqId.set(id, { sub: s, op: "subscribe" });
        this.ws.send(
          JSON.stringify({ jsonrpc: "2.0", id, method: "logsSubscribe", params: [{ mentions: [s.pool] }, { commitment: "confirmed" }] }),
        );
        await new Promise((r) => setTimeout(r, SUBSCRIBE_SPACING_MS));
      }
    } finally {
      this.pumping = false;
    }
  }

  private unsubscribe(s: Sub) {
    const m = this.store.get(s.mint);
    if (m) m.streamSince = null;
    if (s.subId !== null && this.ws?.readyState === WebSocket.OPEN) {
      const id = ++this.reqId;
      this.byReqId.set(id, { sub: s, op: "unsubscribe" });
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method: "logsUnsubscribe", params: [s.subId] }));
      this.bySubId.delete(s.subId);
    }
  }

  private onMessage(raw: string) {
    this.lastMessageAt = nowSec();
    let msg: LogsNotification;
    try {
      msg = JSON.parse(raw) as LogsNotification;
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const req = this.byReqId.get(msg.id);
      this.byReqId.delete(msg.id);
      if (!req || req.op !== "subscribe") return;
      const s = req.sub;
      if (msg.error || typeof msg.result !== "number") {
        s.state = "failed";
        s.failedAt = nowSec();
        const fm = this.store.get(s.mint);
        if (fm) fm.streamSince = fm.streamLostAt = null;
        s.reqId = null;
        this.refused++;
        this.lastErr = msg.error?.message ?? "subscribe refused";
        this.log.warn({ mint: s.mint, err: this.lastErr }, "logsSubscribe refused, using GeckoTerminal stats for this market");
        return;
      }
      if (!this.subs.has(s.mint)) {
        // removed while pending
        this.ws?.send(JSON.stringify({ jsonrpc: "2.0", id: ++this.reqId, method: "logsUnsubscribe", params: [msg.result] }));
        return;
      }
      s.subId = msg.result;
      s.state = "live";
      this.bySubId.set(s.subId, s);
      const m = this.store.get(s.mint);
      if (m) {
        const now = nowSec();
        const resumed = m.streamSince !== null && (m.streamLostAt === null || now - m.streamLostAt <= STREAM_GAP_TOLERANCE);
        if (!resumed) m.streamSince = now;
        m.streamLostAt = null;
      }
      return;
    }
    if (msg.method !== "logsNotification" || !msg.params) return;
    const s = this.bySubId.get(msg.params.subscription);
    if (!s) return;
    const v = msg.params.result.value;
    if (v.err || !v.logs) return;
    const key = `${v.signature}:${s.pool}`;
    if (this.seen.has(key)) return;
    this.seen.set(key, true);
    const m = this.store.get(s.mint);
    if (!m) return;
    const now = nowSec();
    for (const ev of swapsFromLogs(v.logs, this.programId)) {
      if (ev.pool !== s.pool) continue;
      if (ev.boost) {
        this.boostSkipped++;
        continue;
      }
      this.swaps++;
      this.lastSwapAt = now;
      m.lastSwapAt = now;
      m.roll.add(now, ev.quoteVolume);
      this.candles.onVolume(m.mint, now, Number(ev.quoteVolume) / 1e9);
    }
  }
}
