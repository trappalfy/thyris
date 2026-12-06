import { E9, X18, MathError, abs, min, mulDivFloor } from "./fixed";
import type { ProtocolParams } from "./params";

/** Ring buffer capacity, same as `PriceBuffer` on chain. */
export const PRICE_BUFFER_LEN = 256;

export interface PriceSample {
  slot: bigint;
  /** lamports per raw token unit * 1e18 */
  priceX18: bigint;
  /** effective quote (SOL) reserves of the pool, lamports */
  depth: bigint;
}

/**
 * Spot price from pool reserves: lamports of quote per raw base unit, scaled by 1e18.
 * `qEff` = effective quote reserves (vault + virtual_quote_reserves), `base` = raw base vault.
 */
export function spotPriceX18(qEff: bigint, base: bigint): bigint {
  if (base === 0n) throw new MathError("DivByZero", "spotPrice base=0");
  return mulDivFloor(qEff, X18, base);
}

/**
 * PumpSwap reserves (docs/phase0/pumpswap.md):
 *  Q_eff  = quote_vault + virtual_quote_reserves (signed i128)   -> price
 *  Q_real = quote_vault - protocol_fees - creator_fees            -> depth: tiers, listing, OI caps, impact, status
 */
export function pumpswapReserves(r: {
  quoteVault: bigint;
  baseVault: bigint;
  virtualQuoteReserves: bigint;
  protocolFees: bigint;
  creatorFees: bigint;
}): { qEff: bigint; depth: bigint; priceX18: bigint } {
  const qEff = r.quoteVault + r.virtualQuoteReserves;
  if (qEff < 0n) throw new MathError("Negative", "Q_eff");
  const real = r.quoteVault - r.protocolFees - r.creatorFees;
  return { qEff, depth: real > 0n ? real : 0n, priceX18: spotPriceX18(qEff, r.baseVault) };
}

/**
 * Ring buffer of price samples, one per slot at most. Mirrors the on-chain account:
 * `head` is the index the next sample will be written to, `count` how many are valid.
 */
export class PriceBuffer {
  samples: PriceSample[] = [];
  head = 0;
  count = 0;

  constructor(readonly capacity: number = PRICE_BUFFER_LEN) {}

  /** Returns false if a sample for this slot (or a later one) already exists. */
  push(s: PriceSample): boolean {
    const last = this.latest();
    if (last && s.slot <= last.slot) return false;
    this.samples[this.head] = s;
    this.head = (this.head + 1) % this.capacity;
    this.count = Math.min(this.count + 1, this.capacity);
    return true;
  }

  latest(): PriceSample | undefined {
    if (this.count === 0) return undefined;
    return this.samples[(this.head - 1 + this.capacity) % this.capacity];
  }

  /** newest first */
  *iterNewest(): Generator<PriceSample> {
    for (let i = 0; i < this.count; i++) {
      const s = this.samples[(this.head - 1 - i + this.capacity * 2) % this.capacity];
      if (s) yield s;
    }
  }

  toArray(): PriceSample[] {
    return [...this.iterNewest()].reverse();
  }

  static from(samples: PriceSample[], capacity = PRICE_BUFFER_LEN): PriceBuffer {
    const b = new PriceBuffer(capacity);
    for (const s of samples) b.push(s);
    return b;
  }
}

export interface Twap {
  priceX18: bigint;
  depth: bigint;
}

/**
 * Time-weighted average over the last `window` slots ending at `slotNow` (inclusive).
 * Gaps are filled with the last known sample. Returns undefined when the buffer
 * does not reach back to the start of the window (not enough history).
 */
export function twap(buf: PriceBuffer, slotNow: bigint, window: bigint): Twap | undefined {
  if (window <= 0n) throw new MathError("DivByZero", "twap window");
  const start = slotNow - window + 1n;
  let end = slotNow + 1n; // exclusive
  let sumP = 0n;
  let sumQ = 0n;
  let covered = 0n;
  for (const s of buf.iterNewest()) {
    if (s.slot > slotNow) continue; // future sample, ignore
    const from = s.slot > start ? s.slot : start;
    if (from < end) {
      const n = end - from;
      sumP += s.priceX18 * n;
      sumQ += s.depth * n;
      covered += n;
    }
    end = s.slot;
    if (s.slot <= start) break;
  }
  if (covered < window) return undefined;
  return { priceX18: sumP / window, depth: sumQ / window };
}

/** |spot - twap| / twap in E9 */
export function deviationE9(spotX18: bigint, twapX18: bigint): bigint {
  if (twapX18 === 0n) throw new MathError("DivByZero", "deviation");
  return mulDivFloor(abs(spotX18 - twapX18), E9, twapX18);
}

export type OracleIssue = "NoHistory" | "Stale" | "Deviation";

export interface OracleRead {
  spot: PriceSample;
  twap: Twap;
  /** conservative liquidity figure for tiers, limits and impact: min(spot, twap) */
  depthSafe: bigint;
  /** blocking issues for new opens (closes and liquidations ignore Deviation) */
  openIssues: OracleIssue[];
  stale: boolean;
}

/**
 * Read the oracle the way the program does at `slotNow`.
 * Opens need: enough history, a fresh sample, and spot within MAX_DEV of the TWAP.
 * Closes and liquidations need: enough history (they settle at TWAP even when stale or deviating).
 */
export function readOracle(buf: PriceBuffer, slotNow: bigint, p: ProtocolParams): OracleRead | undefined {
  const spot = buf.latest();
  if (!spot) return undefined;
  const tw = twap(buf, slotNow, p.twapWindowSlots);
  if (!tw) return undefined;
  const issues: OracleIssue[] = [];
  const stale = slotNow - spot.slot > p.staleSlots;
  if (stale) issues.push("Stale");
  if (deviationE9(spot.priceX18, tw.priceX18) > p.maxDevE9) issues.push("Deviation");
  return { spot, twap: tw, depthSafe: min(spot.depth, tw.depth), openIssues: issues, stale };
}

/** Spot for `fillPriceX18` / `triggerFill`: the newest sample when fresh, else none (fill at TWAP). */
export function spotForFill(o: OracleRead): bigint | undefined {
  return o.stale ? undefined : o.spot.priceX18;
}

/** Exponential moving average in integer form: ema += (x - ema) * alphaE9 / 1e9 */
export function emaStep(prev: bigint, x: bigint, alphaE9: bigint): bigint {
  if (prev === 0n) return x;
  const diff = x - prev;
  const step = (abs(diff) * alphaE9) / E9;
  return diff >= 0n ? prev + step : prev - step;
}
