import { describe, expect, it } from "vitest";
import {
  DEFAULT_PARAMS as P,
  E9,
  PriceBuffer,
  checkOpenLimits,
  computeLiquidation,
  computeDecrease,
  computeIncrease,
  computeOpen,
  deviationE9,
  e9,
  equity,
  formatPct,
  formatPrice,
  formatUsdCompact,
  nextMarketStatus,
  paramsFromEnv,
  readOracle,
  solToLamports,
  spotPriceX18,
  triggerFillPrice,
  triggerFires,
  twap,
  withinSlippage,
  acceptablePrice,
  type PositionState,
} from "../src/index";

const X = (n: number) => BigInt(n) * 10n ** 16n; // handy price units

describe("price buffer and TWAP", () => {
  it("ignores a second sample in the same slot", () => {
    const b = new PriceBuffer();
    expect(b.push({ slot: 10n, priceX18: X(5), depth: 1n })).toBe(true);
    expect(b.push({ slot: 10n, priceX18: X(9), depth: 1n })).toBe(false);
    expect(b.latest()?.priceX18).toBe(X(5));
  });

  it("fills gaps with the last value and averages over the window", () => {
    const b = PriceBuffer.from([
      { slot: 100n, priceX18: X(4), depth: 100n },
      { slot: 150n, priceX18: X(6), depth: 300n },
    ]);
    // window 75 ending at 174: slots 100..149 at 4 (50 slots), 150..174 at 6 (25 slots)
    const t = twap(b, 174n, 75n)!;
    expect(t.priceX18).toBe((X(4) * 50n + X(6) * 25n) / 75n);
    expect(t.depth).toBe((100n * 50n + 300n * 25n) / 75n);
  });

  it("returns undefined without enough history", () => {
    const b = PriceBuffer.from([{ slot: 100n, priceX18: X(4), depth: 1n }]);
    expect(twap(b, 150n, 75n)).toBeUndefined();
    expect(twap(b, 174n, 75n)).toBeDefined();
  });

  it("wraps after capacity", () => {
    const b = new PriceBuffer(4);
    for (let s = 1n; s <= 10n; s++) b.push({ slot: s, priceX18: s, depth: s });
    expect(b.count).toBe(4);
    expect(b.toArray().map((x) => x.slot)).toEqual([7n, 8n, 9n, 10n]);
  });

  it("flags stale and deviating prices for opens", () => {
    const b = new PriceBuffer();
    for (let s = 0n; s < 200n; s++) b.push({ slot: s, priceX18: X(5), depth: solToLamports(500) });
    b.push({ slot: 200n, priceX18: X(6), depth: solToLamports(500) });
    const r = readOracle(b, 200n, P)!;
    expect(r.openIssues).toContain("Deviation");
    const r2 = readOracle(b, 260n, P)!;
    expect(r2.stale).toBe(true);
    expect(deviationE9(X(103), X(100))).toBe(e9("0.03"));
  });

  it("spot price from reserves", () => {
    // 500 SOL vs 1e9 tokens (6 decimals) -> 5e-7 SOL per token
    expect(spotPriceX18(solToLamports(500), 10n ** 15n)).toBe(5n * 10n ** 14n);
  });
});

describe("triggers and slippage", () => {
  it("long TP fills no better than the level", () => {
    expect(triggerFires("long", "takeProfit", X(12), X(11))).toBe(true);
    expect(triggerFillPrice("long", "takeProfit", X(12), X(11))).toBe(X(11));
    expect(triggerFillPrice("long", "stopLoss", X(8), X(9))).toBe(X(8));
    expect(triggerFillPrice("short", "takeProfit", X(8), X(9))).toBe(X(9));
    expect(triggerFillPrice("long", "limitOpen", X(8), X(9))).toBe(X(9));
  });

  it("slippage bounds", () => {
    const acc = acceptablePrice("long", true, X(100), e9("0.01"));
    expect(acc).toBe(X(101));
    expect(withinSlippage("long", true, X(101), acc)).toBe(true);
    expect(withinSlippage("long", true, X(101) + 1n, acc)).toBe(false);
    const accS = acceptablePrice("short", true, X(100), e9("0.01"));
    expect(withinSlippage("short", true, X(99), accS)).toBe(true);
    expect(withinSlippage("short", true, X(99) - 1n, accS)).toBe(false);
  });
});

const basePos = (): PositionState => {
  const o = computeOpen({ side: "long", collateral: solToLamports(1), leverage: 5n, priceX18: X(5), depth: solToLamports(500) }, P);
  return {
    side: "long",
    size: o.size,
    entryPriceX18: X(5),
    collateral: o.collateral,
    initialCollateral: solToLamports(1),
    entryNotional: o.entryNotional,
    borrowIndexX18: 0n,
  };
};

describe("liquidation", () => {
  it("is liquidatable below the estimated price and not above", () => {
    const pos = basePos();
    const at = (p: bigint) => equity(pos, p, 0n, 5n, P).liquidatable;
    // estimated liq price ~0.0445473 -> X(4.45473)
    expect(at(44_600_000_000_000_000n)).toBe(false);
    expect(at(44_400_000_000_000_000n)).toBe(true);
  });

  it("pays the keeper and sends the rest to the pool", () => {
    const pos = basePos();
    const r = computeLiquidation({ pos, priceX18: 44_400_000_000_000_000n, depth: solToLamports(500), borrowIndexNowX18: 0n }, P);
    expect(r.reward).toBe((r.exitNotional * e9("0.005")) / E9);
    expect(r.poolDelta).toBe(pos.collateral - r.reward);
    expect(r.badDebt).toBe(0n);
  });

  it("records bad debt when the position is under water past the reward", () => {
    const pos = basePos();
    const r = computeLiquidation({ pos, priceX18: X(3), depth: solToLamports(500), borrowIndexNowX18: 0n }, P);
    expect(r.badDebt).toBeGreaterThan(0n);
  });
});

describe("profit cap", () => {
  it("caps PnL at 9x initial collateral", () => {
    const pos = basePos();
    const e = equity(pos, X(500), 0n, 5n, P);
    expect(e.pnl).toBe(solToLamports(9));
    expect(e.profitCapHit).toBe(true);
  });
});

describe("increase and decrease", () => {
  it("weights the entry price", () => {
    const pos = basePos();
    const r = computeIncrease(pos, { collateral: solToLamports(1), leverage: 5n, priceX18: X(7), depth: solToLamports(500) }, 0n, P);
    expect(r.next.size).toBeGreaterThan(pos.size);
    expect(r.next.entryPriceX18).toBeGreaterThan(X(5));
    expect(r.next.entryPriceX18).toBeLessThan(X(7));
    // L2: the old piece (+2 SOL of 9 SOL cap) keeps its 7 SOL of room; the new piece gets room in
    // proportion to its size: cap = 9 + 7 x 5/7 = 14 SOL, c0 = 14/9 SOL (not the summed 2 SOL)
    expect(r.next.initialCollateral).toBe(1_555_555_555n);
  });

  it("half close keeps half", () => {
    const pos = basePos();
    const r = computeDecrease(pos, E9 / 2n, X(6), solToLamports(500), 0n, P);
    expect(r.next!.size).toBe(pos.size - pos.size / 2n);
    expect(r.slice.pnl).toBe(solToLamports("0.5"));
  });
});

describe("pool limits", () => {
  const base = {
    side: "long" as const,
    collateral: solToLamports(1),
    leverage: 5n,
    lMax: 5n,
    depthSafe: solToLamports(500),
    poolEquity: solToLamports(1000),
    oi: { longNotional: 0n, shortNotional: 0n },
    poolAbsNetExposure: 0n,
  };
  it("depth cap = 3% of Q_eff", () => {
    // 3% of 500 = 15 SOL notional; 5x -> 3 SOL collateral max
    const r = checkOpenLimits({ ...base, collateral: solToLamports(4) }, P);
    expect(r.ok).toBe(false);
    expect(r.error).toBe("PoolTooThin");
    expect(r.maxCollateral).toBe(solToLamports(3));
  });
  it("pool cap = 5% of pool equity", () => {
    const r = checkOpenLimits({ ...base, poolEquity: solToLamports(60), collateral: solToLamports("0.7") }, P);
    expect(r.error).toBe("SideFull");
  });
  it("net exposure cap", () => {
    const r = checkOpenLimits({ ...base, poolAbsNetExposure: solToLamports(298) }, P);
    expect(r.error).toBe("NetExposure");
  });
  it("reducing exposure is allowed even at the cap", () => {
    const r = checkOpenLimits(
      { ...base, side: "short", oi: { longNotional: solToLamports(10), shortNotional: 0n }, poolAbsNetExposure: solToLamports(300) },
      P,
    );
    expect(r.ok).toBe(true);
  });
  it("collateral bounds and leverage", () => {
    expect(checkOpenLimits({ ...base, collateral: solToLamports("0.01") }, P).error).toBe("BelowMinCollateral");
    expect(checkOpenLimits({ ...base, leverage: 10n }, P).error).toBe("LeverageTooHigh");
  });
});

describe("market status", () => {
  const s = {
    status: "active" as const,
    adminReduceOnly: false,
    slotNow: 10_000n,
    lastSampleSlot: 9_999n,
    priceX18: X(5),
    depthSafe: solToLamports(500),
    twapDepth: solToLamports(500),
    history: [] as { slot: bigint; priceX18: bigint; depth: bigint }[],
    poolValid: true,
    oiLong: 1n,
    oiShort: 0n,
  };
  it("stays active", () => expect(nextMarketStatus(s, P).status).toBe("active"));
  it("reduce-only on thin pool", () =>
    expect(nextMarketStatus({ ...s, depthSafe: solToLamports(50), twapDepth: solToLamports(50) }, P).status).toBe("reduceOnly"));
  it("reduce-only on stale price", () =>
    expect(nextMarketStatus({ ...s, lastSampleSlot: 8_000n }, P).status).toBe("reduceOnly"));
  it("hysteresis back to active only at the listing threshold", () => {
    expect(nextMarketStatus({ ...s, status: "reduceOnly", depthSafe: solToLamports(100) }, P).status).toBe("reduceOnly");
    expect(nextMarketStatus({ ...s, status: "reduceOnly", depthSafe: solToLamports(130) }, P).status).toBe("active");
  });
  it("settling on a 70% price drop within 5 minutes", () => {
    const r = nextMarketStatus({ ...s, priceX18: X(1), history: [{ slot: 9_500n, priceX18: X(5), depth: solToLamports(500) }] }, P);
    expect(r).toEqual({ status: "settling", reason: "priceCollapse" });
  });
  it("old highs outside the window do not count", () => {
    const r = nextMarketStatus({ ...s, priceX18: X(1), history: [{ slot: 8_000n, priceX18: X(5), depth: solToLamports(500) }] }, P);
    expect(r.status).toBe("active");
  });
  it("settling to delisted once flat", () => {
    expect(nextMarketStatus({ ...s, status: "settling", oiLong: 0n }, P).status).toBe("delisted");
  });
  it("settling when the pool is no longer valid", () =>
    expect(nextMarketStatus({ ...s, poolValid: false }, P).reason).toBe("poolInvalid"));
});

describe("params from env", () => {
  it("parses decimal strings exactly", () => {
    const p = paramsFromEnv({ IMPACT_MAX: "0.003", MAX_COLLATERAL_SOL: "0.5", MAX_ACTIVE_OI_MARKETS: "8" });
    expect(p.impactMaxE9).toBe(3_000_000n);
    expect(p.maxCollateralLamports).toBe(500_000_000n);
    expect(p.maxActiveOiMarkets).toBe(8n);
  });
});

describe("format", () => {
  it("compresses leading zeros like the reference", () => {
    expect(formatPrice(0.0008553)).toBe("0.0₃8553");
    expect(formatPrice(0.003227)).toBe("0.003227");
    expect(formatPrice(0.041612)).toBe("0.041612");
    expect(formatPrice(1.7154)).toBe("1.7154");
  });
  it("compact usd and pct", () => {
    expect(formatUsdCompact(41_600_000)).toBe("$41.6M");
    expect(formatUsdCompact(855_300)).toBe("$855.3K");
    expect(formatPct(0.3648)).toBe("+36.48%");
    expect(formatPct(-0.041)).toBe("-4.10%");
  });
});
