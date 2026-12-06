import type { Candle, Timeframe } from "@thyris/core";
import type { StreamHub } from "./bus";
import { CandleBook, mergeCandle, type CandleRepo, type CandleRow } from "./candles";
import type { Logger } from "./log";
import { errMsg } from "./util";

/**
 * Owns the live candle books of every market: feeds them from price ticks and swaps, pushes
 * `candle` stream messages (<= 1/s per market and timeframe), flushes to the repo every few seconds,
 * and serves GET /candles as stored history overlaid with the live bucket.
 */
export class CandleService {
  private books = new Map<string, CandleBook>();
  private lastSent = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  lastFlushAt = 0;
  lastErr: string | null = null;

  constructor(
    private readonly repo: CandleRepo,
    private readonly hub: StreamHub | null,
    private readonly log: Logger,
  ) {}

  start(flushMs = 5000) {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), flushMs);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }

  private book(mint: string): CandleBook {
    let b = this.books.get(mint);
    if (!b) this.books.set(mint, (b = new CandleBook()));
    return b;
  }

  drop(mint: string) {
    this.books.delete(mint);
  }

  onPrice(mint: string, t: number, priceSol: number) {
    this.publish(mint, this.book(mint).onPrice(t, priceSol));
  }

  onVolume(mint: string, t: number, sol: number) {
    this.publish(mint, this.book(mint).onVolume(t, sol));
  }

  current(mint: string, tf: Timeframe): Candle | undefined {
    return this.books.get(mint)?.current.get(tf);
  }

  private publish(mint: string, tfs: Timeframe[]) {
    if (!this.hub) return;
    const now = Date.now();
    for (const tf of tfs) {
      const ch = `candles:${mint}:${tf}` as const;
      if (!this.hub.hasSubscribers(ch)) continue;
      const k = `${mint}:${tf}`;
      if (now - (this.lastSent.get(k) ?? 0) < 1000) continue;
      this.lastSent.set(k, now);
      const candle = this.current(mint, tf);
      if (candle) this.hub.publish(ch, { type: "candle", mint, tf, candle: { ...candle } });
    }
  }

  async flush() {
    const rows: CandleRow[] = [];
    for (const [mint, b] of this.books) for (const r of b.drain()) rows.push({ mint, tf: r.tf, candle: r.candle });
    if (!rows.length) return;
    try {
      await this.repo.upsertLive(rows);
      this.lastFlushAt = Math.floor(Date.now() / 1000);
      this.lastErr = null;
    } catch (e) {
      this.lastErr = errMsg(e);
      this.log.warn({ err: this.lastErr, rows: rows.length }, "candle flush failed");
    }
  }

  async list(mint: string, tf: Timeframe, limit: number): Promise<Candle[]> {
    const stored = await this.repo.list(mint, tf, limit);
    const live = this.current(mint, tf);
    if (!live) return stored;
    const last = stored[stored.length - 1];
    if (last && last.t === live.t) stored[stored.length - 1] = mergeCandle(last, live);
    else if (!last || live.t > last.t) {
      stored.push({ ...live });
      if (stored.length > limit) stored.shift();
    }
    return stored;
  }
}
