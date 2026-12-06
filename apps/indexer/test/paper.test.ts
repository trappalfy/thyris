import {
  DEFAULT_PARAMS,
  E9,
  ERROR_COPY,
  PriceBuffer,
  X18,
  accrueBorrowIndex,
  borrowRateHE9,
  computeClose,
  computeOpen,
  maxLeverage,
  priceX18ToSolPerToken,
  readOracle,
  solToLamports,
  solPerTokenToPriceX18,
  utilizationE9,
  type MarketStatus,
  type OracleRead,
} from "@thyris/core";
import { beforeEach, describe, expect, it } from "vitest";
import { PaperEngine, PaperError, type PaperMarket, type PaperMarkets } from "../src/paper";
import { MemoryPaperStore } from "../src/paperStore";

const P = DEFAULT_PARAMS;
const OWNER = "anon-11111111-2222-4333-8444-555555555555";
const OWNER2 = "anon-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const MINT_A = "TokenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1";
const MINT_B = "TokenBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB1";

/** Synthetic market with its own price buffer; price set per slot. */
class FakeMarket implements PaperMarket {
  buf = new PriceBuffer();
  oracle: OracleRead | null = null;
  status: MarketStatus = "active";
  lMax: bigint;
  slot = 0n;
  constructor(
    readonly mint: string,
    readonly symbol: string,
    public priceX18: bigint,
    public depth: bigint,
    readonly decimals = 6,
  ) {
    this.lMax = maxLeverage(depth, P);
  }
  /** one sample per slot up to `to` at the current price */
  advance(to: bigint, priceX18 = this.priceX18) {
    this.priceX18 = priceX18;
    for (let s = this.slot + 1n; s <= to; s++) this.buf.push({ slot: s, priceX18, depth: this.depth });
    this.slot = to;
    this.oracle = readOracle(this.buf, to, P) ?? null;
  }
}

const p0 = solPerTokenToPriceX18("0.00005", 6); // 0.00005 SOL per token
const pct = (x: bigint, num: bigint, den = 100n) => (x * num) / den;

let clock = 1_800_000_000;
let A: FakeMarket;
let B: FakeMarket;
let store: MemoryPaperStore;
let engine: PaperEngine;
let fills: { orderId: string; ok: boolean; reason: string | null }[];

function makeEngine(s = store) {
  const markets: PaperMarkets = { get: (m) => (m === MINT_A ? A : m === MINT_B ? B : undefined) };
  return new PaperEngine({
    params: P,
    markets,
    store: s,
    events: { accountChanged() {}, fill: (_o, orderId, ok, reason) => fills.push({ orderId, ok, reason }) },
    testBalance: solToLamports("10"),
    poolEquity: solToLamports("1000"),
    now: () => clock,
  });
}

/** advance all markets and run the engine tick at `slot` */
function tickAt(slot: bigint, prices: { a?: bigint; b?: bigint } = {}) {
  A.advance(slot, prices.a);
  B.advance(slot, prices.b);
  engine.tick(slot, clock);
}

beforeEach(async () => {
  clock = 1_800_000_000;
  A = new FakeMarket(MINT_A, "TOKEN_A", p0, solToLamports("500")); // 5x tier
  B = new FakeMarket(MINT_B, "TOKEN_B", p0, solToLamports("2000")); // 10x tier
  A.advance(1000n);
  B.advance(1000n);
  store = new MemoryPaperStore();
  fills = [];
  engine = makeEngine();
  await engine.init();
});

const open = (o: Partial<Parameters<PaperEngine["placeOrder"]>[0]> = {}, slot = 1000n) =>
  engine.placeOrder(
    { owner: OWNER, mint: MINT_A, side: "long", kind: "market", collateral: solToLamports("1"), leverage: 5n, ...o },
    slot,
  );

describe("Test funds: market orders", () => {
  it("escrows at request and fills after MIN_DELAY_SLOTS at the TWAP", async () => {
    const { orderId } = await open();
    let acct = await engine.account(OWNER);
    expect(acct.balance).toBe(solToLamports("9").toString());
    expect(acct.orders[0]).toMatchObject({ id: orderId, state: "pending", createdSlot: "1000", kind: "market" });

    tickAt(1001n);
    expect((await engine.account(OWNER)).orders[0]!.state).toBe("pending");

    tickAt(1002n);
    acct = await engine.account(OWNER);
    expect(acct.orders[0]!.state).toBe("filled");
    expect(acct.positions).toHaveLength(1);
    const twap = A.oracle!.twap.priceX18;
    const r = computeOpen({ side: "long", collateral: solToLamports("1"), leverage: 5n, priceX18: twap, depth: A.oracle!.depthSafe }, P);
    expect(acct.positions[0]).toMatchObject({
      side: "long",
      size: r.size.toString(),
      collateral: r.collateral.toString(),
      entryPriceX18: twap.toString(),
      initialCollateral: solToLamports("1").toString(),
      symbol: "TOKEN_A",
    });
    expect(acct.trades[0]).toMatchObject({ action: "open", reason: null, symbol: "TOKEN_A" });
    expect(fills).toContainEqual({ orderId, ok: true, reason: null });
    expect(engine.oiFor(MINT_A).longNotional).toBe(r.entryNotional);
  });

  it("cancels with a full refund when the TWAP moved past the slippage", async () => {
    await open({ slippageE9: 0n });
    tickAt(1002n, { a: pct(p0, 101n) }); // spot +1% for two slots pushes the TWAP above the acceptable price
    const acct = await engine.account(OWNER);
    expect(acct.orders[0]).toMatchObject({ state: "cancelled", reason: ERROR_COPY.Slippage() });
    expect(acct.balance).toBe(solToLamports("10").toString());
    expect(acct.positions).toHaveLength(0);
  });

  it("waits while the spot deviates from the TWAP (Deviation)", async () => {
    await open();
    tickAt(1002n, { a: pct(p0, 110n) });
    expect(A.oracle!.openIssues).toContain("Deviation");
    expect((await engine.account(OWNER)).orders[0]!.state).toBe("pending");
  });

  it("expires after REQUEST_TTL_SLOTS with a full refund when it cannot fill", async () => {
    await open();
    A.status = "reduceOnly";
    tickAt(1002n);
    tickAt(1000n + P.requestTtlSlots);
    expect((await engine.account(OWNER)).orders[0]!.state).toBe("pending");
    tickAt(1001n + P.requestTtlSlots);
    const acct = await engine.account(OWNER);
    expect(acct.orders[0]).toMatchObject({ state: "expired", reason: ERROR_COPY.Expired() });
    expect(acct.balance).toBe(solToLamports("10").toString());
  });

  it("rejects bad requests with the user-facing copy", async () => {
    await expect(open({ collateral: solToLamports("0.01") })).rejects.toThrow(ERROR_COPY.BelowMinCollateral("0.05"));
    await expect(open({ leverage: 10n })).rejects.toThrow(ERROR_COPY.LeverageTooHigh("5"));
    await expect(open({ collateral: solToLamports("6") })).rejects.toThrow(ERROR_COPY.AboveMaxCollateral("5"));
    A.status = "reduceOnly";
    await expect(open()).rejects.toThrow(ERROR_COPY.ReduceOnly());
    A.status = "active";
    // spend the balance down, then ask for more than is left
    for (let i = 0; i < 2; i++) await open({ mint: MINT_B, collateral: solToLamports("5"), leverage: 1n });
    await expect(open()).rejects.toThrow(ERROR_COPY.NotEnoughMargin("1"));
    const e = await open({ collateral: solToLamports("0.01") }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PaperError);
  });
});

describe("Test funds: closes and triggers", () => {
  async function openFilled(o: Parameters<typeof open>[0] = {}) {
    await open(o);
    tickAt(1002n);
    const acct = await engine.account(OWNER);
    return acct.positions[0]!;
  }

  it("closes after the delay at the TWAP and pays out per computeClose", async () => {
    const pos = await openFilled();
    const before = BigInt((await engine.account(OWNER)).balance);
    const { orderId } = await engine.requestClose(OWNER, pos.id, undefined, 1002n);
    tickAt(1003n);
    expect((await engine.account(OWNER)).positions).toHaveLength(1);
    tickAt(1004n);
    const acct = await engine.account(OWNER);
    expect(acct.positions).toHaveLength(0);
    expect(acct.orders.find((o) => o.id === orderId)!.state).toBe("filled");
    const expected = computeClose(
      {
        pos: {
          side: "long",
          size: BigInt(pos.size),
          entryPriceX18: BigInt(pos.entryPriceX18),
          collateral: BigInt(pos.collateral),
          initialCollateral: BigInt(pos.initialCollateral),
          entryNotional: BigInt(pos.entryNotional),
          borrowIndexX18: BigInt(pos.borrowIndexX18),
        },
        priceX18: A.oracle!.twap.priceX18,
        depth: A.oracle!.depthSafe,
        borrowIndexNowX18: engine.borrowIndexX18,
      },
      P,
    );
    expect(BigInt(acct.balance)).toBe(before + expected.payout);
    expect(acct.trades[0]).toMatchObject({ action: "close", reason: "You" });
    expect(engine.oiFor(MINT_A).longNotional).toBe(0n);
  });

  it("partially closes with computeDecrease", async () => {
    const pos = await openFilled();
    await engine.requestClose(OWNER, pos.id, E9 / 2n, 1002n);
    tickAt(1004n);
    const acct = await engine.account(OWNER);
    expect(acct.positions).toHaveLength(1);
    expect(BigInt(acct.positions[0]!.size)).toBe(BigInt(pos.size) - BigInt(pos.size) / 2n);
    expect(acct.trades[0]).toMatchObject({ action: "decrease", reason: "You" });
  });

  it("take profit closes at the level (never better than the level)", async () => {
    const pos = await openFilled();
    const tp = pct(p0, 110n);
    await engine.setTriggers(OWNER, pos.id, tp, null);
    await expect(engine.setTriggers(OWNER, pos.id, pct(p0, 90n), null)).rejects.toThrow(/above/);
    tickAt(1002n + P.twapWindowSlots + 5n, { a: pct(p0, 120n) });
    const acct = await engine.account(OWNER);
    expect(acct.positions).toHaveLength(0);
    expect(acct.trades[0]).toMatchObject({ action: "close", reason: "TP" });
    expect(acct.trades[0]!.priceSol).toBeCloseTo(priceX18ToSolPerToken(tp, 6), 12);
    expect(acct.trades[0]!.pnlSol!).toBeGreaterThan(0);
  });

  it("stop loss closes a short when the TWAP rises through the level", async () => {
    const pos = await openFilled({ side: "short" });
    await engine.setTriggers(OWNER, pos.id, null, pct(p0, 103n));
    tickAt(1002n + P.twapWindowSlots + 5n, { a: pct(p0, 105n) });
    const acct = await engine.account(OWNER);
    expect(acct.positions).toHaveLength(0);
    expect(acct.trades[0]).toMatchObject({ action: "close", reason: "SL", side: "short" });
  });

  it("limit order fills when the TWAP crosses the level, at the level", async () => {
    const level = pct(p0, 95n);
    await engine.placeOrder({ owner: OWNER, mint: MINT_A, side: "long", kind: "limit", collateral: solToLamports("1"), leverage: 3n, limitX18: level }, 1000n);
    expect((await engine.account(OWNER)).balance).toBe(solToLamports("9").toString());
    tickAt(1010n);
    expect((await engine.account(OWNER)).positions).toHaveLength(0);
    tickAt(1010n + P.twapWindowSlots, { a: pct(p0, 94n) });
    const acct = await engine.account(OWNER);
    expect(acct.positions).toHaveLength(1);
    expect(acct.positions[0]!.entryPriceX18).toBe(level.toString());
  });

  it("cancels an open limit order with a refund", async () => {
    const { orderId } = await engine.placeOrder(
      { owner: OWNER, mint: MINT_A, side: "short", kind: "limit", collateral: solToLamports("1"), leverage: 3n, limitX18: pct(p0, 150n) },
      1000n,
    );
    await engine.cancel(OWNER, orderId);
    const acct = await engine.account(OWNER);
    expect(acct.balance).toBe(solToLamports("10").toString());
    expect(acct.orders[0]).toMatchObject({ state: "cancelled", reason: null });
  });
});

describe("Test funds: liquidation, profit cap, settling, borrow", () => {
  it("liquidates when equity falls below maintenance", async () => {
    await open();
    tickAt(1002n);
    // ~ -10.9% is the 5x liquidation price; -5% is safe
    tickAt(1002n + P.twapWindowSlots, { a: pct(p0, 95n) });
    expect((await engine.account(OWNER)).positions).toHaveLength(1);
    tickAt(1002n + 2n * P.twapWindowSlots, { a: pct(p0, 85n) });
    const acct = await engine.account(OWNER);
    expect(acct.positions).toHaveLength(0);
    expect(acct.trades[0]).toMatchObject({ action: "liquidation", reason: "Liquidated" });
    expect(acct.balance).toBe(solToLamports("9").toString()); // nothing paid back
    expect(engine.oiFor(MINT_A).longNotional).toBe(0n);
  });

  it("auto-closes at the profit cap (9 x c0)", async () => {
    await engine.placeOrder({ owner: OWNER, mint: MINT_B, side: "long", kind: "market", collateral: solToLamports("1"), leverage: 10n }, 1000n);
    tickAt(1002n);
    const pos = (await engine.account(OWNER)).positions[0]!;
    tickAt(1002n + P.twapWindowSlots, { b: p0 * 2n }); // +100% at 10x = 10 x c0 > cap
    const acct = await engine.account(OWNER);
    expect(acct.positions).toHaveLength(0);
    expect(acct.trades[0]).toMatchObject({ action: "close", reason: "Profit cap" });
    // pnl is capped at 9 x c0; payout = c + 9 - close fee - impact - borrow
    const payout = BigInt(acct.balance) - solToLamports("9");
    expect(payout).toBeLessThanOrEqual(BigInt(pos.collateral) + solToLamports("9"));
    expect(payout).toBeGreaterThan(BigInt(pos.collateral) + solToLamports("8.9"));
  });

  it("Settling closes every position at the TWAP and cancels pending opens", async () => {
    await open();
    await engine.placeOrder({ owner: OWNER2, mint: MINT_A, side: "short", kind: "market", collateral: solToLamports("1"), leverage: 3n }, 1000n);
    tickAt(1002n);
    expect(engine.openPositions).toBe(2);
    await open({ collateral: solToLamports("0.5") }, 1002n);
    A.status = "settling";
    tickAt(1003n);
    const a1 = await engine.account(OWNER);
    const a2 = await engine.account(OWNER2);
    expect(a1.positions).toHaveLength(0);
    expect(a2.positions).toHaveLength(0);
    expect(a1.trades[0]!.reason).toBe("Settled");
    expect(a2.trades[0]!.reason).toBe("Settled");
    expect(a1.orders.find((o) => o.state === "cancelled")!.reason).toBe(ERROR_COPY.Settling());
    expect(engine.oiFor(MINT_A)).toEqual({ longNotional: 0n, shortNotional: 0n });
  });

  it("accrues the borrow index from utilization each second", async () => {
    await open();
    tickAt(1002n);
    const idx0 = engine.borrowIndexX18;
    const pool = engine.pool();
    clock += 3600;
    tickAt(1003n);
    const rate = borrowRateHE9(utilizationE9(pool.locked, pool.equity), P);
    expect(engine.borrowIndexX18).toBe(accrueBorrowIndex(idx0, rate, 3600n));
    expect(engine.borrowIndexX18).toBeGreaterThan(idx0);
  });
});

describe("Test funds: limits, persistence, reset", () => {
  it("enforces the per-side OI cap from depth (3% of depth)", async () => {
    // depth 500 SOL -> side cap 15 SOL; 3 x 5 SOL x 5x = 75 SOL is far beyond it
    await expect(open({ collateral: solToLamports("5") })).rejects.toThrow(/too thin/);
  });

  it("restores positions, pending orders and OI from the store", async () => {
    await open();
    tickAt(1002n);
    await engine.placeOrder({ owner: OWNER, mint: MINT_A, side: "short", kind: "limit", collateral: solToLamports("1"), leverage: 3n, limitX18: pct(p0, 150n) }, 1002n);
    const oi = engine.oiFor(MINT_A);
    const fresh = makeEngine(store);
    await fresh.init();
    expect(fresh.oiFor(MINT_A)).toEqual(oi);
    const acct = await fresh.account(OWNER);
    expect(acct.positions).toHaveLength(1);
    expect(acct.orders.filter((o) => o.state === "pending")).toHaveLength(1);
    expect(acct.balance).toBe(solToLamports("8").toString());
  });

  it("reset wipes the account back to the test balance", async () => {
    await open();
    tickAt(1002n);
    const acct = await engine.reset(OWNER);
    expect(acct).toEqual({ owner: OWNER, balance: solToLamports("10").toString(), positions: [], orders: [], trades: [] });
    expect(engine.oiFor(MINT_A).longNotional).toBe(0n);
    expect(store.positions.size).toBe(0);
  });

  it("unknown owners read as a fresh 10 SOL account without being saved", async () => {
    const acct = await engine.account(OWNER2);
    expect(acct.balance).toBe(solToLamports("10").toString());
    expect(store.accounts.has(OWNER2)).toBe(false);
  });

  it("uses X18 prices consistent with the core helpers", () => {
    expect(p0).toBe((5n * X18) / 100n);
  });
});

describe("Test funds: internal review fixes (same rules as thyris-perps)", () => {
  it("H2: a market long fills at the spot when it is above the lagging TWAP, a short at the TWAP", async () => {
    const up = pct(p0, 102n);
    await open({ slippageE9: 50_000_000n });
    await engine.placeOrder({ owner: OWNER2, mint: MINT_A, side: "short", kind: "market", collateral: solToLamports("1"), leverage: 5n, slippageE9: 50_000_000n }, 1000n);
    tickAt(1001n, { a: up });
    tickAt(1002n, { a: up });
    expect(A.oracle!.twap.priceX18).toBeLessThan(up);
    expect((await engine.account(OWNER)).positions[0]!.entryPriceX18).toBe(up.toString());
    expect((await engine.account(OWNER2)).positions[0]!.entryPriceX18).toBe(A.oracle!.twap.priceX18.toString());
  });

  it("H2: a take profit waits while the spot is under the level, even with the TWAP above it", async () => {
    await open({ tpX18: pct(p0, 110n) });
    tickAt(1002n);
    const top = 1002n + P.twapWindowSlots + 5n;
    A.advance(top, pct(p0, 115n));
    A.advance(top + 1n, pct(p0, 105n));
    B.advance(top + 1n);
    engine.tick(top + 1n, clock);
    expect(A.oracle!.twap.priceX18).toBeGreaterThan(pct(p0, 110n));
    expect((await engine.account(OWNER)).positions).toHaveLength(1);
    tickAt(top + 2n, { a: pct(p0, 115n) });
    const acct = await engine.account(OWNER);
    expect(acct.positions).toHaveLength(0);
    expect(acct.trades[0]).toMatchObject({ action: "close", reason: "TP" });
  });

  it("H1: at MAX_ACTIVE_OI_MARKETS an open on a market without positions is cancelled and refunded", async () => {
    const one = new PaperEngine({
      params: { ...P, maxActiveOiMarkets: 1n },
      markets: { get: (m) => (m === MINT_A ? A : m === MINT_B ? B : undefined) },
      store: new MemoryPaperStore(),
      events: { accountChanged() {}, fill: (_o, orderId, ok, reason) => fills.push({ orderId, ok, reason }) },
      testBalance: solToLamports("10"),
      poolEquity: solToLamports("1000"),
      now: () => clock,
    });
    await one.init();
    engine = one;
    await open();
    const { orderId } = await open({ mint: MINT_B });
    tickAt(1002n);
    const acct = await engine.account(OWNER);
    expect(acct.positions.map((x) => x.mint)).toEqual([MINT_A]);
    expect(acct.orders.find((o) => o.id === orderId)).toMatchObject({ state: "cancelled", reason: ERROR_COPY.MarketsFull() });
    expect(acct.balance).toBe(solToLamports("9").toString());
  });

  it("L2: adding to a position whose PnL at the fill is at the profit cap is refused", async () => {
    await open();
    tickAt(1002n);
    // TWAP PnL just under the 9 SOL cap (5 SOL notional: +179 %), spot over it (+182 %)
    const near = pct(p0, 279n);
    const top = 1002n + P.twapWindowSlots + 5n;
    tickAt(top, { a: near });
    const { orderId } = await open({ slippageE9: 50_000_000n }, top);
    tickAt(top + 1n, { a: pct(p0, 282n) });
    tickAt(top + 2n, { a: pct(p0, 282n) });
    const acct = await engine.account(OWNER);
    expect(acct.positions).toHaveLength(1);
    expect(acct.orders.find((o) => o.id === orderId)).toMatchObject({ state: "cancelled", reason: ERROR_COPY.AtProfitCap() });
  });
});
