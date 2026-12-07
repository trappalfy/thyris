import type { MarketSummary, ProtocolParams } from "@thyris/core";

/** Pure helpers shared by the server render and the live client updates. */
export const activeMarkets = (items: MarketSummary[]) => items.filter((m) => m.status === "active" && m.lMax > 0);

export function maxLeverage(items: MarketSummary[] | null): number | null {
  if (!items) return null;
  const act = activeMarkets(items);
  return act.length ? Math.max(...act.map((m) => m.lMax)) : null;
}

/** Five busiest markets by 24 h volume, for the hero price line. */
export const topByVolume = (items: MarketSummary[], n = 5) =>
  activeMarkets(items)
    .slice()
    .sort((a, b) => b.volume24hSol - a.volume24hSol)
    .slice(0, n);

/** 45 tenths of a basis point -> "0.045%" */
export const feeText = (p: ProtocolParams) => `${(Number(p.feeBpsX10) / 1000).toFixed(3)}%`;

/** Highest leverage the tier table allows, used when no market is open. */
export const CONFIG_MAX_LEVERAGE = 10;

export type HomeTab = "trending" | "gainers" | "new";

/** Tab order for the Open now table (§3.3): Trending by 1 h volume, Gainers by 24 h change, New by listing time. */
export function byTab(items: MarketSummary[], tab: HomeTab): MarketSummary[] {
  const xs = items.slice();
  if (tab === "trending") return xs.sort((a, b) => b.volume1hSol - a.volume1hSol);
  if (tab === "gainers") return xs.sort((a, b) => (b.change24h ?? -Infinity) - (a.change24h ?? -Infinity));
  return xs.sort((a, b) => (b.migratedAt || 0) - (a.migratedAt || 0));
}
