/**
 * Candle backfill from GeckoTerminal OHLCV (prices in SOL per token with `currency=token`).
 * When a market is added and lacks recent history: 1m x 1000 (-> 1m + 5m) and 15m x 1000
 * (-> 15m + 1h). Runs at the lowest GeckoTerminal priorities so discovery always goes first.
 */
import type { Candle, Timeframe } from "@thyris/core";
import { aggregate, type CandleRepo, type CandleRow } from "./candles";
import { GtPriority, parseGtOhlcv, type GeckoClient } from "./gecko";
import type { Logger } from "./log";
import type { MarketRepo } from "./marketRepo";
import type { MarketStore } from "./state";
import { errMsg, nowSec } from "./util";

/** history is "fresh" if the newest stored 1m candle is at most this old */
const FRESH_SECS = 10 * 60;

export function ohlcvPath(pool: string, aggregateMin: 1 | 5 | 15, limit = 1000): string {
  return `/networks/solana/pools/${pool}/ohlcv/minute?aggregate=${aggregateMin}&limit=${limit}&currency=token`;
}

export function rowsToCandles(rows: [number, number, number, number, number, number][]): Candle[] {
  return rows
    .map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
    .filter((c) => c.t > 0 && c.o > 0 && c.h > 0 && c.l > 0 && c.c > 0)
    .sort((a, b) => a.t - b.t);
}

export class Backfill {
  private queued = new Set<string>();
  private active = 0;
  done = 0;
  failed = 0;
  lastErr: string | null = null;
  private stopped = false;

  constructor(
    private readonly gecko: GeckoClient,
    private readonly candles: CandleRepo,
    private readonly markets: MarketRepo | null,
    private readonly store: MarketStore,
    private readonly log: Logger,
  ) {}

  get pending() {
    return this.queued.size;
  }

  stop() {
    this.stopped = true;
  }

  /**
   * Queue a market that was never backfilled, or whose stored 1m history has a gap (we were down).
   * Live ticks also write 1m candles, so freshness alone does not prove history exists.
   */
  async maybeQueue(mint: string) {
    if (this.queued.has(mint) || this.stopped) return;
    const m = this.store.get(mint);
    if (!m) return;
    let latest: number | null = null;
    try {
      latest = await this.candles.latestT(mint, "1m");
    } catch {
      /* no DB: try anyway */
    }
    const now = nowSec();
    const gap = latest === null ? Infinity : now - latest;
    if (m.backfilledAt !== null && gap < FRESH_SECS) return;
    this.queued.add(mint);
    // 15m history (-> 1h, 10 days) only when we never had it or were away for most of the 1m window
    void this.run(mint, m.backfilledAt === null || gap > 15 * 3600);
  }

  private async run(mint: string, deep: boolean) {
    this.active++;
    try {
      const m = this.store.get(mint);
      if (!m) return;
      const rows: CandleRow[] = [];
      const push = (tf: Timeframe, cs: Candle[]) => cs.forEach((candle) => rows.push({ mint, tf, candle }));

      const j1 = await this.gecko.get<unknown>(ohlcvPath(m.meta.pool, 1), GtPriority.Backfill1m, 60_000);
      const r1 = parseGtOhlcv(j1);
      if (r1.baseMint && r1.baseMint !== mint) throw new Error("ohlcv base token mismatch");
      const c1 = rowsToCandles(r1.rows);
      push("1m", c1);
      push("5m", aggregate(c1, "5m"));
      await this.candles.upsertBackfill(rows.splice(0));

      if (deep && !this.stopped && this.store.get(mint)) {
        const j15 = await this.gecko.get<unknown>(ohlcvPath(m.meta.pool, 15), GtPriority.Backfill15m, 600_000);
        const r15 = parseGtOhlcv(j15);
        if (r15.baseMint && r15.baseMint !== mint) throw new Error("ohlcv base token mismatch");
        const c15 = rowsToCandles(r15.rows);
        push("15m", c15);
        push("1h", aggregate(c15, "1h"));
        await this.candles.upsertBackfill(rows.splice(0));
      }
      const at = nowSec();
      m.backfilledAt = at;
      await this.markets?.markBackfilled(mint, at).catch(() => {});
      this.done++;
      this.log.debug({ mint, deep, candles1m: c1.length }, "backfill done");
    } catch (e) {
      this.failed++;
      this.lastErr = errMsg(e);
      if (!this.stopped) this.log.warn({ mint, err: this.lastErr }, "backfill failed");
    } finally {
      this.active--;
      this.queued.delete(mint);
    }
  }
}
