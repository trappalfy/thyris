/**
 * Trending score (§6.2): 0.5*ln(1 + vol_1h) + 0.3*ln(1 + trades_1h) + 0.2*max(0, change_1h)
 * vol_1h in SOL, change_1h as a fraction (0.2 = +20%). Off-chain only, floats are fine here.
 */
export function trendScore(vol1hSol: number, trades1h: number, change1h: number): number {
  const v = Math.max(0, vol1hSol);
  const t = Math.max(0, trades1h);
  const c = Number.isFinite(change1h) ? Math.max(0, change1h) : 0;
  return 0.5 * Math.log1p(v) + 0.3 * Math.log1p(t) + 0.2 * c;
}

export type MarketTab = "trending" | "gainers" | "volume" | "new";

export interface RankableMarket {
  mint: string;
  score: number;
  change24h: number;
  volume24hSol: number;
  migratedAt: number;
}

export function rankMarkets<T extends RankableMarket>(markets: T[], tab: MarketTab): T[] {
  const arr = [...markets];
  switch (tab) {
    case "trending":
      return arr.sort((a, b) => b.score - a.score);
    case "gainers":
      return arr.sort((a, b) => b.change24h - a.change24h);
    case "volume":
      return arr.sort((a, b) => b.volume24hSol - a.volume24hSol);
    case "new":
      return arr.sort((a, b) => b.migratedAt - a.migratedAt);
  }
}
