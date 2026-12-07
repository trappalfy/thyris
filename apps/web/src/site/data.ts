/**
 * Server-side snapshot for the home page (ISR, 30 s). When the indexer does not answer, the last
 * good snapshot this server process saw is used, so the hero never shows a skeleton (§3.2).
 */
import { DEFAULT_PARAMS, paramsFromJson, type CandlesResponse, type MarketDetail, type MarketsResponse, type MarketSummary, type PoolStats, type ProtocolParams } from "@thyris/core";
import { serverGet } from "@/lib/serverApi";
import { activeMarkets, byTab } from "./stats";

export interface HomeSnapshot {
  /** null when the indexer has never answered this process */
  markets: MarketSummary[] | null;
  solUsd: number;
  updatedAt: number;
  pool: PoolStats | null;
  params: ProtocolParams;
  /** params came from the indexer, not the published defaults */
  paramsLive: boolean;
  /** 24 h of 15-minute closes (SOL) for the first rows of the Trending tab, by mint */
  sparks: Record<string, number[]>;
  /** oracle detail for the demo ticket's three markets */
  details: MarketDetail[];
}

/** 24 hours of 15-minute candles: the sparklines and the price line share one request per market. */
export const SPARK_PATH = (mint: string) => `/candles/${encodeURIComponent(mint)}?tf=15m&limit=96`;
const lastSparks = new Map<string, number[]>();
const lastDetails = new Map<string, MarketDetail>();

let lastMarkets: MarketsResponse | null = null;
let lastPool: PoolStats | null = null;
let lastParams: ProtocolParams | null = null;

export async function homeSnapshot(): Promise<HomeSnapshot> {
  const [m, pool, params] = await Promise.all([
    serverGet<MarketsResponse>("/markets?tab=trending&limit=60", 30),
    serverGet<PoolStats>("/pool", 30),
    serverGet<Record<string, string>>("/params", 300),
  ]);
  if (m?.items) lastMarkets = m;
  if (pool) lastPool = pool;
  if (params) {
    try {
      lastParams = paramsFromJson(params);
    } catch {
      /* keep the last good params */
    }
  }
  const trending = lastMarkets ? byTab(activeMarkets(lastMarkets.items), "trending").slice(0, 8) : [];
  const [candles, details] = await Promise.all([
    Promise.all(trending.map((m) => serverGet<CandlesResponse>(SPARK_PATH(m.mint), 300))),
    Promise.all(trending.slice(0, 3).map((m) => serverGet<MarketDetail>(`/markets/${encodeURIComponent(m.mint)}`, 30))),
  ]);
  candles.forEach((c, i) => c && lastSparks.set(trending[i]!.mint, c.candles.map((k) => k.c)));
  details.forEach((d) => d && lastDetails.set(d.mint, d));
  return {
    sparks: Object.fromEntries(trending.flatMap((m) => (lastSparks.has(m.mint) ? [[m.mint, lastSparks.get(m.mint)!]] : []))),
    details: trending.slice(0, 3).flatMap((m) => (lastDetails.has(m.mint) ? [lastDetails.get(m.mint)!] : [])),
    markets: lastMarkets?.items ?? null,
    solUsd: lastMarkets?.solUsd ?? 0,
    updatedAt: lastMarkets?.updatedAt ?? 0,
    pool: lastPool,
    params: lastParams ?? DEFAULT_PARAMS,
    paramsLive: lastParams !== null,
  };
}
