/**
 * Extra parity vectors for the functions the programs use that packages/core/vectors does not cover:
 * computeIncrease, computeDecrease, readOracle, pumpswapReserves, acceptablePrice.
 * Reads packages/core (unchanged); writes crates/thyris-math/tests/extra-vectors.json.
 * Run: cd packages/core && npx tsx ../../crates/thyris-math/scripts/gen-extra-vectors.ts
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PARAMS as P,
  E9,
  PriceBuffer,
  accrueBorrowIndex,
  acceptablePrice,
  borrowRateHE9,
  computeDecrease,
  computeIncrease,
  computeOpen,
  maxLeverage,
  pumpswapReserves,
  readOracle,
  solToLamports,
  type PositionState,
  type Side,
} from "../../../packages/core/src/index";

let state = 0x243f6a8885a308d3n;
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
const posJ = (p: PositionState) => ({
  side: p.side,
  size: S(p.size),
  entryPriceX18: S(p.entryPriceX18),
  collateral: S(p.collateral),
  initialCollateral: S(p.initialCollateral),
  entryNotional: S(p.entryNotional),
  borrowIndexX18: S(p.borrowIndexX18),
});
const randPrice = () => range(10n ** 12n, 10n ** 19n);
const randDepth = () => range(solToLamports(60), solToLamports(20000));
const randCollateral = () => range(P.minCollateralLamports, P.maxCollateralLamports);

function randPos(): { pos: PositionState; depth: bigint } {
  const depth = randDepth();
  const lMax = maxLeverage(depth, P) || 3n;
  const side = pick(["long", "short"] as const) as Side;
  const collateral = randCollateral();
  const priceX18 = randPrice();
  const o = computeOpen({ side, collateral, leverage: range(1n, lMax), priceX18, depth }, P);
  return {
    depth,
    pos: { side, size: o.size, entryPriceX18: priceX18, collateral: o.collateral, initialCollateral: collateral, entryNotional: o.entryNotional, borrowIndexX18: range(0n, 10n ** 16n) },
  };
}

const increases: unknown[] = [];
for (let i = 0; i < 150; i++) {
  const { pos, depth } = randPos();
  const lMax = maxLeverage(depth, P) || 3n;
  const add = { collateral: randCollateral(), leverage: range(1n, lMax), priceX18: (pos.entryPriceX18 * range(500n, 2000n)) / 1000n, depth };
  const idx = accrueBorrowIndex(pos.borrowIndexX18, borrowRateHE9(range(0n, E9), P), range(0n, 48n * 3600n));
  try {
    const r = computeIncrease(pos, add, idx, P);
    increases.push({
      pos: posJ(pos),
      add: { collateral: S(add.collateral), leverage: S(add.leverage), priceX18: S(add.priceX18), depth: S(add.depth) },
      indexNowX18: S(idx),
      ok: true,
      openFee: S(r.openFee),
      impactFee: S(r.impactFee),
      borrowSettled: S(r.borrowSettled),
      next: posJ(r.next),
    });
  } catch {
    increases.push({ pos: posJ(pos), add: { collateral: S(add.collateral), leverage: S(add.leverage), priceX18: S(add.priceX18), depth: S(add.depth) }, indexNowX18: S(idx), ok: false });
  }
}

const decreases: unknown[] = [];
for (let i = 0; i < 150; i++) {
  const { pos, depth } = randPos();
  const fraction = pick([E9, E9 / 2n, E9 / 4n, range(1n, E9)]);
  const price = (pos.entryPriceX18 * range(400n, 4000n)) / 1000n;
  const idx = accrueBorrowIndex(pos.borrowIndexX18, borrowRateHE9(range(0n, E9), P), range(0n, 48n * 3600n));
  const r = computeDecrease(pos, fraction, price, depth, idx, P);
  decreases.push({
    pos: posJ(pos),
    fractionE9: S(fraction),
    priceX18: S(price),
    depth: S(depth),
    indexNowX18: S(idx),
    slice: { payout: S(r.slice.payout), poolDelta: S(r.slice.poolDelta), fees: S(r.slice.fees), badDebt: S(r.slice.badDebt), pnl: S(r.slice.pnl) },
    next: r.next ? posJ(r.next) : null,
  });
}

const oracles: unknown[] = [];
for (let i = 0; i < 60; i++) {
  const buf = new PriceBuffer();
  let slot = range(1_000_000n, 500_000_000n);
  const n = Number(range(1n, 300n));
  const samples: { slot: string; priceX18: string; depth: string }[] = [];
  let price = randPrice();
  let depth = randDepth();
  for (let k = 0; k < n; k++) {
    slot += range(1n, 3n);
    price = (price * range(950n, 1050n)) / 1000n;
    depth = (depth * range(980n, 1020n)) / 1000n;
    buf.push({ slot, priceX18: price, depth });
    samples.push({ slot: S(slot), priceX18: S(price), depth: S(depth) });
  }
  const slotNow = slot + range(0n, 80n);
  const r = readOracle(buf, slotNow, P);
  oracles.push({
    slotNow: S(slotNow),
    samples,
    read: r ? { twapX18: S(r.twap.priceX18), twapDepth: S(r.twap.depth), depthSafe: S(r.depthSafe), stale: r.stale, deviation: r.openIssues.includes("Deviation") } : null,
  });
}

const reserves: unknown[] = [];
for (let i = 0; i < 80; i++) {
  const quoteVault = range(0n, solToLamports(20000));
  const vqr = range(0n, solToLamports(40)) - solToLamports(20);
  const pf = range(0n, solToLamports(2));
  const cf = range(0n, solToLamports(2));
  const baseVault = range(10n ** 9n, 10n ** 15n);
  try {
    const r = pumpswapReserves({ quoteVault, baseVault, virtualQuoteReserves: vqr, protocolFees: pf, creatorFees: cf });
    reserves.push({ quoteVault: S(quoteVault), baseVault: S(baseVault), vqr: S(vqr), pf: S(pf), cf: S(cf), ok: true, qEff: S(r.qEff), depth: S(r.depth), priceX18: S(r.priceX18) });
  } catch {
    reserves.push({ quoteVault: S(quoteVault), baseVault: S(baseVault), vqr: S(vqr), pf: S(pf), cf: S(cf), ok: false });
  }
}

const acceptable: unknown[] = [];
for (let i = 0; i < 40; i++) {
  const side = pick(["long", "short"] as const) as Side;
  const isOpen = pick([true, false]);
  const ref = randPrice();
  const slip = range(0n, E9 / 10n);
  acceptable.push({ side, isOpen, refX18: S(ref), slippageE9: S(slip), out: S(acceptablePrice(side, isOpen, ref, slip)) });
}

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "tests", "extra-vectors.json");
writeFileSync(out, JSON.stringify({ generator: "crates/thyris-math/scripts/gen-extra-vectors.ts (packages/core)", increases, decreases, oracles, reserves, acceptable }, null, 1) + "\n");
console.log(`increases ${increases.length}, decreases ${decreases.length}, oracles ${oracles.length}, reserves ${reserves.length}, acceptable ${acceptable.length}`);
