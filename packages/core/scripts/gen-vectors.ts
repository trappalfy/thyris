/**
 * Generates shared test vectors in packages/core/vectors/*.json.
 * The Rust crate `crates/thyris-math` replays every case and must produce identical integers.
 * Deterministic: a fixed-seed PRNG, so regenerating gives the same files.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PARAMS as P,
  E9,
  PARAM_BOUNDS,
  PriceBuffer,
  accrueBorrowIndex,
  borrowRateHE9,
  checkOpenLimits,
  computeClose,
  computeLiquidation,
  computeOpen,
  equity,
  fillPriceX18,
  impactRateE9,
  liquidationPriceX18,
  maxLeverage,
  mmrE9,
  nextMarketStatus,
  paramsToJson,
  spotPriceX18,
  solToLamports,
  triggerFill,
  triggerFillPrice,
  twap,
  utilizationE9,
  type MarketStatus,
  type PositionState,
  type Side,
  type TriggerKind,
} from "../src/index";

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "vectors");
mkdirSync(out, { recursive: true });

// xorshift64* deterministic PRNG
let state = 0x9e3779b97f4a7c15n;
function rnd(): bigint {
  state ^= state >> 12n;
  state ^= (state << 25n) & 0xffffffffffffffffn;
  state ^= state >> 27n;
  state &= 0xffffffffffffffffn;
  return (state * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn;
}
const range = (lo: bigint, hi: bigint) => lo + (rnd() % (hi - lo + 1n));
const pick = <T>(xs: readonly T[]): T => xs[Number(rnd() % BigInt(xs.length))]!;

const S = (v: bigint) => v.toString();
const write = (name: string, cases: unknown[]) => {
  writeFileSync(join(out, `${name}.json`), JSON.stringify({ params: paramsToJson(P), cases }, null, 1) + "\n");
  console.log(`${name}: ${cases.length} cases`);
};

// realistic ranges: price per raw unit 1e-6..10 lamports -> X18 1e12..1e19; depth 60..20000 SOL
const randPrice = () => range(10n ** 12n, 10n ** 19n);
const randDepth = () => range(solToLamports(60), solToLamports(20000));
const randCollateral = () => range(P.minCollateralLamports, P.maxCollateralLamports);

// ---------------------------------------------------------------- open / close / liquidation
{
  const cases: unknown[] = [];
  // the brief example first
  const brief = { side: "long" as Side, collateral: solToLamports(1), leverage: 5n, priceX18: 5n * 10n ** 16n, depth: solToLamports(500) };
  const all = [brief];
  for (let i = 0; i < 300; i++) {
    const depth = randDepth();
    const lMax = maxLeverage(depth, P) || 3n;
    all.push({ side: pick(["long", "short"] as const), collateral: randCollateral(), leverage: range(1n, lMax), priceX18: randPrice(), depth });
  }
  for (const o of all) {
    const r = computeOpen(o, P);
    const lMax = maxLeverage(o.depth, P) || 3n;
    const pos: PositionState = {
      side: o.side,
      size: r.size,
      entryPriceX18: o.priceX18,
      collateral: r.collateral,
      initialCollateral: o.collateral,
      entryNotional: r.entryNotional,
      borrowIndexX18: range(0n, 10n ** 16n),
    };
    // exit price between -60% and +300%
    const exitPrice = (o.priceX18 * range(400n, 4000n)) / 1000n;
    const elapsed = range(0n, 72n * 3600n);
    const rate = borrowRateHE9(range(0n, E9), P);
    const idxNow = accrueBorrowIndex(pos.borrowIndexX18, rate, elapsed);
    const exitDepth = (o.depth * range(300n, 1500n)) / 1000n;
    const close = computeClose({ pos, priceX18: exitPrice, depth: exitDepth, borrowIndexNowX18: idxNow }, P);
    const liq = computeLiquidation({ pos, priceX18: exitPrice, depth: exitDepth, borrowIndexNowX18: idxNow }, P);
    const eq = equity(pos, exitPrice, idxNow, lMax, P);
    cases.push({
      input: { side: o.side, collateral: S(o.collateral), leverage: S(o.leverage), priceX18: S(o.priceX18), depth: S(o.depth) },
      open: {
        notional: S(r.notional),
        size: S(r.size),
        openFee: S(r.openFee),
        impactFee: S(r.impactFee),
        collateral: S(r.collateral),
        entryNotional: S(r.entryNotional),
      },
      lMax: S(lMax),
      mmrE9: S(mmrE9(lMax)),
      liqPriceX18: S(liquidationPriceX18(pos, lMax, P)),
      exit: {
        priceX18: S(exitPrice),
        depth: S(exitDepth),
        entryIndexX18: S(pos.borrowIndexX18),
        rateHE9: S(rate),
        elapsedSecs: S(elapsed),
        indexNowX18: S(idxNow),
      },
      equity: {
        pnl: S(eq.pnl),
        borrow: S(eq.borrow),
        closeFeeEst: S(eq.closeFeeEst),
        equity: S(eq.equity),
        maintenance: S(eq.maintenance),
        liquidatable: eq.liquidatable,
        profitCapHit: eq.profitCapHit,
      },
      close: {
        pnl: S(close.pnl),
        exitNotional: S(close.exitNotional),
        closeFee: S(close.closeFee),
        impactFee: S(close.impactFee),
        borrow: S(close.borrow),
        payout: S(close.payout),
        poolDelta: S(close.poolDelta),
        fees: S(close.fees),
        badDebt: S(close.badDebt),
      },
      liquidation: {
        reward: S(liq.reward),
        remainder: S(liq.remainder),
        poolDelta: S(liq.poolDelta),
        fees: S(liq.fees),
        badDebt: S(liq.badDebt),
      },
    });
  }
  write("positions", cases);
}

// ---------------------------------------------------------------- impact, utilization, borrow
{
  const cases: unknown[] = [];
  for (let i = 0; i < 200; i++) {
    const notional = range(1n, solToLamports(100));
    const depth = range(0n, solToLamports(50000));
    const locked = range(0n, solToLamports(1000));
    const pool = range(0n, solToLamports(2000));
    const u = utilizationE9(locked, pool);
    cases.push({
      notional: S(notional),
      depth: S(depth),
      impactRateE9: S(impactRateE9(notional, depth, P)),
      locked: S(locked),
      pool: S(pool),
      utilizationE9: S(u),
      borrowRateHE9: S(borrowRateHE9(u, P)),
    });
  }
  write("rates", cases);
}

// ---------------------------------------------------------------- spot + TWAP
{
  const cases: unknown[] = [];
  for (let i = 0; i < 60; i++) {
    const buf = new PriceBuffer();
    let slot = range(1_000_000n, 500_000_000n);
    const n = Number(range(1n, 160n));
    const samples: { slot: string; quote: string; base: string; priceX18: string; depth: string }[] = [];
    let quote = randDepth();
    let base = range(10n ** 13n, 10n ** 15n);
    for (let k = 0; k < n; k++) {
      slot += range(1n, 4n);
      quote = (quote * range(970n, 1030n)) / 1000n;
      base = (base * range(970n, 1030n)) / 1000n;
      const priceX18 = spotPriceX18(quote, base);
      buf.push({ slot, priceX18, depth: quote });
      samples.push({ slot: S(slot), quote: S(quote), base: S(base), priceX18: S(priceX18), depth: S(quote) });
    }
    const slotNow = slot + range(0n, 30n);
    const t = twap(buf, slotNow, P.twapWindowSlots);
    cases.push({
      window: S(P.twapWindowSlots),
      slotNow: S(slotNow),
      samples,
      twap: t ? { priceX18: S(t.priceX18), depth: S(t.depth) } : null,
    });
  }
  write("twap", cases);
}

// ---------------------------------------------------------------- limits
{
  const cases: unknown[] = [];
  for (let i = 0; i < 200; i++) {
    const depthSafe = randDepth();
    const lMax = maxLeverage(depthSafe, P);
    const input = {
      side: pick(["long", "short"] as const),
      collateral: range(solToLamports("0.01"), solToLamports(6)),
      leverage: range(1n, 10n),
      lMax,
      depthSafe,
      poolEquity: range(0n, solToLamports(3000)),
      oi: { longNotional: range(0n, solToLamports(100)), shortNotional: range(0n, solToLamports(100)) },
      poolAbsNetExposure: 0n,
    };
    input.poolAbsNetExposure =
      (input.oi.longNotional > input.oi.shortNotional ? input.oi.longNotional - input.oi.shortNotional : input.oi.shortNotional - input.oi.longNotional) +
      range(0n, solToLamports(500));
    const r = checkOpenLimits(input, P);
    cases.push({
      input: {
        side: input.side,
        collateral: S(input.collateral),
        leverage: S(input.leverage),
        lMax: S(input.lMax),
        depthSafe: S(input.depthSafe),
        poolEquity: S(input.poolEquity),
        longNotional: S(input.oi.longNotional),
        shortNotional: S(input.oi.shortNotional),
        poolAbsNetExposure: S(input.poolAbsNetExposure),
      },
      ok: r.ok,
      error: r.error ?? null,
      maxNotional: S(r.maxNotional),
      maxCollateral: S(r.maxCollateral),
    });
  }
  write("limits", cases);
}

// ---------------------------------------------------------------- triggers
{
  const cases: unknown[] = [];
  const kinds: TriggerKind[] = ["limitOpen", "takeProfit", "stopLoss"];
  for (let i = 0; i < 60; i++) {
    const side = pick(["long", "short"] as const);
    const kind = pick(kinds);
    const twapX18 = randPrice();
    const level = (twapX18 * range(900n, 1100n)) / 1000n;
    // spot within +-5% of the TWAP, or none (stale / unreadable pool)
    const spotX18 = range(0n, 4n) === 0n ? undefined : (twapX18 * range(950n, 1050n)) / 1000n;
    const isOpen = range(0n, 1n) === 0n;
    const fired = triggerFill(side, kind, spotX18, twapX18, level);
    cases.push({
      side,
      kind,
      twapX18: S(twapX18),
      levelX18: S(level),
      fill: S(triggerFillPrice(side, kind, twapX18, level)),
      spotX18: spotX18 === undefined ? null : S(spotX18),
      isOpen,
      marketFill: S(fillPriceX18(side, isOpen, spotX18, twapX18)),
      triggerFill: fired === undefined ? null : S(fired),
    });
  }
  write("triggers", cases);
}

// ---------------------------------------------------------------- status
{
  const cases: unknown[] = [];
  const statuses: MarketStatus[] = ["active", "reduceOnly", "settling", "delisted"];
  for (let i = 0; i < 200; i++) {
    const slotNow = range(10_000n, 1_000_000n);
    const priceX18 = randPrice();
    const depthSafe = range(solToLamports(10), solToLamports(3000));
    // TWAP depth is at least min(spot, twap); sometimes far above it (a one-sample liquidity dip)
    const twapDepth = range(0n, 2n) === 0n ? depthSafe : (depthSafe * range(1000n, 4000n)) / 1000n;
    const history = Array.from({ length: Number(range(0n, 16n)) }, () => ({
      slot: slotNow - range(0n, 1200n),
      priceX18: (priceX18 * range(500n, 5000n)) / 1000n,
      depth: (depthSafe * range(500n, 4000n)) / 1000n,
    }));
    const input = {
      status: pick(statuses),
      adminReduceOnly: range(0n, 9n) === 0n,
      slotNow,
      lastSampleSlot: slotNow - range(0n, 1000n),
      priceX18,
      depthSafe,
      twapDepth,
      history,
      poolValid: range(0n, 19n) !== 0n,
      oiLong: range(0n, 2n) === 0n ? 0n : range(1n, solToLamports(10)),
      oiShort: range(0n, 2n) === 0n ? 0n : range(1n, solToLamports(10)),
    };
    const r = nextMarketStatus(input, P);
    cases.push({
      input: {
        ...input,
        slotNow: S(slotNow),
        lastSampleSlot: S(input.lastSampleSlot),
        priceX18: S(priceX18),
        depthSafe: S(depthSafe),
        twapDepth: S(twapDepth),
        oiLong: S(input.oiLong),
        oiShort: S(input.oiShort),
        history: history.map((h) => ({ slot: S(h.slot), priceX18: S(h.priceX18), depth: S(h.depth) })),
      },
      status: r.status,
      reason: r.reason,
    });
  }
  write("status", cases);
}

// ---------------------------------------------------------------- parameter bounds (Params::MIN / MAX)
{
  const keys = Object.keys(PARAM_BOUNDS) as (keyof typeof PARAM_BOUNDS)[];
  const side = (f: "min" | "max") => Object.fromEntries(keys.map((k) => [k, S(PARAM_BOUNDS[k][f])]));
  write("bounds", [{ min: side("min"), max: side("max") }]);
}
