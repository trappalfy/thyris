/**
 * GeckoTerminal public API client. The public tier allows ~10 calls/min per IP and answers 429 early,
 * so every caller shares one budget (default 8/min) through a priority queue:
 * discovery (0) before stats (1) before 1m backfill (2) before 15m backfill (3).
 */
import type { Logger } from "./log";
import { errMsg, nowSec, sleep } from "./util";

export const GT_BASE = "https://api.geckoterminal.com/api/v2";

export enum GtPriority {
  Discovery = 0,
  Stats = 1,
  Backfill1m = 2,
  Backfill15m = 3,
}

interface Job {
  path: string;
  priority: GtPriority;
  seq: number;
  cacheTtlMs: number;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

export interface GtClientStats {
  calls: number;
  ok: number;
  fail: number;
  rateLimited: number;
  lastOkAt: number;
  lastErr: string | null;
  queued: number;
}

export class GeckoClient {
  private queue: Job[] = [];
  private seq = 0;
  private cache = new Map<string, { at: number; ttl: number; data: unknown }>();
  private inflight = new Map<string, Promise<unknown>>();
  private running = false;
  private wake: (() => void) | null = null;
  private nextAt = 0;
  private backoffMs = 30_000;
  /** interval multiplier: grows on 429 (the public budget is per IP and shared), decays on success */
  private penalty = 1;
  private abort = new AbortController();
  readonly stats: GtClientStats = { calls: 0, ok: 0, fail: 0, rateLimited: 0, lastOkAt: 0, lastErr: null, queued: 0 };

  constructor(
    private readonly callsPerMin: number,
    private readonly log: Logger,
    private readonly base = GT_BASE,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get intervalMs() {
    return Math.ceil((60_000 / this.callsPerMin) * this.penalty);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    void this.loop();
  }

  stop() {
    this.running = false;
    this.abort.abort();
    this.wake?.();
    for (const j of this.queue.splice(0)) j.reject(new Error("stopped"));
  }

  /** Number of queued jobs at or below a priority. */
  pending(maxPriority: GtPriority = GtPriority.Backfill15m): number {
    return this.queue.filter((j) => j.priority <= maxPriority).length;
  }

  get<T>(path: string, priority: GtPriority, cacheTtlMs = 60_000): Promise<T> {
    const hit = this.cache.get(path);
    if (hit && Date.now() - hit.at < hit.ttl) return Promise.resolve(hit.data as T);
    const fly = this.inflight.get(path);
    if (fly) return fly as Promise<T>;
    if (this.queue.length > 1000) return Promise.reject(new Error("gecko queue full"));
    const p = new Promise<unknown>((resolve, reject) => {
      this.queue.push({ path, priority, seq: ++this.seq, cacheTtlMs, resolve, reject });
      this.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
      this.stats.queued = this.queue.length;
      this.wake?.();
    }).finally(() => this.inflight.delete(path));
    this.inflight.set(path, p);
    return p as Promise<T>;
  }

  private async loop() {
    while (this.running) {
      const job = this.queue.shift();
      this.stats.queued = this.queue.length;
      if (!job) {
        await new Promise<void>((r) => (this.wake = r));
        this.wake = null;
        continue;
      }
      const wait = this.nextAt - Date.now();
      if (wait > 0) await sleep(wait, this.abort.signal);
      if (!this.running) {
        job.reject(new Error("stopped"));
        break;
      }
      this.nextAt = Date.now() + this.intervalMs;
      this.stats.calls++;
      try {
        const res = await this.fetchImpl(`${this.base}${job.path}`, {
          headers: { accept: "application/json;version=20230302", "user-agent": "thyris-indexer/0.1" },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 429) {
          this.stats.rateLimited++;
          this.stats.lastErr = "rate limited (429)";
          this.nextAt = Date.now() + this.backoffMs;
          this.log.warn({ backoffMs: this.backoffMs }, "geckoterminal 429, backing off");
          this.backoffMs = Math.min(300_000, this.backoffMs * 2);
          this.penalty = Math.min(4, this.penalty * 1.5);
          // retry the same job first once the pause is over
          this.queue.unshift(job);
          continue;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as unknown;
        this.backoffMs = 30_000;
        this.penalty = Math.max(1, this.penalty * 0.97);
        this.stats.ok++;
        this.stats.lastOkAt = nowSec();
        this.stats.lastErr = null;
        this.cache.set(job.path, { at: Date.now(), ttl: job.cacheTtlMs, data });
        if (this.cache.size > 500) this.pruneCache();
        job.resolve(data);
      } catch (e) {
        this.stats.fail++;
        this.stats.lastErr = errMsg(e);
        job.reject(e instanceof Error ? e : new Error(String(e)));
      }
    }
  }

  private pruneCache() {
    const now = Date.now();
    for (const [k, v] of this.cache) if (now - v.at > v.ttl) this.cache.delete(k);
  }
}

// ---------------------------------------------------------------- parsing

export interface GtPool {
  address: string;
  dex: string;
  baseMint: string;
  quoteMint: string;
  name: string | null;
  symbol: string | null;
  imageUrl: string | null;
  createdAt: number;
  priceNative: number;
  quoteUsd: number;
  change1h: number;
  change24h: number;
  volume1hUsd: number;
  volume24hUsd: number;
  trades1h: number;
  trades24h: number;
  reserveUsd: number;
}

const f = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const idAddr = (id: unknown): string => (typeof id === "string" ? id.replace(/^solana_/, "") : "");

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});

/** Parse a GeckoTerminal pools list (`data` + `included` tokens). Unknown shapes yield []. */
export function parseGtPools(json: unknown): GtPool[] {
  const root = rec(json);
  const data = Array.isArray(root.data) ? root.data : [];
  const tokens = new Map<string, Rec>();
  for (const inc of Array.isArray(root.included) ? root.included : []) {
    const r = rec(inc);
    if (r.type === "token") tokens.set(String(r.id), rec(r.attributes));
  }
  const out: GtPool[] = [];
  for (const item of data) {
    const it = rec(item);
    const a = rec(it.attributes);
    const rel = rec(it.relationships);
    const baseId = String(rec(rec(rel.base_token).data).id ?? "");
    const quoteId = String(rec(rec(rel.quote_token).data).id ?? "");
    const dex = String(rec(rec(rel.dex).data).id ?? "");
    const tok = tokens.get(baseId);
    const tx = rec(a.transactions);
    const tx1 = rec(tx.h1);
    const tx24 = rec(tx.h24);
    const ch = rec(a.price_change_percentage);
    const vol = rec(a.volume_usd);
    const img = tok && typeof tok.image_url === "string" ? tok.image_url : null;
    const created = typeof a.pool_created_at === "string" ? Date.parse(a.pool_created_at) : NaN;
    const address = typeof a.address === "string" ? a.address : idAddr(it.id);
    if (!address) continue;
    out.push({
      address,
      dex,
      baseMint: idAddr(baseId),
      quoteMint: idAddr(quoteId),
      name: tok && typeof tok.name === "string" ? tok.name : null,
      symbol: tok && typeof tok.symbol === "string" ? tok.symbol : null,
      imageUrl: img && img !== "missing.png" && !img.endsWith("/missing.png") ? img : null,
      createdAt: Number.isFinite(created) ? Math.floor(created / 1000) : 0,
      priceNative: f(a.base_token_price_native_currency),
      quoteUsd: f(a.quote_token_price_usd),
      change1h: f(ch.h1) / 100,
      change24h: f(ch.h24) / 100,
      volume1hUsd: f(vol.h1),
      volume24hUsd: f(vol.h24),
      trades1h: f(tx1.buys) + f(tx1.sells),
      trades24h: f(tx24.buys) + f(tx24.sells),
      reserveUsd: f(a.reserve_in_usd),
    });
  }
  return out;
}

export type GtOhlcvRow = [number, number, number, number, number, number];

/** Parse `ohlcv/minute` response. Returns rows plus the base token address GeckoTerminal priced. */
export function parseGtOhlcv(json: unknown): { rows: GtOhlcvRow[]; baseMint: string | null } {
  const root = rec(json);
  const list = rec(rec(root.data).attributes).ohlcv_list;
  const rows: GtOhlcvRow[] = [];
  if (Array.isArray(list)) {
    for (const r of list) {
      if (!Array.isArray(r) || r.length < 6) continue;
      const row = r.slice(0, 6).map(f) as GtOhlcvRow;
      if (row[0] > 0 && row[1] > 0 && row[2] > 0 && row[3] > 0 && row[4] > 0) rows.push(row);
    }
  }
  const base = rec(rec(root.meta).base).address;
  return { rows, baseMint: typeof base === "string" ? base : null };
}
