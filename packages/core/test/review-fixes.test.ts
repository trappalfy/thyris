import { describe, expect, it } from "vitest";
import {
  DEFAULT_PARAMS as P,
  MAX_ACTIVE_OI_MARKETS_LIMIT,
  PARAM_BOUNDS,
  X18,
  atProfitCap,
  computeIncrease,
  computeOpen,
  fillPriceX18,
  nextMarketStatus,
  paramsProblems,
  quoteOpen,
  solToLamports,
  triggerFill,
  validateParams,
  type PositionState,
  type ProtocolParams,
} from "../src/index";

/** Mirrors crates/thyris-math/tests/review_fixes.rs (internal security review, docs/security-review.md §1.1). */
const P0 = 10n ** 15n;
const SOL = 1_000_000_000n;

function posAt(side: "long" | "short", c0: bigint, lev: bigint, price: bigint): PositionState {
  const o = computeOpen({ side, collateral: c0, leverage: lev, priceX18: price, depth: 2_000n * SOL }, P);
  return { side, size: o.size, entryPriceX18: price, collateral: o.collateral, initialCollateral: c0, entryNotional: o.entryNotional, borrowIndexX18: X18 };
}

describe("H2: fills at the worse of spot and TWAP", () => {
  const lo = P0;
  const hi = (P0 * 102n) / 100n;
  it("market opens and closes", () => {
    expect(fillPriceX18("long", true, lo, hi)).toBe(hi);
    expect(fillPriceX18("short", true, hi, lo)).toBe(lo);
    expect(fillPriceX18("long", false, hi, lo)).toBe(lo);
    expect(fillPriceX18("short", false, lo, hi)).toBe(hi);
    expect(fillPriceX18("long", false, undefined, lo)).toBe(lo);
  });
  it("take profit waits for both prices and fills at the level", () => {
    const level = (P0 * 110n) / 100n;
    expect(triggerFill("long", "takeProfit", P0, level + 1n, level)).toBeUndefined();
    expect(triggerFill("long", "takeProfit", level + 5n, level + 1n, level)).toBe(level);
  });
  it("stop loss fires on TWAP, fills at the worse price", () => {
    const level = (P0 * 90n) / 100n;
    expect(triggerFill("long", "stopLoss", level - 10n, level + 1n, level)).toBeUndefined();
    expect(triggerFill("long", "stopLoss", level - 10n, level - 1n, level)).toBe(level - 10n);
  });
  it("ticket quote fills where the program fills", () => {
    const market = { twapX18: P0, spotX18: hi, depthSafe: 500n * SOL, oi: { longNotional: 0n, shortNotional: 0n } };
    const pool = { equity: 1_000n * SOL, locked: 0n, absNetExposure: 0n };
    const q = quoteOpen({ side: "long", collateral: SOL, leverage: 2n }, market, pool, P);
    expect(q.fillX18).toBe(hi);
    expect(q.open.size).toBe(computeOpen({ side: "long", collateral: SOL, leverage: 2n, priceX18: hi, depth: 500n * SOL }, P).size);
    expect(quoteOpen({ side: "short", collateral: SOL, leverage: 2n }, market, pool, P).fillX18).toBe(P0);
  });
});

describe("L2: an increase does not widen the existing cap", () => {
  it("review example: capped position adding margin gains no room", () => {
    const pos = posAt("long", SOL, 10n, P0);
    const up = P0 * 3n;
    expect(atProfitCap(pos, up, P)).toBe(true);
    const inc = computeIncrease(pos, { collateral: 5n * SOL, leverage: 1n, priceX18: up, depth: 2_000n * SOL }, X18, P);
    expect(inc.next.initialCollateral).toBe(SOL);
  });
  it("from entry the caps add up", () => {
    const pos = posAt("short", SOL, 5n, P0);
    const inc = computeIncrease(pos, { collateral: 2n * SOL, leverage: 5n, priceX18: P0, depth: 2_000n * SOL }, X18, P);
    expect(inc.next.initialCollateral).toBe(3n * SOL);
  });
});

describe("L1: parameter bounds", () => {
  it("defaults are valid", () => {
    expect(paramsProblems(P)).toEqual([]);
    expect(P.maxActiveOiMarkets <= MAX_ACTIVE_OI_MARKETS_LIMIT).toBe(true);
  });
  it("refuses dangerous values", () => {
    const bad: Partial<ProtocolParams>[] = [
      { settlePriceDropE9: 0n },
      { maxProfitMult: 0n },
      { twapWindowSlots: 2n },
      { listMinQuoteLamports: 0n },
      { minDelaySlots: 0n },
      { staleSlots: 140n },
      { maxActiveOiMarkets: 13n },
      { tier5xQuoteLamports: solToLamports(2_000) },
    ];
    for (const b of bad) expect(validateParams({ ...P, ...b }), JSON.stringify(b, (_, v) => (typeof v === "bigint" ? v.toString() : v))).toBe(false);
  });
  it("every bound is ordered", () => {
    for (const { min, max } of Object.values(PARAM_BOUNDS)) expect(min <= max).toBe(true);
  });
});

describe("L5: liquidity collapse reads TWAP depth", () => {
  it("one-sample depth dip goes ReduceOnly, not Settling", () => {
    const s = {
      status: "active" as const,
      adminReduceOnly: false,
      slotNow: 10_000n,
      lastSampleSlot: 9_999n,
      priceX18: P0,
      depthSafe: 50n * SOL,
      twapDepth: 480n * SOL,
      history: [{ slot: 9_800n, priceX18: P0, depth: 500n * SOL }],
      poolValid: true,
      oiLong: 1n,
      oiShort: 0n,
    };
    expect(nextMarketStatus(s, P)).toEqual({ status: "reduceOnly", reason: "lowLiquidity" });
    expect(nextMarketStatus({ ...s, twapDepth: 100n * SOL }, P)).toEqual({ status: "settling", reason: "liquidityCollapse" });
  });
});
