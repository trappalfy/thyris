import {
  HISTORY_LEN,
  HISTORY_SPACING_SLOTS,
  PriceBuffer,
  lamportsToSol,
  priceX18ToSolPerToken,
  type HistoryPoint,
  type MarketDetail,
  type MarketStatus,
  type MarketSummary,
  type OracleRead,
} from "@thyris/core";
import { nowSec } from "./util";

export interface MarketMeta {
  mint: string;
  pool: string;
  baseVault: string;
  quoteVault: string;
  baseTokenProgram: string;
  decimals: number;
  /** raw base units */
  supply: bigint;
  /** plain text, sanitized */
  symbol: string;
  name: string;
  /** upstream image URL (https), never sent to clients */
  imageSource: string | null;
  /** Token-2022 metadata URI (JSON with an `image`), image fallback when GeckoTerminal has none */
  metadataUri: string | null;
  /** offensive filter hit: no image, text stays plain */
  imageHidden: boolean;
  /** unix seconds the pool was created (migration), 0 if unknown */
  migratedAt: number;
  addedAt: number;
}

/** GeckoTerminal pool stats, used until we have >= 1 h of our own swap stream. */
export interface GtStats {
  priceSol: number;
  volume1hUsd: number;
  volume24hUsd: number;
  trades1h: number;
  trades24h: number;
  /** fractions: 0.2 = +20% */
  change1h: number;
  change24h: number;
  /** SOL/USD as GeckoTerminal saw it (fallback when Pyth is unavailable) */
  quoteUsd: number;
  at: number;
}

export interface SpotSample {
  slot: bigint;
  priceX18: bigint;
  depth: bigint;
  qEff: bigint;
  at: number;
}

/** Per-minute swap volume (lamports) and trade counts, last 24 h. */
export class RollingStats {
  private buckets = new Map<number, { vol: bigint; trades: number }>();

  add(t: number, volLamports: bigint) {
    const k = Math.floor(t / 60);
    const b = this.buckets.get(k);
    if (b) {
      b.vol += volLamports;
      b.trades++;
    } else this.buckets.set(k, { vol: volLamports, trades: 1 });
    if (this.buckets.size > 1500) this.prune(t);
  }

  prune(now: number) {
    const min = Math.floor(now / 60) - 1441;
    for (const k of this.buckets.keys()) if (k < min) this.buckets.delete(k);
  }

  /** totals for swaps at or after `fromSec` */
  since(fromSec: number): { vol: bigint; trades: number } {
    const fromK = Math.floor(fromSec / 60);
    let vol = 0n;
    let trades = 0;
    for (const [k, b] of this.buckets) {
      if (k >= fromK) {
        vol += b.vol;
        trades += b.trades;
      }
    }
    return { vol, trades };
  }
}

export class MarketState {
  readonly buf = new PriceBuffer();
  history: HistoryPoint[] = [];
  spot: SpotSample | null = null;
  oracle: OracleRead | null = null;
  /** slot used for the last oracle read */
  oracleSlot = 0n;
  status: MarketStatus;
  statusReason = "listed";
  statusChangedAt = nowSec();
  poolValid = true;
  invalidStreak = 0;
  invalidReason: string | null = null;
  layoutUnclear = false;
  lMax = 0n;
  readonly roll = new RollingStats();
  /** unix seconds our logs subscription for this pool has been continuously live, null when not */
  streamSince: number | null = null;
  /** unix seconds the stream dropped; a reconnect within STREAM_GAP_TOLERANCE keeps `streamSince` */
  streamLostAt: number | null = null;
  lastSwapAt = 0;
  gt: GtStats | null = null;
  /** reference closes from candles for change1h / change24h */
  ref: { p1h: number | null; p24h: number | null } = { p1h: null, p24h: null };
  change1h = 0;
  change24h = 0;
  volume1hSol = 0;
  volume24hSol = 0;
  trades1h = 0;
  score = 0;
  lastPriceSentAt = 0;
  lowDepthSince: number | null = null;
  /** unix seconds of the last completed GeckoTerminal backfill, null if never */
  backfilledAt: number | null = null;

  constructor(
    public meta: MarketMeta,
    status: MarketStatus,
  ) {
    this.status = status;
  }

  get mint() {
    return this.meta.mint;
  }

  /** SOL per whole token from the latest spot sample (falls back to GeckoTerminal before the first read) */
  priceSol(): number {
    if (this.spot) return priceX18ToSolPerToken(this.spot.priceX18, this.meta.decimals);
    return this.gt?.priceSol ?? 0;
  }

  /** depth used for tiers and limits: min(spot, twap) once the oracle has history, else spot */
  depthSafe(): bigint {
    return this.oracle?.depthSafe ?? this.spot?.depth ?? 0n;
  }

  /** coarse history ring for the Settling checks (one TWAP point every ~60 s) */
  pushHistory(slot: bigint, oracle: OracleRead) {
    const last = this.history[this.history.length - 1];
    if (last && slot - last.slot < HISTORY_SPACING_SLOTS) return;
    this.history.push({ slot, priceX18: oracle.twap.priceX18, depth: oracle.depthSafe });
    if (this.history.length > HISTORY_LEN) this.history.splice(0, this.history.length - HISTORY_LEN);
  }
}

/** reconnect gaps up to this long still count as continuous swap coverage (public RPC drops sockets often) */
export const STREAM_GAP_TOLERANCE = 60;

/** seconds of continuous own swap-stream coverage */
export function streamCoverage(m: MarketState, now: number): number {
  if (m.streamSince === null) return 0;
  if (m.streamLostAt !== null && now - m.streamLostAt > STREAM_GAP_TOLERANCE) return 0;
  return now - m.streamSince;
}

export class MarketStore {
  readonly markets = new Map<string, MarketState>();
  /** latest confirmed slot we have seen */
  slot = 0n;
  slotAt = 0;
  solUsd = 0;
  updatedAt = 0;

  get(mint: string): MarketState | undefined {
    return this.markets.get(mint);
  }

  list(): MarketState[] {
    return [...this.markets.values()];
  }

  add(m: MarketState) {
    this.markets.set(m.mint, m);
  }

  remove(mint: string) {
    this.markets.delete(mint);
  }

  observeSlot(slot: bigint) {
    if (slot > this.slot) {
      this.slot = slot;
      this.slotAt = Date.now();
    }
  }

  /** SOL/USD for display; GeckoTerminal's SOL quote as a fallback when Pyth has not answered yet */
  usd(): number {
    if (this.solUsd > 0) return this.solUsd;
    for (const m of this.markets.values()) if (m.gt?.quoteUsd) return m.gt.quoteUsd;
    return 0;
  }
}

const finite = (v: number) => (Number.isFinite(v) ? v : 0);

export function toSummary(m: MarketState, solUsd: number, publicUrl: string): MarketSummary {
  const priceSol = m.priceSol();
  const supplyTokens = Number(m.meta.supply) / 10 ** m.meta.decimals;
  const qEffSol = m.spot ? lamportsToSol(m.spot.qEff) : 0;
  return {
    mint: m.meta.mint,
    pool: m.meta.pool,
    symbol: m.meta.symbol,
    name: m.meta.name,
    image: (m.meta.imageSource || m.meta.metadataUri) && !m.meta.imageHidden ? `${publicUrl}/img/${m.meta.mint}.webp` : null,
    decimals: m.meta.decimals,
    priceSol: finite(priceSol),
    priceUsd: finite(priceSol * solUsd),
    change1h: finite(m.change1h),
    change24h: finite(m.change24h),
    volume1hSol: finite(m.volume1hSol),
    volume24hSol: finite(m.volume24hSol),
    volume24hUsd: finite(m.volume24hSol * solUsd),
    trades1h: Math.max(0, Math.round(m.trades1h)),
    marketCapUsd: finite(priceSol * supplyTokens * solUsd),
    liquiditySol: finite(qEffSol),
    liquidityUsd: finite(qEffSol * solUsd),
    lMax: Number(m.lMax),
    status: m.status,
    migratedAt: m.meta.migratedAt,
    score: finite(m.score),
    listed: false,
    updatedAt: m.spot?.at ?? m.meta.addedAt,
  };
}

export function toDetail(
  m: MarketState,
  solUsd: number,
  publicUrl: string,
  oi: { longNotional: bigint; shortNotional: bigint },
): MarketDetail {
  const o = m.oracle;
  return {
    ...toSummary(m, solUsd, publicUrl),
    oracle: o
      ? {
          slot: m.oracleSlot.toString(),
          spotX18: o.spot.priceX18.toString(),
          twapX18: o.twap.priceX18.toString(),
          depthSafe: o.depthSafe.toString(),
          stale: o.stale,
          deviates: o.openIssues.includes("Deviation"),
        }
      : null,
    oi: { longNotional: oi.longNotional.toString(), shortNotional: oi.shortNotional.toString() },
  };
}
