/**
 * Trend stats and tabs (§6.2). Per market every few seconds:
 *  - change1h / change24h from stored candles (backfill + live) when available, else GeckoTerminal
 *  - vol1h / trades1h / vol24h from our own swap stream once it has covered the whole window,
 *    else GeckoTerminal h1/h24 (USD converted at SOL/USD)
 *  - score = trendScore(vol_1h SOL, trades_1h, change_1h); tabs via rankMarkets
 * Broadcasts `markets` to subscribers.
 */
import { rankMarkets, trendScore, type MarketSummary, type MarketTab } from "@thyris/core";
import type { StreamHub } from "./bus";
import type { CandleRepo } from "./candles";
import type { Logger } from "./log";
import { streamCoverage, toSummary, type MarketState, type MarketStore } from "./state";
import { errMsg, nowSec } from "./util";

export function computeTrend(m: MarketState, now: number, solUsd: number) {
  const price = m.priceSol();
  const gt = m.gt;
  const usd = solUsd > 0 ? solUsd : gt?.quoteUsd ?? 0;
  const ownCoverage = streamCoverage(m, now);

  const changeFrom = (ref: number | null, fallback: number | undefined) =>
    ref && ref > 0 && price > 0 ? price / ref - 1 : fallback ?? 0;
  m.change1h = changeFrom(m.ref.p1h, gt?.change1h);
  m.change24h = changeFrom(m.ref.p24h, gt?.change24h);

  if (ownCoverage >= 3600) {
    const h1 = m.roll.since(now - 3600);
    m.volume1hSol = Number(h1.vol) / 1e9;
    m.trades1h = h1.trades;
  } else {
    m.volume1hSol = gt && usd > 0 ? gt.volume1hUsd / usd : 0;
    m.trades1h = gt?.trades1h ?? 0;
  }
  if (ownCoverage >= 86_400) m.volume24hSol = Number(m.roll.since(now - 86_400).vol) / 1e9;
  else m.volume24hSol = gt && usd > 0 ? gt.volume24hUsd / usd : 0;

  m.score = trendScore(m.volume1hSol, m.trades1h, m.change1h);
}

export class Trends {
  private timer: NodeJS.Timeout | null = null;
  private refTimer: NodeJS.Timeout | null = null;
  lastRunAt = 0;
  lastRefAt = 0;
  lastErr: string | null = null;

  constructor(
    private readonly store: MarketStore,
    private readonly candles: CandleRepo | null,
    private readonly hub: StreamHub | null,
    private readonly publicUrl: string,
    private readonly log: Logger,
  ) {}

  start(everyMs = 5000) {
    if (this.timer) return;
    void this.refreshRefs().then(() => this.run());
    this.timer = setInterval(() => this.run(), everyMs);
    this.refTimer = setInterval(() => void this.refreshRefs(), 60_000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.refTimer) clearInterval(this.refTimer);
    this.timer = this.refTimer = null;
  }

  /** reference closes ~1 h and ~24 h ago, one query each for all markets */
  async refreshRefs() {
    if (!this.candles) return;
    try {
      const now = nowSec();
      const [h1, h24] = await Promise.all([
        this.candles.closesAt("1m", now - 3600, 15 * 60),
        this.candles.closesAt("15m", now - 86_400, 60 * 60),
      ]);
      for (const m of this.store.markets.values()) {
        m.ref.p1h = h1.get(m.mint) ?? null;
        m.ref.p24h = h24.get(m.mint) ?? null;
      }
      this.lastRefAt = now;
    } catch (e) {
      this.lastErr = errMsg(e);
      this.log.warn({ err: this.lastErr }, "trend reference refresh failed");
    }
  }

  run() {
    const now = nowSec();
    const usd = this.store.usd();
    for (const m of this.store.markets.values()) computeTrend(m, now, usd);
    this.lastRunAt = now;
    if (this.hub?.hasSubscribers("markets")) this.hub.publish("markets", { type: "markets", items: this.ranked("trending") });
  }

  /** visible markets (not delisted), ranked for a tab */
  ranked(tab: MarketTab, limit = 200): MarketSummary[] {
    const usd = this.store.usd();
    const items = this.store
      .list()
      .filter((m) => m.status !== "delisted" && m.spot)
      .map((m) => toSummary(m, usd, this.publicUrl));
    return rankMarkets(items, tab).slice(0, limit);
  }
}
