import { describe, expect, it } from "vitest";
import { DEFAULT_PARAMS, X18, type PositionState } from "@thyris/core";
import { plan, type PlanOptions } from "../src/plan";
import type { KMarket, KPosition, KTrigger, Snapshot } from "../src/model";
import { actionKey } from "../src/model";

const P = DEFAULT_PARAMS;
const SLOT = 1_000_000n;
const PRICE = 3n * 10n ** 16n; // lamports per raw unit x 1e18
const DEPTH = 500n * 10n ** 9n;

function market(over: Partial<KMarket> = {}, price = PRICE, lastSlot = SLOT - 1n): KMarket {
  const samples = [];
  for (let s = lastSlot - 400n; s <= lastSlot; s += 10n) samples.push({ slot: s, priceX18: price, depth: DEPTH });
  if (samples[samples.length - 1]!.slot !== lastSlot) samples.push({ slot: lastSlot, priceX18: price, depth: DEPTH });
  return {
    address: "MARKET_A",
    mint: "TOKEN_A",
    status: "active",
    adminReduceOnly: false,
    lMax: 5n,
    samples,
    history: [],
    poolValid: true,
    poolChangedSlot: 0n,
    oiLong: 0n,
    oiShort: 0n,
    ...over,
  };
}

function longPos(entry = PRICE, collateral = 200_000_000n): PositionState {
  const notional = 1_000_000_000n;
  return {
    side: "long",
    size: (notional * X18) / entry,
    entryPriceX18: entry,
    collateral,
    initialCollateral: collateral,
    entryNotional: notional,
    borrowIndexX18: 0n,
  };
}

function snap(over: Partial<Snapshot> = {}): Snapshot {
  return {
    slot: SLOT,
    nowSecs: 1_800_000_000n,
    pool: { equity: 1000n * 10n ** 9n, locked: 0n, borrowIndexX18: 0n, lastAccrualSecs: 1_800_000_000n, pauseOpens: false, pauseAll: false },
    markets: [market()],
    requests: [],
    triggers: [],
    positions: [],
    candidates: [],
    keeperBalance: 10n ** 9n,
    ...over,
  };
}

const opts = (over: Partial<PlanOptions> = {}): PlanOptions => ({
  crankMinSlots: 10n,
  lastCrankSent: new Map(),
  listMarkets: false,
  maxMarkets: 60,
  maxListingsPerTick: 1,
  ...over,
});

describe("requests", () => {
  it("waits MIN_DELAY, fills inside TTL, cancels after TTL", () => {
    const req = (created: bigint) => ({ address: "REQ", market: "MARKET_A", kind: "open" as const, side: "long" as const, createdSlot: created });
    expect(plan(snap({ requests: [req(SLOT - 1n)] }), P, opts()).filter((a) => a.kind === "fulfill")).toHaveLength(0);
    const fill = plan(snap({ requests: [req(SLOT - P.minDelaySlots)] }), P, opts());
    expect(fill[0]).toMatchObject({ kind: "fulfill", request: "REQ", withCrank: false });
    const atTtl = plan(snap({ requests: [req(SLOT - P.requestTtlSlots)] }), P, opts());
    expect(atTtl[0]?.kind).toBe("fulfill");
    const late = plan(snap({ requests: [req(SLOT - P.requestTtlSlots - 1n)] }), P, opts());
    expect(late[0]).toMatchObject({ kind: "cancelExpired", request: "REQ" });
  });

  it("cranks inside the fill when an open would read a stale price", () => {
    const m = market({}, PRICE, SLOT - P.staleSlots - 1n);
    const a = plan(snap({ markets: [m], requests: [{ address: "REQ", market: "MARKET_A", kind: "open", side: "short", createdSlot: SLOT - 5n }] }), P, opts());
    expect(a.find((x) => x.kind === "fulfill")).toMatchObject({ withCrank: true });
    expect(a.some((x) => x.kind === "crank")).toBe(false); // folded into the fill
  });

  it("closes only crank first when the pool moved", () => {
    const req = { address: "REQ", market: "MARKET_A", kind: "close" as const, side: "long" as const, createdSlot: SLOT - 5n };
    const still = plan(snap({ markets: [market({}, PRICE, SLOT - P.staleSlots - 1n)], requests: [req] }), P, opts());
    expect(still.find((x) => x.kind === "fulfill")).toMatchObject({ withCrank: false });
    const moved = plan(snap({ markets: [market({ poolChangedSlot: SLOT })], requests: [req] }), P, opts());
    expect(moved.find((x) => x.kind === "fulfill")).toMatchObject({ withCrank: true });
  });
});

describe("positions", () => {
  const pos = (state: PositionState): KPosition => ({ address: "POS", market: "MARKET_A", state });

  it("leaves a healthy position alone", () => {
    expect(plan(snap({ positions: [pos(longPos())] }), P, opts()).filter((a) => a.kind !== "crank")).toEqual([]);
  });

  it("liquidates a 5x long after a 12% drop, with the reward estimate", () => {
    const a = plan(snap({ markets: [market({}, (PRICE * 88n) / 100n)], positions: [pos(longPos())] }), P, opts());
    expect(a[0]).toMatchObject({ kind: "liquidate", position: "POS" });
    const liq = a[0] as Extract<(typeof a)[number], { kind: "liquidate" }>;
    expect(liq.estReward).toBeGreaterThan(0n);
    expect(liq.estBadDebt).toBe(0n);
  });

  it("flags bad debt when the drop eats the whole collateral", () => {
    const a = plan(snap({ markets: [market({}, (PRICE * 50n) / 100n)], positions: [pos(longPos())] }), P, opts());
    const liq = a.find((x) => x.kind === "liquidate") as Extract<(typeof a)[number], { kind: "liquidate" }>;
    expect(liq.estBadDebt).toBeGreaterThan(0n);
  });

  it("closes at the profit cap (9x the deposit)", () => {
    const a = plan(snap({ markets: [market({}, PRICE * 3n)], positions: [pos(longPos(PRICE, 200_000_000n))] }), P, opts());
    expect(a.find((x) => x.kind === "profitCap")).toMatchObject({ position: "POS" });
  });

  it("settles every position of a Settling market and skips its triggers", () => {
    const a = plan(
      snap({
        markets: [market({ status: "settling", oiLong: 1n })],
        positions: [pos(longPos())],
        triggers: [{ address: "TP", market: "MARKET_A", kind: "takeProfit", side: "long", levelX18: PRICE / 2n, position: "POS" }],
      }),
      P,
      opts(),
    );
    expect(a.map((x) => x.kind)).toContain("settle");
    expect(a.some((x) => x.kind === "trigger")).toBe(false);
  });

  it("liquidation goes before fills and cranks", () => {
    const a = plan(
      snap({
        markets: [market({ poolChangedSlot: SLOT }, (PRICE * 80n) / 100n)],
        positions: [pos(longPos())],
        requests: [{ address: "REQ", market: "MARKET_A", kind: "open", side: "long", createdSlot: SLOT - 3n }],
      }),
      P,
      opts(),
    );
    expect(a[0]?.kind).toBe("liquidate");
  });
});

describe("triggers", () => {
  it("fires TP and SL on the TWAP side, limit opens only on active markets", () => {
    const tp = { address: "TP", market: "MARKET_A", kind: "takeProfit" as const, side: "long" as const, levelX18: PRICE - 1n, position: "POS" };
    const sl = { address: "SL", market: "MARKET_A", kind: "stopLoss" as const, side: "long" as const, levelX18: PRICE - 1n, position: "POS" };
    const positions = [{ address: "POS", market: "MARKET_A", state: longPos() }];
    const a = plan(snap({ triggers: [tp, sl], positions }), P, opts());
    expect(a.filter((x) => x.kind === "trigger").map((x) => actionKey(x))).toEqual(["trg:TP"]);

    const lim = { address: "LIM", market: "MARKET_A", kind: "limitOpen" as const, side: "long" as const, levelX18: PRICE + 1n };
    expect(plan(snap({ triggers: [lim] }), P, opts()).some((x) => x.kind === "trigger")).toBe(true);
    expect(plan(snap({ triggers: [lim], markets: [market({ status: "reduceOnly", adminReduceOnly: true })] }), P, opts()).some((x) => x.kind === "trigger")).toBe(false);
    const paused = snap({ triggers: [lim] });
    paused.pool.pauseOpens = true;
    expect(plan(paused, P, opts()).some((x) => x.kind === "trigger")).toBe(false);
  });

  it("takes profit only when the live spot is at the level too, never in the slot TP/SL were set (H2)", () => {
    const positions = [{ address: "POS", market: "MARKET_A", state: longPos() }];
    const tp: KTrigger = { address: "TP", market: "MARKET_A", kind: "takeProfit", side: "long", levelX18: PRICE - 1n, position: "POS" };
    const fires = (m: KMarket, t: KTrigger = tp) => plan(snap({ triggers: [t], positions, markets: [m] }), P, opts()).some((x) => x.kind === "trigger");
    // TWAP above the level, live spot fell under it: the program would answer NothingToClose
    expect(fires(market({ spotX18: PRICE - 10n }))).toBe(false);
    expect(fires(market({ spotX18: PRICE }))).toBe(true);
    // set in this slot: auto_close refuses (TriggerJustSet); next slot it may go
    expect(fires(market({ spotX18: PRICE }), { ...tp, setSlot: SLOT })).toBe(false);
    expect(fires(market({ spotX18: PRICE }), { ...tp, setSlot: SLOT - 1n })).toBe(true);
    // a stop loss ignores a one-slot spot dip: it fires on the TWAP
    const sl = { address: "SL", market: "MARKET_A", kind: "stopLoss" as const, side: "long" as const, levelX18: PRICE - 1n, position: "POS" };
    expect(fires(market({ spotX18: PRICE / 2n }), sl)).toBe(false);
  });

  it("drops a TP/SL whose position is gone", () => {
    const tp = { address: "TP", market: "MARKET_A", kind: "takeProfit" as const, side: "long" as const, levelX18: 1n, position: "GONE" };
    expect(plan(snap({ triggers: [tp] }), P, opts()).some((x) => x.kind === "trigger")).toBe(false);
  });
});

describe("status", () => {
  it("moves to ReduceOnly when liquidity falls under 60 SOL and back to Active only at 120 SOL", () => {
    const thin = market();
    thin.samples = thin.samples.map((s) => ({ ...s, depth: 50n * 10n ** 9n }));
    expect(plan(snap({ markets: [thin] }), P, opts())[0]).toMatchObject({ kind: "updateStatus", to: "reduceOnly", reason: "lowLiquidity" });

    const mid = market({ status: "reduceOnly" });
    mid.samples = mid.samples.map((s) => ({ ...s, depth: 100n * 10n ** 9n }));
    expect(plan(snap({ markets: [mid] }), P, opts()).some((x) => x.kind === "updateStatus")).toBe(false);
    expect(plan(snap({ markets: [market({ status: "reduceOnly" })] }), P, opts())[0]).toMatchObject({ to: "active", reason: "recovered" });
  });

  it("a one-sample depth dip goes ReduceOnly, not Settling (L5: collapse reads TWAP depth)", () => {
    const dip = market({ history: [{ slot: SLOT - 100n, priceX18: PRICE, depth: DEPTH }] });
    dip.samples[dip.samples.length - 1] = { ...dip.samples[dip.samples.length - 1]!, depth: 10n * 10n ** 9n };
    expect(plan(snap({ markets: [dip] }), P, opts())[0]).toMatchObject({ kind: "updateStatus", to: "reduceOnly", reason: "lowLiquidity" });
  });

  it("goes to Settling when the pool is no longer valid, even without history", () => {
    const a = plan(snap({ markets: [market({ poolValid: false, samples: [] })] }), P, opts());
    expect(a[0]).toMatchObject({ kind: "updateStatus", to: "settling", reason: "poolInvalid" });
  });

  it("delists a Settling market once open interest is zero", () => {
    expect(plan(snap({ markets: [market({ status: "settling" })] }), P, opts())[0]).toMatchObject({ to: "delisted" });
  });
});

describe("cranks", () => {
  it("cranks a moved pool, respecting the min spacing", () => {
    const moved = market({ poolChangedSlot: SLOT }, PRICE, SLOT - 20n);
    expect(plan(snap({ markets: [moved] }), P, opts()).map((a) => a.kind)).toEqual(["crank"]);
    expect(plan(snap({ markets: [market({ poolChangedSlot: SLOT }, PRICE, SLOT - 5n)] }), P, opts())).toEqual([]);
    expect(plan(snap({ markets: [moved] }), P, opts({ lastCrankSent: new Map([["MARKET_A", SLOT - 3n]]) }))).toEqual([]);
  });

  it("does not crank an idle market until the heartbeat before the 5-minute staleness", () => {
    expect(plan(snap({ markets: [market({}, PRICE, SLOT - 500n)] }), P, opts())).toEqual([]);
    const old = market({}, PRICE, SLOT - (P.reduceOnlyStaleSlots - 200n));
    expect(plan(snap({ markets: [old] }), P, opts()).map((a) => a.kind)).toEqual(["crank"]);
  });

  it("seeds an empty buffer", () => {
    expect(plan(snap({ markets: [market({ samples: [] })] }), P, opts()).map((a) => a.kind)).toEqual(["crank"]);
  });
});

describe("listing", () => {
  const cand = (over = {}) => ({
    mint: "TOKEN_B",
    pool: "POOL_B",
    quoteIsWsol: true,
    depth: 200n * 10n ** 9n,
    migratedAtSecs: 1_800_000_000 - 3600,
    volume1hLamports: 10n ** 9n,
    ...over,
  });

  it("lists a candidate that meets §3.8, one per tick, and never twice", () => {
    const o = opts({ listMarkets: true });
    expect(plan(snap({ candidates: [cand()] }), P, o)).toEqual([{ kind: "list", mint: "TOKEN_B", pool: "POOL_B" }]);
    expect(plan(snap({ candidates: [cand({ mint: "TOKEN_A" })] }), P, o)).toEqual([]);
    expect(plan(snap({ candidates: [cand(), cand({ mint: "TOKEN_C" })] }), P, o).filter((a) => a.kind === "list")).toHaveLength(1);
    expect(plan(snap({ candidates: [cand()] }), P, opts())).toEqual([]);
  });

  it("skips thin, fresh, quiet or non-WSOL pools and stops at the market cap", () => {
    const o = opts({ listMarkets: true });
    expect(plan(snap({ candidates: [cand({ depth: 119n * 10n ** 9n })] }), P, o)).toEqual([]);
    expect(plan(snap({ candidates: [cand({ migratedAtSecs: 1_800_000_000 - 600 })] }), P, o)).toEqual([]);
    expect(plan(snap({ candidates: [cand({ volume1hLamports: 0n })] }), P, o)).toEqual([]);
    expect(plan(snap({ candidates: [cand({ quoteIsWsol: false })] }), P, o)).toEqual([]);
    expect(plan(snap({ candidates: [cand()] }), P, opts({ listMarkets: true, maxMarkets: 1 }))).toEqual([]);
  });
});

describe("pools crank_price would refuse", () => {
  it("never cranks an unknown pool layout, but still cranks a moved pool", () => {
    const moved = market({ poolChangedSlot: SLOT }, PRICE, SLOT - 20n);
    expect(plan(snap({ markets: [moved] }), P, opts()).filter((a) => a.kind === "crank")).toHaveLength(1);
    const unclear = market({ poolChangedSlot: SLOT, crankable: false, adminReduceOnly: true }, PRICE, SLOT - 20n);
    const acts = plan(snap({ markets: [unclear] }), P, opts());
    expect(acts.filter((a) => a.kind === "crank")).toHaveLength(0);
    expect(acts.find((a) => a.kind === "updateStatus")).toMatchObject({ to: "reduceOnly" });
  });
});

describe("opens that fulfill would refuse", () => {
  const req = (kind: "open" | "close") => ({ address: `REQ_${kind}`, market: "MARKET_A", kind, side: "long" as const, createdSlot: SLOT - 5n });
  const fills = (s: Snapshot) => plan(s, P, opts()).filter((a) => a.kind === "fulfill").map((a) => (a as { request: string }).request);

  it("waits on ReduceOnly markets and paused opens, still fills closes, cancels after the TTL", () => {
    const both = [req("open"), req("close")];
    expect(fills(snap({ requests: both }))).toEqual(["REQ_open", "REQ_close"]);
    expect(fills(snap({ requests: both, markets: [market({ status: "reduceOnly", adminReduceOnly: true })] }))).toEqual(["REQ_close"]);
    const paused = snap({ requests: both });
    paused.pool.pauseOpens = true;
    expect(fills(paused)).toEqual(["REQ_close"]);
    const late = { ...req("open"), createdSlot: SLOT - P.requestTtlSlots - 1n };
    expect(plan(snap({ requests: [late], markets: [market({ status: "reduceOnly", adminReduceOnly: true })] }), P, opts())[0]).toMatchObject({ kind: "cancelExpired" });
  });
});
