/**
 * B. Cost of holding the PumpSwap price +d for the full TWAP window vs the attacker's profit on Thyris.
 *
 * Attack: open longs at the clean TWAP (no deviation, so MAX_DEV does not block), buy on PumpSwap to push
 * spot +d, hold it for the TWAP window, close on Thyris at the lifted TWAP (closes ignore MAX_DEV), dump.
 *
 * PumpSwap leg (constant product on Q_eff, price ~ Q_eff^2):
 *   net SOL into the curve to lift price by d:  X = Q_eff * (sqrt(1+d) - 1)
 *   round-trip fee cost with no other traders:  2 * f * X       (f = live fee tier for the market cap)
 *   counter-flow: every SOL of net selling by others during the hold must be bought back at the premium;
 *   after the unwind the attacker loses about F * (d/(1+d) + 2f) on F SOL of absorbed selling.
 * Thyris leg: exact @thyris/core open/close math (fees, impact, positions of <= MAX_COLLATERAL_SOL each).
 * Break-even absorbed flow F* = (Thyris profit - 2 f X) / (d/(1+d) + 2f).
 */
import { DEFAULT_PARAMS, type ProtocolParams, computeClose, computeOpen, maxLeverage, solToLamports } from "@thyris/core";
import { type PoolData, type Universe, fx, loadFeeTiers, mdTable, pct, pumpFeeBps, quantile } from "./lib/data";

const BOOST = 17.58;
const TIER_Q = [60, 120, 400, 1500, 5000];
const PX = 100_000_000_000_000n; // arbitrary entry price X18 (1e-7 SOL/token at 6 decimals); results are price-free

/**
 * Exact Thyris P&L (SOL) for opening `notionalSol` of longs at p and closing at p*(1+d), or (side "short")
 * opening shorts at p and closing at p/(1+d), i.e. riding the unwind of the same push.
 */
export function thyrisAttackProfit(notionalSol: number, qRealSol: number, d: number, p: ProtocolParams, side: "long" | "short" = "long"): { profit: number; collateral: number; positions: number; lev: number } {
  const depth = solToLamports(qRealSol.toFixed(9));
  let lev = maxLeverage(depth, p);
  if (lev === 0n) lev = 3n; // positions opened before the pool fell under the listing threshold
  const maxColl = Number(p.maxCollateralLamports) / 1e9;
  const perPos = maxColl * Number(lev);
  let left = notionalSol;
  let profit = 0, coll = 0, n = 0;
  const pClose = side === "long" ? (PX * BigInt(Math.round((1 + d) * 1e9))) / 1_000_000_000n : (PX * 1_000_000_000n) / BigInt(Math.round((1 + d) * 1e9));
  while (left > 1e-9) {
    const nPos = Math.min(perPos, left);
    const c0 = solToLamports((nPos / Number(lev)).toFixed(9));
    const o = computeOpen({ side, collateral: c0, leverage: lev, priceX18: PX, depth }, p);
    const pos = { side, size: o.size, entryPriceX18: PX, collateral: o.collateral, initialCollateral: c0, entryNotional: o.entryNotional, borrowIndexX18: 0n };
    const cl = computeClose({ pos, priceX18: pClose, depth, borrowIndexNowX18: 0n }, p);
    profit += Number(cl.payout - c0) / 1e9;
    coll += Number(c0) / 1e9;
    left -= nPos;
    n++;
  }
  return { profit, collateral: coll, positions: n, lev: Number(lev) };
}

export function runB(pools: PoolData[], u: Universe) {
  const fees = loadFeeTiers();
  const out: string[] = [];
  const json: any = {};

  // market cap ~ p * supply with supply 1e9 tokens; k = Q_eff * B (tokens) from the live universe
  const ks: number[] = [];
  for (const v of u.pools) if (v.baseRaw && v.qEffSol) ks.push(v.qEffSol * (Number(v.baseRaw) / 10 ** v.decimals));
  const k = quantile(ks, 0.5);
  const mcapOf = (qEff: number) => (qEff * qEff * 1e9) / k;
  json.kMedian = k;

  // empirical flow: 1m volume (SOL) / 2 = gross flow per 30 s, scaled by Q_real, per tier band
  const ratios: Record<number, number[]> = {};
  for (const p of pools) {
    const s = p.m1;
    if (!s) continue;
    for (let i = 0; i < s.t.length; i++) {
      const q = s.qReal[i]!;
      if (s.t[i]! - p.createdAt < 1800) continue;
      for (const T of TIER_Q) if (q >= T / 1.6 && q <= T * 1.6) (ratios[T] ??= []).push(s.v[i]! / 2 / q);
    }
  }
  const flow = (T: number, qq: number) => quantile(ratios[T] ?? [], qq) * T;

  // persistence of +-5% one-minute moves (how much natural counter-flow there is)
  const persist: Record<string, number[]> = {};
  for (const p of pools) {
    const s = p.m1;
    if (!s) continue;
    for (let i = 1; i < s.t.length - 6; i++) {
      if (s.qReal[i]! < 120 || s.t[i]! - p.createdAt < 1800) continue;
      const r = s.c[i]! / s.c[i - 1]! - 1;
      const key = r >= 0.05 ? "up" : r <= -0.05 ? "down" : null;
      if (!key) continue;
      const mv = s.c[i]! - s.c[i - 1]!;
      (persist[`${key}|1`] ??= []).push((s.c[i + 1]! - s.c[i - 1]!) / mv);
      (persist[`${key}|5`] ??= []).push((s.c[i + 5]! - s.c[i - 1]!) / mv);
    }
  }

  const d = 0.05;
  const rows: (string | number)[][] = [];
  const rowsJson: any[] = [];
  for (const E of [500, 5000]) {
    for (const T of TIER_Q) {
      const qEff = T + BOOST;
      const mcap = mcapOf(qEff);
      const f = pumpFeeBps(mcap, fees.tiers) / 1e4;
      const depthCap = 0.03 * T, poolCap = 0.05 * E;
      const N = Math.min(depthCap, poolCap);
      const th = thyrisAttackProfit(N, T, d, DEFAULT_PARAMS);
      const X = qEff * (Math.sqrt(1 + d) - 1);
      const feeCost = 2 * f * X;
      const perF = d / (1 + d) + 2 * f;
      const Fstar = (th.profit - feeCost) / perF;
      const f25 = flow(T, 0.25), f50 = flow(T, 0.5);
      const verdict = th.profit <= feeCost ? "unprofitable even with no counter-flow" : Fstar > f50 ? "profitable at typical flow" : Fstar > f25 ? "profitable in quiet periods" : "unprofitable unless flow is very low";
      rows.push([
        E,
        T,
        fx(qEff, 0),
        mcap >= 1e5 ? `${(mcap / 1000).toFixed(0)}k` : mcap.toFixed(0),
        `${(f * 1e4).toFixed(0)}`,
        `${th.lev}x`,
        `${fx(N, 1)} (${depthCap <= poolCap ? "depth" : "pool"})`,
        fx(th.collateral, 2),
        fx(th.profit, 3),
        fx(X, 2),
        fx(feeCost, 3),
        fx(th.profit - feeCost, 3),
        fx(Fstar, 2),
        `${fx(f25, 2)} / ${fx(f50, 2)}`,
        verdict,
      ]);
      rowsJson.push({ E, T, qEff, mcap, f, lev: th.lev, N, coll: th.collateral, profit: th.profit, X, feeCost, net0: th.profit - feeCost, Fstar, f25, f50, verdict });
    }
  }
  out.push("#### B1. Hold PumpSwap +5% for the 30 s TWAP window, attacker maximises Thyris OI (defaults: OI_DEPTH_FRAC 3%, OI_POOL_FRAC 5%)\n");
  out.push(
    "f = PumpSwap total fee from the live FeeConfig tier for the estimated market cap (mcap = Q_eff²·1e9/k, k = median Q_eff·B of the universe). Thyris profit uses @thyris/core (0.045% fee each way, impact capped 0.3%, ≤5 SOL collateral per position). F* = net selling by others (SOL, during the 30 s hold) the attacker can absorb before the attack stops paying. Observed flow = gross 1m volume ÷ 2 per 30 s at that depth (p25 / median).\n",
  );
  out.push(
    mdTable(
      ["pool equity", "Q_real", "Q_eff", "mcap (SOL)", "f (bps)", "L_max", "max OI (binding cap)", "collateral", "Thyris profit", "push X", "PumpSwap fees", "net if no counter-flow", "break-even flow F*", "observed 30 s flow p25 / p50", "verdict"],
      rows,
    ),
  );
  json.B1 = rowsJson;

  // safe OI_DEPTH_FRAC: largest frac with profit <= 0.5 * attack cost (2x margin), for several d, at E = infinity (depth cap binds)
  const safeRows: (string | number)[][] = [];
  const safeJson: any[] = [];
  for (const T of TIER_Q) {
    const qEff = T + BOOST;
    const f = pumpFeeBps(mcapOf(qEff), fees.tiers) / 1e4;
    const f25 = flow(T, 0.25);
    const row: (string | number)[] = [T, `${(f * 1e4).toFixed(0)}`];
    const alt: number[] = [];
    for (const dd of [0.03, 0.05, 0.1, 0.2]) {
      const X = qEff * (Math.sqrt(1 + dd) - 1);
      const cost0 = 2 * f * X;
      const costF = cost0 + f25 * (30 / 30) * (dd / (1 + dd) + 2 * f);
      const solve = (cost: number) => {
        let lo = 0, hi = 0.2;
        for (let it = 0; it < 40; it++) {
          const mid = (lo + hi) / 2;
          const pr = thyrisAttackProfit(mid * T, T, dd, DEFAULT_PARAMS).profit;
          if (pr <= 0.5 * cost) lo = mid;
          else hi = mid;
        }
        return lo;
      };
      const a = solve(cost0), b = solve(costF);
      row.push(`${pct(a, 2)} / ${pct(b, 2)}`);
      safeJson.push({ T, d: dd, f, safeNoFlow: a, safeP25Flow: b });
      if (dd === 0.05) {
        // long while pushing up, then short at the top and ride the unwind: two legs, one round trip of fees
        let lo = 0, hi = 0.2;
        for (let it = 0; it < 40; it++) {
          const mid = (lo + hi) / 2;
          const pr = thyrisAttackProfit(mid * T, T, dd, DEFAULT_PARAMS).profit + thyrisAttackProfit(mid * T, T, dd, DEFAULT_PARAMS, "short").profit;
          if (pr <= 0.5 * cost0) lo = mid;
          else hi = mid;
        }
        alt.push(lo);
        safeJson.push({ T, d: dd, f, alternatingNoFlow: lo });
      }
    }
    row.push(pct(alt[0] ?? 0, 2));
    safeRows.push(row);
  }
  out.push("\n#### B2. Largest OI_DEPTH_FRAC that keeps the attack's profit ≤ ½ of its cost (2× safety margin), pool cap not binding\n");
  out.push("Each cell: no counter-flow / counter-flow at the observed p25 (quiet-period) 30 s flow for that depth. Last column: the attacker also opens shorts at the top and rides the unwind (the sell-back is itself a −d/(1+d) move), so one round trip of PumpSwap fees pays for two Thyris legs; no counter-flow.\n");
  out.push(mdTable(["Q_real", "f (bps)", "d = +3%", "d = +5%", "d = +10%", "d = +20%", "d = +5%, long up + short down"], safeRows));
  json.B2 = safeJson;

  // TWAP window: counter-flow scales with window length, fee cost does not
  const winRows: (string | number)[][] = [];
  for (const T of [120, 400, 1500, 5000]) {
    const qEff = T + BOOST;
    const f = pumpFeeBps(mcapOf(qEff), fees.tiers) / 1e4;
    const X = qEff * (Math.sqrt(1 + d) - 1);
    const N = Math.min(0.03 * T, 0.05 * 5000);
    const prof = thyrisAttackProfit(N, T, d, DEFAULT_PARAMS).profit;
    const perF = d / (1 + d) + 2 * f;
    const row: (string | number)[] = [T, fx(prof - 2 * f * X, 2)];
    for (const secs of [15, 30, 60, 150, 300]) {
      const fl = flow(T, 0.25) * (secs / 30);
      row.push(fx(prof - 2 * f * X - fl * perF, 2));
    }
    winRows.push(row);
  }
  out.push("\n#### B3. Attack net P&L (SOL) vs TWAP window, pool equity 5000, OI_DEPTH_FRAC 3%, d = +5%, counter-flow at p25 rate × window\n");
  out.push(mdTable(["Q_real", "no counter-flow", "15 s", "30 s", "60 s", "150 s", "300 s"], winRows));
  json.B3 = winRows;

  const pr: (string | number)[][] = [];
  for (const key of ["up", "down"]) {
    const a1 = persist[`${key}|1`] ?? [], a5 = persist[`${key}|5`] ?? [];
    pr.push([key === "up" ? "+5% or more in 1 min" : "−5% or more in 1 min", a1.length, pct(quantile(a1, 0.5), 0), pct(quantile(a5, 0.5), 0), pct(a1.filter((x) => x >= 0.5).length / Math.max(1, a1.length), 0)]);
  }
  out.push("\n#### B4. Natural counter-flow: how much of a ±5% one-minute move is still there later (listable minutes)\n");
  out.push(mdTable(["move", "n", "retained after 1 min (median)", "after 5 min (median)", "share keeping ≥ half after 1 min"], pr));
  json.B4 = pr;
  // actual current PumpSwap fee of the sampled pools (mcap = p_now * 1e9 tokens), by current depth tier
  const feeByTier: Record<string, number[]> = {};
  for (const v of u.pools) {
    if (!v.pNow || !v.qRealSol) continue;
    const t = v.qRealSol >= 1500 ? "≥1500" : v.qRealSol >= 400 ? "400–1500" : v.qRealSol >= 120 ? "120–400" : "<120";
    (feeByTier[t] ??= []).push(pumpFeeBps(v.pNow * 1e9, fees.tiers));
  }
  const feeRows = ["120–400", "400–1500", "≥1500"].map((t) => {
    const a = feeByTier[t] ?? [];
    return [t, a.length, a.length ? `${Math.min(...a)}–${Math.max(...a)}` : "–", a.length ? fx(quantile(a, 0.5), 0) : "–"];
  });
  out.push("\n#### B5. PumpSwap fee (bps) the sampled pools pay today, by Q_real tier (market cap = spot × 1e9 tokens)\n");
  out.push(mdTable(["Q_real tier", "pools", "fee range (bps)", "median (bps)"], feeRows));
  json.B5 = feeRows;
  json.flowQuantiles = Object.fromEntries(TIER_Q.map((T) => [T, { n: (ratios[T] ?? []).length, p10: flow(T, 0.1), p25: flow(T, 0.25), p50: flow(T, 0.5), p75: flow(T, 0.75) }]));
  return { md: out.join("\n"), json };
}
