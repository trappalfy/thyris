/**
 * Shared-pool simulation on 5m candles. All markets run concurrently against one LP pool.
 * Every money movement uses @thyris/core (fees, impact, borrow index, limits, liquidation, profit cap).
 *
 * Price/TWAP model on 5m candles:
 *  - entries and time exits happen at the candle close (30 s TWAP ~ close at a 5 min boundary)
 *  - inside a candle the TWAP walks o -> first extreme -> second extreme -> c (low first if c >= o);
 *    triggers (TP, SL, liquidation, profit cap, Settling) fire where the TWAP crosses their level.
 *    Candle extremes are spot extremes, so this is conservative: the real TWAP range is narrower.
 *  - keeper latency K slots: liquidations / stop-losses fill K slots after the crossing; we assume the
 *    pessimistic "jump" path (the whole segment is one swap, so the TWAP moves |b-a|/140 per slot).
 *    Take-profit and the profit cap fill at their level (fill is never better than the level).
 *  - Settling: TWAP drop >= 70% from its 5-min max, or Q_real drop >= 60%; remaining positions close at
 *    TWAP (+ keeper slip) with the profit cap, the market is delisted for the rest of the run.
 *  - Market status: listed once >= 30 min after migration with Q_real >= 120 and volume in the last hour;
 *    ReduceOnly below 60, back to Active at >= 120. Leverage tier and mmr are fixed at open (L_max of the tier then).
 */
import {
  DEFAULT_PARAMS,
  E9,
  type PositionState,
  type ProtocolParams,
  type Side,
  accrueBorrowIndex,
  borrowRateHE9,
  checkOpenLimits,
  computeClose,
  computeLiquidation,
  computeOpen,
  equity as coreEquity,
  maxLeverage,
  mmrE9,
  splitFee,
  utilizationE9,
} from "@thyris/core";
import type { PoolData, Series } from "./lib/data";
import { qRealAt } from "./lib/data";

export type Population = "momentum" | "contrarian" | "random" | "oracle" | "oracleDir";

export interface SimConfig {
  name: string;
  population: Population;
  lookback: number; // candles
  threshold: number; // fraction
  tp: number | null; // fraction of price
  sl: number | null;
  holdSteps: number;
  lev: "max" | "1x" | "2x";
  entryProb: number; // random population
  seed: number;
  equity0: number; // SOL
  keeperSlots: number;
  /** candle series: 5m (30 d, default) or 1m (3 d); lookback/holdSteps/entryProb stay in 5-minute units */
  res?: "m5" | "m1";
  /** ignore candles before this unix time (to compare resolutions on the same window) */
  fromTs?: number;
  /** TWAP wick / spot wick inside a 5m candle (calibrated on 1m data); 1 = use raw spot extremes */
  wickScale: number;
  params: ProtocolParams;
}

interface Pos {
  st: PositionState;
  lMax: bigint;
  dec: number;
  openStep: number;
  until: number;
  tp: number | null;
  sl: number | null;
  c: number; // float mirrors for trigger detection
  c0: number;
  q: number; // tokens
  pe: number;
  mmr: number;
}

interface Market {
  p: PoolData;
  s: Series;
  off: number;
  listed: boolean;
  status: "unlisted" | "active" | "reduceOnly" | "delisted";
  pos: Pos[];
  oiLong: bigint;
  oiShort: bigint;
}

export interface SimResult {
  name: string;
  config: Omit<SimConfig, "params">;
  poolPnl: number;
  poolPnlPct: number;
  feesToPool: number;
  traderPnl: number;
  campaigns: number;
  positions: number;
  closes: Record<string, number>;
  capHits: number;
  /** closes (settlement, max hold) where the payout was cut by the cap without an auto-close */
  capCutCount: number;
  capCutSol: number;
  liqs: number;
  badDebtCount: number;
  badDebtSol: number;
  settleEvents: number;
  worstDay: number;
  bestDay: number;
  maxDD: number;
  maxDDPct: number;
  days: number;
  peakLocked: number;
  liqCheckMismatch: number;
  /** pool realized P&L by market (short address) */
  perMarket: Record<string, number>;
  /** days from start until NAV first fell to half of equity0 (null if never) */
  daysTo50: number | null;
  treasury: number;
  keeperRewards: number;
  /** equity still left in positions when they were liquidated (c + PnL - reward - fees), kept by the pool */
  liqRemainder: number;
  /** pool + traders + treasury + keeper rewards, must be ~0 (accounting check) */
  conservationResidual: number;
}

const toX18 = (p: number, dec: number) => BigInt(Math.round(p * 10 ** (27 - dec)));
const lam = (sol: number) => BigInt(Math.round(sol * 1e9));
const sol = (l: bigint) => Number(l) / 1e9;

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

export function simulate(markets0: PoolData[], cfg: SimConfig): SimResult {
  const P = cfg.params;
  const fee = Number(P.feeBpsX10) / 100_000;
  const rand = rng(cfg.seed * 7919 + 17);
  const mk: Market[] = [];
  let T0 = Infinity, T1 = 0;
  const STEP = cfg.res === "m1" ? 60 : 300;
  const F = 300 / STEP; // steps per 5 minutes
  const lookbackSteps = cfg.lookback * F, holdSteps = cfg.holdSteps * F, entryProb = cfg.entryProb / F;
  const fromTs = cfg.fromTs ?? 0;
  const ser = (p: PoolData) => (cfg.res === "m1" ? p.m1 : p.m5);
  for (const p of markets0) {
    const s = ser(p);
    if (!s || s.t.length < 20 || s.t[s.t.length - 1]! < fromTs) continue;
    T0 = Math.min(T0, Math.max(s.t[0]!, Math.ceil(fromTs / STEP) * STEP));
    T1 = Math.max(T1, s.t[s.t.length - 1]!);
  }
  for (const p of markets0) {
    const s = ser(p);
    if (!s || s.t.length < 20 || s.t[s.t.length - 1]! < fromTs) continue;
    mk.push({ p, s, off: Math.round((s.t[0]! - T0) / STEP), listed: false, status: "unlisted", pos: [], oiLong: 0n, oiShort: 0n });
  }
  const steps = Math.round((T1 - T0) / STEP) + 1;

  let realized = 0; // pool realized P&L, SOL (after treasury share)
  let feesToPool = 0;
  let traderPnl = 0;
  let borrowIdx = 0n;
  let locked = 0n;
  let absNet = 0n;
  let nav = cfg.equity0;
  const res: SimResult = {
    name: cfg.name,
    config: { ...cfg, params: undefined } as any,
    poolPnl: 0,
    poolPnlPct: 0,
    feesToPool: 0,
    traderPnl: 0,
    campaigns: 0,
    positions: 0,
    closes: {},
    capHits: 0,
    capCutCount: 0,
    capCutSol: 0,
    liqs: 0,
    badDebtCount: 0,
    badDebtSol: 0,
    settleEvents: 0,
    worstDay: 0,
    bestDay: 0,
    maxDD: 0,
    maxDDPct: 0,
    days: 0,
    peakLocked: 0,
    liqCheckMismatch: 0,
    perMarket: {},
    daysTo50: null,
    treasury: 0,
    keeperRewards: 0,
    liqRemainder: 0,
    conservationResidual: 0,
  };
  const daily = new Map<number, { start: number; end: number }>();
  let peakNav = cfg.equity0;

  const netOf = (m: Market) => (m.oiLong > m.oiShort ? m.oiLong - m.oiShort : m.oiShort - m.oiLong);

  function removePos(m: Market, ps: Pos) {
    const before = netOf(m);
    if (ps.st.side === "long") m.oiLong -= ps.st.entryNotional;
    else m.oiShort -= ps.st.entryNotional;
    absNet += netOf(m) - before;
    locked -= ps.st.entryNotional;
    m.pos.splice(m.pos.indexOf(ps), 1);
  }

  function closePos(m: Market, ps: Pos, price: number, reason: string) {
    const r0 = realized;
    closePosInner(m, ps, price, reason);
    res.perMarket[m.p.short] = (res.perMarket[m.p.short] ?? 0) + realized - r0;
  }
  function closePosInner(m: Market, ps: Pos, price: number, reason: string) {
    const px = toX18(price, ps.dec);
    const depth = lam(qRealAt(m.p, price));
    const pos = ps.st;
    if (reason === "liquidated") {
      const eq = coreEquity(pos, px, borrowIdx, ps.lMax, P);
      if (!eq.liquidatable) res.liqCheckMismatch++;
      const r = computeLiquidation({ pos, priceX18: px, depth, borrowIndexNowX18: borrowIdx }, P);
      const tr = splitFee(r.fees, P).treasury;
      res.treasury += sol(tr);
      res.keeperRewards += sol(r.reward);
      if (r.remainder > 0n) res.liqRemainder += sol(r.remainder);
      realized += sol(r.poolDelta - tr);
      feesToPool += sol(r.fees - tr);
      traderPnl -= sol(pos.initialCollateral);
      const value = pos.collateral + r.pnl;
      if (value < 0n) {
        res.badDebtCount++;
        res.badDebtSol += sol(-value);
      }
      res.liqs++;
    } else {
      const r = computeClose({ pos, priceX18: px, depth, borrowIndexNowX18: borrowIdx }, P);
      const tr = splitFee(r.fees, P).treasury;
      res.treasury += sol(tr);
      realized += sol(r.poolDelta - tr);
      feesToPool += sol(r.fees - tr);
      traderPnl += sol(r.payout - pos.initialCollateral);
      if (r.badDebt > 0n) {
        res.badDebtCount++;
        res.badDebtSol += sol(r.badDebt);
      }
      const raw = (pos.side === "long" ? 1 : -1) * ps.q * (price - ps.pe);
      const cap = Number(P.maxProfitMult) * ps.c0;
      if (raw > cap && reason !== "profitCap") {
        res.capCutCount++;
        res.capCutSol += raw - cap;
      }
    }
    res.closes[reason] = (res.closes[reason] ?? 0) + 1;
    if (reason === "profitCap") res.capHits++;
    removePos(m, ps);
  }

  /** float liquidation level including accrued borrow (long: below, short: above) */
  function liqLevel(ps: Pos): number {
    const b = sol(ps.st.entryNotional) * (Number(borrowIdx - ps.st.borrowIndexX18) / 1e18);
    const cq = (ps.c - b) / ps.q;
    return ps.st.side === "long" ? (ps.pe - cq) / (1 - ps.mmr - fee) : (ps.pe + cq) / (1 + ps.mmr + fee);
  }
  const capLevel = (ps: Pos) => {
    const d = (Number(P.maxProfitMult) * ps.c0) / ps.q;
    return ps.st.side === "long" ? ps.pe + d : ps.pe - d;
  };

  /** walk one monotonic TWAP segment a->b, fire the first trigger of each position in crossing order */
  function segment(m: Market, a: number, b: number, settleLevel: number | null): boolean {
    if (a === b) return false;
    const down = b < a;
    const slip = (cfg.keeperSlots * Math.abs(b - a)) / Number(P.twapWindowSlots);
    type Ev = { ps: Pos; kind: string; level: number };
    const evs: Ev[] = [];
    const within = (lv: number) => (down ? lv <= a && lv >= b : lv >= a && lv <= b);
    for (const ps of m.pos) {
      const long = ps.st.side === "long";
      const adverse = long === down; // price moving against the position
      const cands: Ev[] = [];
      if (adverse) {
        const lq = liqLevel(ps);
        if (within(lq)) cands.push({ ps, kind: "liquidated", level: lq });
        if (ps.sl !== null && within(ps.sl)) cands.push({ ps, kind: "stopLoss", level: ps.sl });
      } else {
        if (ps.tp !== null && within(ps.tp)) cands.push({ ps, kind: "takeProfit", level: ps.tp });
        const cl = capLevel(ps);
        if (cl > 0 && within(cl)) cands.push({ ps, kind: "profitCap", level: cl });
      }
      if (cands.length) {
        cands.sort((x, y) => Math.abs(x.level - a) - Math.abs(y.level - a));
        evs.push(cands[0]!);
      }
    }
    evs.sort((x, y) => Math.abs(x.level - a) - Math.abs(y.level - a));
    let settled = false;
    for (const e of evs) {
      if (settleLevel !== null && down && e.level < settleLevel) break; // Settling hits first
      let fill = e.level;
      if (e.kind === "liquidated" || e.kind === "stopLoss") fill = down ? Math.max(b, e.level - slip) : Math.min(b, e.level + slip);
      if (e.kind === "takeProfit" && e.level !== null) fill = e.level;
      closePos(m, e.ps, fill, e.kind);
    }
    if (settleLevel !== null && down && b <= settleLevel) {
      const fill = Math.max(b, settleLevel - slip);
      for (const ps of [...m.pos]) closePos(m, ps, fill, "settled");
      settled = true;
    }
    return settled;
  }

  function open(m: Market, k: number, g: number, side: Side, tpLevel: number | null, slLevel: number | null, hold: number) {
    const price = m.s.c[k]!;
    const depthSol = m.s.qReal[k]!;
    const depth = lam(depthSol);
    const lMax = maxLeverage(depth, P);
    if (lMax === 0n) return;
    const L = cfg.lev === "max" ? lMax : cfg.lev === "2x" ? (lMax < 2n ? lMax : 2n) : 1n;
    const px = toX18(price, m.p.decimals);
    let opened = 0;
    for (let chunk = 0; chunk < 200; chunk++) {
      const navL = lam(Math.max(nav, 0));
      const lim = checkOpenLimits(
        { side, collateral: P.maxCollateralLamports, leverage: L, lMax, depthSafe: depth, poolEquity: navL, oi: { longNotional: m.oiLong, shortNotional: m.oiShort }, poolAbsNetExposure: absNet },
        P,
      );
      const c0 = lim.maxCollateral;
      if (c0 < P.minCollateralLamports) break;
      const chk = checkOpenLimits(
        { side, collateral: c0, leverage: L, lMax, depthSafe: depth, poolEquity: navL, oi: { longNotional: m.oiLong, shortNotional: m.oiShort }, poolAbsNetExposure: absNet },
        P,
      );
      if (!chk.ok) break;
      const o = computeOpen({ side, collateral: c0, leverage: L, priceX18: px, depth }, P);
      const split = splitFee(o.openFee + o.impactFee, P);
      realized += sol(split.pool);
      res.treasury += sol(split.treasury);
      res.perMarket[m.p.short] = (res.perMarket[m.p.short] ?? 0) + sol(split.pool);
      feesToPool += sol(split.pool);
      const st: PositionState = { side, size: o.size, entryPriceX18: px, collateral: o.collateral, initialCollateral: c0, entryNotional: o.entryNotional, borrowIndexX18: borrowIdx };
      const before = netOf(m);
      if (side === "long") m.oiLong += o.entryNotional;
      else m.oiShort += o.entryNotional;
      absNet += netOf(m) - before;
      locked += o.entryNotional;
      const q = Number(o.size) / 10 ** m.p.decimals;
      m.pos.push({
        st,
        lMax,
        dec: m.p.decimals,
        openStep: g,
        until: g + hold,
        tp: tpLevel,
        sl: slLevel,
        c: sol(o.collateral),
        c0: sol(c0),
        q,
        pe: Number(o.entryNotional) / 1e9 / q,
        mmr: Number(mmrE9(lMax)) / 1e9,
      });
      opened++;
      res.positions++;
    }
    if (opened) res.campaigns++;
    return opened;
  }

  /** TWAP extremes inside a 5m candle: spot wick scaled by cfg.wickScale */
  function hT(s: Series, k: number) {
    const top = Math.max(s.o[k]!, s.c[k]!);
    return top + cfg.wickScale * (s.h[k]! - top);
  }
  function lT(s: Series, k: number) {
    const bot = Math.min(s.o[k]!, s.c[k]!);
    return bot - cfg.wickScale * (bot - s.l[k]!);
  }

  /** oracle: best achievable exit on each side within the horizon, stopping at a would-be liquidation */
  function oracleSide(m: Market, k: number, H: number, lMax: bigint): { side: Side; level: number } | null {
    const s = m.s;
    const pe = s.c[k]!;
    const L = cfg.lev === "max" ? Number(lMax) : cfg.lev === "2x" ? Math.min(2, Number(lMax)) : 1;
    const mmr = Number(mmrE9(lMax)) / 1e9;
    const cN = 1 / L - fee - 0.003;
    const liqL = (pe * (1 - cN)) / (1 - mmr - fee);
    const liqS = (pe * (1 + cN)) / (1 + mmr + fee);
    let bestL = pe, bestS = pe;
    let aliveL = true, aliveS = true;
    for (let j = k + 1; j <= Math.min(k + H, s.t.length - 1); j++) {
      const highFirst = s.c[j]! < s.o[j]!;
      const hj = hT(s, j), lj = lT(s, j);
      if (aliveL) {
        if (highFirst) bestL = Math.max(bestL, hj);
        if (lj <= liqL) aliveL = false;
        else if (!highFirst) bestL = Math.max(bestL, hj);
      }
      if (aliveS) {
        if (!highFirst) bestS = Math.min(bestS, lj);
        if (hj >= liqS) aliveS = false;
        else if (highFirst) bestS = Math.min(bestS, lj);
      }
      if (!aliveL && !aliveS) break;
    }
    const gL = bestL / pe - 1, gS = 1 - bestS / pe;
    if (Math.max(gL, gS) < 0.01) return null;
    return gL >= gS ? { side: "long", level: bestL * (1 - 1e-9) } : { side: "short", level: bestS * (1 + 1e-9) };
  }

  for (let g = 0; g < steps; g++) {
    const t = T0 + g * STEP;
    // borrow accrues on pool utilization over the step
    const u = utilizationE9(locked, lam(Math.max(nav, 1e-9)));
    borrowIdx = accrueBorrowIndex(borrowIdx, borrowRateHE9(u, P), BigInt(STEP));

    for (const m of mk) {
      const k = g - m.off;
      if (k < 0 || k >= m.s.t.length) continue;
      const s = m.s;
      if (m.status === "delisted") continue;
      // ---- intra-candle path for open positions and Settling
      if (m.listed) {
        const o = s.o[k]!, c = s.c[k]!;
        const h = hT(s, k), l = lT(s, k);
        const prevC = k > 0 ? s.c[k - 1]! : o;
        const pts = c >= o ? [prevC, o, l, h, c] : [prevC, o, h, l, c];
        // 5-min lookback for the Settling peak: the previous F candles (1 on 5m, 5 on 1m)
        let peak = prevC;
        for (let j = Math.max(0, k - F); j < k; j++) peak = Math.max(peak, hT(s, j));
        const qPeak = () => qRealAt(m.p, peak);
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i]!, b = pts[i + 1]!;
          peak = Math.max(peak, a);
          let settleLevel: number | null = null;
          if (b < a) {
            const byPrice = (1 - Number(P.settlePriceDropE9) / 1e9) * peak;
            const qTarget = (1 - Number(P.settleLiqDropE9) / 1e9) * qPeak() + m.p.boost;
            const byDepth = m.p.pRef * (qTarget / m.p.qEffNow) ** 2;
            settleLevel = Math.max(byPrice, byDepth);
          }
          if (m.pos.length === 0) {
            if (settleLevel !== null && b <= settleLevel) {
              res.settleEvents++;
              m.status = "delisted";
              break;
            }
            continue;
          }
          const settled = segment(m, a, b, settleLevel);
          if (settled) {
            res.settleEvents++;
            m.status = "delisted";
            break;
          }
        }
        if (m.status === "delisted") continue;
        // ---- time exits at close
        for (const ps of [...m.pos]) if (g >= ps.until) closePos(m, ps, c, "maxHold");
      }
      // ---- status at close
      const q = s.qReal[k]!;
      if (!m.listed) {
        let vol1h = 0;
        for (let j = Math.max(0, k - 3600 / STEP + 1); j <= k; j++) vol1h += s.v[j]!;
        if (t - m.p.createdAt >= 1800 && q >= 120 && vol1h > 0) {
          m.listed = true;
          m.status = "active";
        }
      } else if (m.status === "active" && q < 60) m.status = "reduceOnly";
      else if (m.status === "reduceOnly" && q >= 120) m.status = "active";
      // ---- signals
      if (m.status !== "active" || m.pos.length > 0) continue;
      const c = s.c[k]!;
      let side: Side | null = null;
      let tpL: number | null = null, slL: number | null = null;
      if (cfg.population === "momentum" || cfg.population === "contrarian") {
        if (k < lookbackSteps) continue;
        const r = c / s.c[k - lookbackSteps]! - 1;
        if (r >= cfg.threshold) side = "long";
        else if (r <= -cfg.threshold) side = "short";
        if (side && cfg.population === "contrarian") side = side === "long" ? "short" : "long";
      } else if (cfg.population === "random") {
        if (rand() < entryProb) side = rand() < 0.5 ? "long" : "short";
      } else if (cfg.population === "oracleDir") {
        // knows the direction over the holding period, not the path: exits at the horizon close
        const j = Math.min(k + holdSteps, s.t.length - 1);
        const r = s.c[j]! / c - 1;
        if (Math.abs(r) >= 0.01) side = r > 0 ? "long" : "short";
      } else {
        const lMax = maxLeverage(lam(q), P);
        if (lMax === 0n) continue;
        const o = oracleSide(m, k, holdSteps, lMax);
        if (o) {
          side = o.side;
          tpL = o.level;
        }
      }
      if (!side) continue;
      if (cfg.population !== "oracle" && cfg.population !== "oracleDir") {
        if (cfg.tp !== null) tpL = side === "long" ? c * (1 + cfg.tp) : c * (1 - cfg.tp);
        if (cfg.sl !== null) slL = side === "long" ? c * (1 - cfg.sl) : c * (1 + cfg.sl);
      }
      open(m, k, g, side, tpL, slL, holdSteps);
    }

    // ---- NAV (mark open positions at their market close, no close fees)
    let unreal = 0;
    for (const m of mk) {
      if (!m.pos.length) continue;
      const k = Math.min(Math.max(g - m.off, 0), m.s.t.length - 1);
      const price = m.s.c[k]!;
      for (const ps of m.pos) {
        const raw = (ps.st.side === "long" ? 1 : -1) * ps.q * (price - ps.pe);
        const pnl = Math.min(raw, Number(P.maxProfitMult) * ps.c0);
        const b = sol(ps.st.entryNotional) * (Number(borrowIdx - ps.st.borrowIndexX18) / 1e18);
        unreal += ps.c - Math.max(0, ps.c + pnl - b);
      }
    }
    nav = cfg.equity0 + realized + unreal;
    res.peakLocked = Math.max(res.peakLocked, sol(locked));
    peakNav = Math.max(peakNav, nav);
    if (res.daysTo50 === null && nav <= cfg.equity0 / 2) res.daysTo50 = (g * STEP) / 86400;
    if (peakNav - nav > res.maxDD) {
      res.maxDD = peakNav - nav;
      res.maxDDPct = (peakNav - nav) / peakNav;
    }
    const day = Math.floor(t / 86400);
    const d = daily.get(day);
    if (d) d.end = nav;
    else daily.set(day, { start: daily.size ? [...daily.values()].at(-1)!.end : cfg.equity0, end: nav });
  }
  // close anything still open at the last close
  for (const m of mk) for (const ps of [...m.pos]) closePos(m, ps, m.s.c[m.s.t.length - 1]!, "endOfData");
  nav = cfg.equity0 + realized;
  res.poolPnl = realized;
  res.poolPnlPct = realized / cfg.equity0;
  res.feesToPool = feesToPool;
  res.traderPnl = traderPnl;
  res.conservationResidual = realized + traderPnl + res.treasury + res.keeperRewards;
  const dd = [...daily.values()].map((x) => x.end - x.start);
  res.worstDay = Math.min(...dd);
  res.bestDay = Math.max(...dd);
  res.days = dd.length;
  return res;
}

export const defaultConfig = (over: Partial<SimConfig>): SimConfig => ({
  name: "x",
  population: "random",
  lookback: 1,
  threshold: 0.05,
  tp: null,
  sl: null,
  holdSteps: 72,
  lev: "max",
  entryProb: 1 / 12,
  seed: 1,
  equity0: 500,
  keeperSlots: 10,
  wickScale: 1,
  params: DEFAULT_PARAMS,
  ...over,
});

export { E9 };
