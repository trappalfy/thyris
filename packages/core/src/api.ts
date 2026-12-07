/**
 * Indexer API contract (§6.2), shared by apps/indexer and apps/web.
 * REST: GET /markets?tab=  GET /markets/:mint  GET /candles/:mint?tf=  GET /pool  GET /account/:wallet
 * WS:   /stream  (client sends {op:"subscribe", channels:[...]})
 * Numbers for display are floats; anything that feeds math is a decimal string of integers.
 * Timestamps (`updatedAt`, `at`, `createdAt`, `openedAt`, `migratedAt`, candle and price `t`) are unix seconds.
 * Extra endpoints: GET /params (paramsToJson of the engine's ProtocolParams), GET /health (HealthResponse),
 * GET /img/:mint.webp (proxied token image), Test funds under /paper/*.
 */
import type { MarketStatus } from "./status";
import type { MarketTab } from "./trend";

export type Timeframe = "1m" | "5m" | "15m" | "1h";
export const TIMEFRAMES: Timeframe[] = ["1m", "5m", "15m", "1h"];
export const TF_SECONDS: Record<Timeframe, number> = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 };

export interface MarketSummary {
  mint: string;
  /** PumpSwap pool address */
  pool: string;
  symbol: string;
  name: string;
  /** proxied, re-encoded image URL on our own API, or null when hidden/missing */
  image: string | null;
  decimals: number;
  priceSol: number;
  priceUsd: number;
  change1h: number;
  change24h: number;
  volume1hSol: number;
  volume24hSol: number;
  volume24hUsd: number;
  trades1h: number;
  marketCapUsd: number;
  /** effective SOL reserves of the pool (Q_eff), in SOL */
  liquiditySol: number;
  liquidityUsd: number;
  /** leverage tier from pool depth: 0 (not tradable), 3, 5, 10 */
  lMax: number;
  status: MarketStatus;
  /** unix seconds the token moved to PumpSwap, 0 if unknown */
  migratedAt: number;
  score: number;
  /** true when a Thyris market account exists on chain */
  listed: boolean;
  updatedAt: number;
}

export interface MarketsResponse {
  tab: MarketTab;
  items: MarketSummary[];
  solUsd: number;
  updatedAt: number;
}

export interface MarketDetail extends MarketSummary {
  /** oracle state as the program would see it, integers as strings */
  oracle: {
    slot: string;
    spotX18: string;
    twapX18: string;
    depthSafe: string;
    stale: boolean;
    deviates: boolean;
  } | null;
  oi: { longNotional: string; shortNotional: string };
}

export interface Candle {
  /** bucket start, unix seconds */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** volume in SOL */
  v: number;
}

export interface CandlesResponse {
  mint: string;
  tf: Timeframe;
  /** prices in SOL per token */
  candles: Candle[];
}

export interface PoolStats {
  tvlSol: number;
  /** 0..1 */
  utilization: number;
  /** 7-day return as a fraction, null until there is a week of history */
  return7d: number | null;
  /** trading and borrow fees the pool earned in the last 7 days, SOL; null until the pool is live */
  fees7dSol: number | null;
  /** SOL value of one LP share; null until the pool is live */
  lpShareValueSol: number | null;
  lockedSol: number;
  equitySol: number;
  lpOpen: boolean;
  /** pool exists on chain */
  live: boolean;
  markets: { mint: string; symbol: string; longSol: number; shortSol: number; capSol: number }[];
  limits: { oiDepthFrac: number; oiPoolFrac: number; maxNetExposure: number; maxCollateralSol: number };
  /** virtual pool behind Test funds; present when the paper engine runs */
  paper?: {
    /** lamports, strings */
    equity: string;
    locked: string;
    absNetExposure: string;
    borrowIndexX18: string;
    borrowRateHE9: string;
  };
  updatedAt: number;
}

// ------------------------------------------------------------------ health (GET /health)

export interface HealthCheck {
  name: string;
  ok: boolean;
  /** short human-readable detail, safe to show publicly */
  detail: string;
  /** unix seconds of the last observation */
  at: number;
}

export interface HealthResponse {
  ok: boolean;
  checks: HealthCheck[];
  updatedAt: number;
}

// ------------------------------------------------------------------ test funds (paper trading)

export type PaperSide = "long" | "short";

export interface PaperPosition {
  id: string;
  mint: string;
  symbol: string;
  side: PaperSide;
  leverage: number;
  /** integers as strings, same units as on chain */
  size: string;
  entryPriceX18: string;
  collateral: string;
  initialCollateral: string;
  entryNotional: string;
  borrowIndexX18: string;
  decimals: number;
  tp: string | null;
  sl: string | null;
  openedAt: number;
}

export type PaperOrderKind = "market" | "limit" | "close" | "decrease";
export type PaperOrderState = "pending" | "filled" | "cancelled" | "expired" | "rejected";

export interface PaperOrder {
  id: string;
  mint: string;
  symbol: string;
  kind: PaperOrderKind;
  side: PaperSide;
  collateral: string;
  leverage: number;
  /** limit level or acceptable price, X18 */
  priceX18: string;
  tp: string | null;
  sl: string | null;
  reduceOnly: boolean;
  createdSlot: string;
  createdAt: number;
  state: PaperOrderState;
  reason: string | null;
  positionId: string | null;
  fractionE9: string | null;
}

export type CloseReasonLabel = "You" | "TP" | "SL" | "Liquidated" | "Settled" | "Profit cap";

export interface PaperTrade {
  id: string;
  mint: string;
  symbol: string;
  side: PaperSide;
  action: "open" | "close" | "increase" | "decrease" | "liquidation";
  reason: CloseReasonLabel | null;
  priceSol: number;
  sizeTokens: number;
  pnlSol: number | null;
  feesSol: number;
  at: number;
}

export interface PaperAccount {
  owner: string;
  /** free balance in lamports, string */
  balance: string;
  positions: PaperPosition[];
  orders: PaperOrder[];
  trades: PaperTrade[];
}

export interface PaperOpenRequest {
  owner: string;
  mint: string;
  side: PaperSide;
  kind: "market" | "limit";
  /** lamports, string */
  collateral: string;
  leverage: number;
  /** slippage E9 for market orders, string */
  slippageE9?: string;
  /** limit level X18 */
  limitX18?: string;
  tpX18?: string | null;
  slX18?: string | null;
}

// ------------------------------------------------------------------ stream

export type StreamChannel = `price:${string}` | "markets" | "pool" | "solUsd" | `account:${string}` | `candles:${string}:${Timeframe}`;

export type StreamMessage =
  | { type: "hello"; slot: number; solUsd: number }
  | { type: "price"; mint: string; priceSol: number; priceUsd: number; slot: number; t: number }
  | { type: "markets"; items: MarketSummary[] }
  | { type: "candle"; mint: string; tf: Timeframe; candle: Candle }
  | { type: "solUsd"; price: number }
  | { type: "pool"; stats: PoolStats }
  | { type: "account"; account: PaperAccount }
  | { type: "fill"; owner: string; orderId: string; ok: boolean; reason: string | null }
  | { type: "error"; message: string };

export type StreamCommand =
  | { op: "subscribe"; channels: StreamChannel[] }
  | { op: "unsubscribe"; channels: StreamChannel[] }
  | { op: "ping" };
