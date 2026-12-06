import { describe, expect, it } from "vitest";
import {
  DEFAULT_PARAMS as P,
  E9,
  X18,
  accrueBorrowIndex,
  borrowRateHE9,
  computeClose,
  computeOpen,
  e9,
  lamportsToSol,
  liquidationPriceX18,
  maxLeverage,
  mmrE9,
  priceX18ToSolPerToken,
  solPerTokenToPriceX18,
  solToLamports,
  utilizationE9,
  type PositionState,
} from "../src/index";

// Brief §3.9. Token decimals 6 (pump.fun tokens). All checks to 1e-9 SOL (1 lamport).
const DECIMALS = 6;
const depth = solToLamports(500);
const pEntry = solPerTokenToPriceX18("0.000050", DECIMALS);

describe("brief §3.9 worked example", () => {
  it("tier and maintenance margin", () => {
    expect(maxLeverage(depth, P)).toBe(5n);
    expect(mmrE9(5n)).toBe(e9("0.10"));
  });

  const open = computeOpen({ side: "long", collateral: solToLamports(1), leverage: 5n, priceX18: pEntry, depth }, P);

  it("open: notional, size, fees, collateral", () => {
    expect(open.notional).toBe(solToLamports(5));
    expect(open.size).toBe(100_000n * 10n ** BigInt(DECIMALS)); // 100 000 tokens
    expect(open.openFee).toBe(solToLamports("0.00225"));
    expect(open.impactFee).toBe(solToLamports("0.005"));
    expect(open.collateral).toBe(solToLamports("0.99275"));
  });

  it("liquidation price long and short", () => {
    const longLiq = liquidationPriceX18(
      { side: "long", size: open.size, entryPriceX18: pEntry, collateral: open.collateral },
      5n,
      P,
    );
    const shortLiq = liquidationPriceX18(
      { side: "short", size: open.size, entryPriceX18: pEntry, collateral: open.collateral },
      5n,
      P,
    );
    expect(priceX18ToSolPerToken(longLiq, DECIMALS)).toBeCloseTo(0.0000445473, 10);
    expect(priceX18ToSolPerToken(shortLiq, DECIMALS)).toBeCloseTo(0.0000544573, 10);
    // -10.91% / +8.91%
    expect(Number(((longLiq - pEntry) * 10000n) / pEntry) / 100).toBeCloseTo(-10.9, 1);
    expect(Number(((shortLiq - pEntry) * 10000n) / pEntry) / 100).toBeCloseTo(8.9, 1);
  });

  it("borrow rate at 40% utilization", () => {
    const u = utilizationE9(4n, 10n);
    expect(u).toBe(e9("0.4"));
    const r = borrowRateHE9(u, P);
    expect(r).toBe(e9("0.0001")); // 0.01% per hour
    expect((open.notional * r) / E9).toBe(solToLamports("0.0005"));
  });

  it("close after 3h at +20% returns 1.98135 SOL", () => {
    const pos: PositionState = {
      side: "long",
      size: open.size,
      entryPriceX18: pEntry,
      collateral: open.collateral,
      initialCollateral: solToLamports(1),
      entryNotional: open.entryNotional,
      borrowIndexX18: 0n,
    };
    const idx = accrueBorrowIndex(0n, e9("0.0001"), 3n * 3600n);
    const pExit = solPerTokenToPriceX18("0.000060", DECIMALS);
    const c = computeClose({ pos, priceX18: pExit, depth, borrowIndexNowX18: idx }, P);
    expect(c.pnl).toBe(solToLamports(1));
    expect(c.exitNotional).toBe(solToLamports(6));
    expect(c.closeFee).toBe(solToLamports("0.0027"));
    expect(c.impactFee).toBe(solToLamports("0.0072"));
    expect(c.borrow).toBe(solToLamports("0.0015"));
    expect(c.payout).toBe(solToLamports("1.98135"));
    expect(lamportsToSol(c.payout)).toBeCloseTo(1.98135, 9);
    expect(c.badDebt).toBe(0n);
  });

  it("price conversions round-trip", () => {
    expect(pEntry).toBe(5n * 10n ** 16n);
    expect(priceX18ToSolPerToken(pEntry, DECIMALS)).toBe(0.00005);
    expect(X18).toBe(10n ** 18n);
  });
});
