/**
 * D. Rugs and liquidation gaps.
 *  D1 Settling triggers (TWAP -70% within 5 min, or Q_real -60% within 5 min) per listed pool-month:
 *     5m candles over 30 days (spot extremes, an upper bound) and 1m candles over 3 days with a slot-level
 *     TWAP (jump and smooth paths). Slow collapses (-70% within 1 h but not within 5 min) are counted too.
 *  D2 What positions get at settlement (core open/close math, profit cap 9x).
 *  D3 Liquidation gaps: positions at the tier's L_max opened every 5 min; when the TWAP crosses the
 *     liquidation price the keeper fills K slots later; bad debt = position value (c + PnL) < 0.
 */
import { DEFAULT_PARAMS, type ProtocolParams, computeClose, computeOpen, liquidationPriceX18, maxLeverage } from "@thyris/core";
import { type PoolData, fx, mdTable, pct, quantile, qRealAt } from "./lib/data";
import { type PathModel, SLOTS_PER_MIN, buildPath, twapSeries } from "./lib/path";

const S = SLOTS_PER_MIN;
const PX = 100_000_000_000_000n;
const KS = [2, 10, 47, 140, 1400];

/** liquidation price / entry price and zero-equity price / entry for a position at leverage L = L_max */
function ratios(L: bigint, depthSol: number, P: ProtocolParams) {
  const depth = BigInt(Math.round(depthSol * 1e9));
  const c0 = 1_000_000_000n;
  const r: Record<string, { liq: number; zero: number; c: number }> = {};
  for (const side of ["long", "short"] as const) {
    const o = computeOpen({ side, collateral: c0, leverage: L, priceX18: PX, depth }, P);
    const liq = liquidationPriceX18({ side, size: o.size, entryPriceX18: PX, collateral: o.collateral }, L, P);
    // value c + q (p - pe) = 0  ->  p = pe -/+ c/q
    const cq = Number(o.collateral) / Number(o.size); // lamports per raw unit
    const pe = Number(PX) / 1e18;
    r[side] = { liq: Number(liq) / Number(PX), zero: side === "long" ? (pe - cq) / pe : (pe + cq) / pe, c: Number(o.collateral) / 1e9 };
  }
  return r;
}

export function runD(pools: PoolData[]) {
  const P = DEFAULT_PARAMS;
  const out: string[] = [];
  const json: any = {};
  const dropP = Number(P.settlePriceDropE9) / 1e9;
  const dropQ = Number(P.settleLiqDropE9) / 1e9;

  // ---------------------------------------------------------------- D1 on 5m (30 d)
  let listedMonths5 = 0, ev5 = 0, slow5 = 0, ev5Depth = 0;
  const ev5Pools = new Set<string>();
  const ev5List: { pool: string; t: number; drop: number; qPeak: number }[] = [];
  for (const p of pools) {
    const s = p.m5;
    if (!s) continue;
    let listed = false, lastEv = -1e9, lastSlow = -1e9;
    for (let k = 1; k < s.t.length; k++) {
      if (!listed && s.t[k]! - p.createdAt >= 1800 && s.qReal[k]! >= 120) listed = true;
      if (!listed) continue;
      if (s.qReal[k]! >= 60 || s.qReal[k - 1]! >= 60) listedMonths5 += 300 / (30 * 86400);
      const highFirst = s.c[k]! < s.o[k]!;
      const peak = Math.max(s.h[k - 1]!, s.o[k]!, highFirst ? s.h[k]! : 0);
      const drop = 1 - s.l[k]! / peak;
      const qPk = qRealAt(p, peak), qLow = qRealAt(p, s.l[k]!);
      const depthDrop = qPk > 0 ? 1 - qLow / qPk : 0;
      if ((drop >= dropP || depthDrop >= dropQ) && qPk >= 60 && k - lastEv >= 12) {
        ev5++;
        if (drop < dropP) ev5Depth++;
        ev5Pools.add(p.short);
        ev5List.push({ pool: p.short, t: s.t[k]!, drop, qPeak: qPk });
        lastEv = k;
      }
      // slow collapse: -70% from the 1-hour max, without a 5-min trigger in that hour
      let h1 = 0;
      for (let j = Math.max(0, k - 12); j <= k; j++) h1 = Math.max(h1, s.h[j]!);
      if (1 - s.l[k]! / h1 >= dropP && k - lastEv >= 12 && k - lastSlow >= 12 && qRealAt(p, h1) >= 60) {
        slow5++;
        lastSlow = k;
      }
    }
  }

  // ---------------------------------------------------------------- D1/D2 on 1m (3 d) with slot TWAP
  const ev1: Record<PathModel, number> = { smooth: 0, jump: 0 };
  let ev1Spot = 0, listedMonths1 = 0;
  const settle: { model: PathModel; pool: string; x: number; xPlus5m: number; tierQ: number; rel1h: number; pre5m: number }[] = [];
  // D3 accumulators: key `${model}|${L}|${side}` -> {starts, liqs, bad[K], short[K]}
  const d3: Record<string, { starts: number; liqs: number; bad: number[]; sf: number[][]; events: Set<string>; badEvents: Set<string>[] }> = {};
  const ratioCache = new Map<string, ReturnType<typeof ratios>>();
  for (const p of pools) {
    const s = p.m1;
    if (!s || s.t.length < 30) continue;
    const n = s.t.length;
    let firstListed = -1;
    for (let i = 0; i < n; i++) if (s.t[i]! - p.createdAt >= 1800 && s.qReal[i]! >= 120) { firstListed = i; break; }
    if (firstListed < 0) continue;
    for (let i = firstListed; i < n; i++) if (s.qReal[i]! >= 60) listedMonths1 += 60 / (30 * 86400);
    // spot-only 1m count
    {
      let last = -1e9;
      for (let i = Math.max(firstListed, 5); i < n; i++) {
        let pk = 0;
        for (let j = i - 5; j < i; j++) pk = Math.max(pk, s.h[j]!);
        pk = Math.max(pk, s.c[i]! < s.o[i]! ? s.h[i]! : s.o[i]!);
        if (1 - s.l[i]! / pk >= dropP && qRealAt(p, pk) >= 60 && i - last >= 60) {
          ev1Spot++;
          last = i;
        }
      }
    }
    for (const model of ["jump", "smooth"] as PathModel[]) {
      const path = buildPath(s, model);
      const tw = twapSeries(path, Number(P.twapWindowSlots));
      const len = tw.length;
      // Settling scan on TWAP sampled every 14 slots (3 s), 5-min max via monotone deque
      const step = 2, win = Math.round(Number(P.settleWindowSlots) / step);
      const dq: number[] = [];
      let lastEv = -1e9;
      for (let j = firstListed * S, idx = 0; j < len; j += step, idx++) {
        while (dq.length && tw[dq[dq.length - 1]!]! <= tw[j]!) dq.pop();
        dq.push(j);
        while (dq[0]! < j - win * step) dq.shift();
        const pk = tw[dq[0]!]!;
        const qPk = qRealAt(p, pk);
        const minute = Math.floor(j / S);
        if (qPk < 60) continue;
        const dp = 1 - tw[j]! / pk;
        const dqr = 1 - qRealAt(p, tw[j]!) / qPk;
        if ((dp >= dropP || dqr >= dropQ) && j - lastEv >= 60 * S) {
          ev1[model]++;
          lastEv = j;
          const jf = Math.min(len - 1, j + 10);
          const j5 = Math.min(len - 1, j + 5 * S);
          const pre1h = Math.max(0, j - 60 * S), pre5 = Math.max(0, j - 5 * S);
          settle.push({ model, pool: p.short, x: tw[jf]! / pk, xPlus5m: tw[j5]! / pk, tierQ: qPk, rel1h: tw[jf]! / tw[pre1h]!, pre5m: tw[j]! / tw[pre5]! });
          void minute;
        }
      }
      // D3: liquidation gaps
      const nMin = n;
      const mnT = new Float64Array(nMin), mxT = new Float64Array(nMin);
      for (let i = 0; i < nMin; i++) {
        let a = Infinity, b = 0;
        for (let j = i * S; j < i * S + S; j++) {
          a = Math.min(a, tw[j]!);
          b = Math.max(b, tw[j]!);
        }
        mnT[i] = a;
        mxT[i] = b;
      }
      for (let i0 = Math.max(firstListed, 1); i0 < nMin - 1; i0 += 5) {
        const q0 = s.qReal[i0]!;
        if (q0 < 120) continue;
        const L = maxLeverage(BigInt(Math.round(q0 * 1e9)), P);
        if (L === 0n) continue;
        const tierQ = L === 10n ? 1500 : L === 5n ? 400 : 120;
        const ck = `${L}`;
        if (!ratioCache.has(ck)) ratioCache.set(ck, ratios(L, tierQ * 3, P));
        const R = ratioCache.get(ck)!;
        const j0 = i0 * S + S - 1;
        const pe = tw[j0]!;
        for (const side of ["long", "short"] as const) {
          const key = `${model}|${L}|${side}`;
          const A = (d3[key] ??= { starts: 0, liqs: 0, bad: KS.map(() => 0), sf: KS.map(() => []), events: new Set(), badEvents: KS.map(() => new Set<string>()) });
          A.starts++;
          const liq = pe * R[side]!.liq, zero = pe * R[side]!.zero;
          let hit = -1;
          for (let i = i0 + 1; i < Math.min(nMin, i0 + 1 + 360); i++) {
            if (side === "long" ? mnT[i]! <= liq : mxT[i]! >= liq) {
              for (let j = i * S; j < i * S + S; j++) if (side === "long" ? tw[j]! <= liq : tw[j]! >= liq) { hit = j; break; }
              break;
            }
          }
          if (hit < 0) continue;
          A.liqs++;
          const evKey = `${p.short}|${Math.floor(hit / S / 5)}`; // one "event" = same pool, same 5-min bucket
          A.events.add(evKey);
          KS.forEach((K, ki) => {
            const jf = Math.min(len - 1, hit + K);
            const fill = tw[jf]!;
            const bad = side === "long" ? fill < zero : fill > zero;
            if (bad) {
              A.bad[ki]!++;
              A.badEvents[ki]!.add(evKey);
              // shortfall as a share of the position's collateral after fees
              const c = R[side]!.c;
              const L_ = Number(L);
              const pnlPerC0 = (side === "long" ? fill / pe - 1 : 1 - fill / pe) * L_;
              A.sf[ki]!.push(-(c + pnlPerC0) / c);
            }
          });
        }
      }
    }
  }

  const evRows: (string | number)[][] = [
    ["5m candles, 30 d, spot extremes (upper bound)", fx(listedMonths5, 2), ev5, fx(ev5 / Math.max(listedMonths5, 1e-9), 2), `${ev5Pools.size} pools; ${ev5Depth} by depth only`],
    ["1m candles, 3 d, spot extremes", fx(listedMonths1, 2), ev1Spot, fx(ev1Spot / Math.max(listedMonths1, 1e-9), 2), ""],
    ["1m candles, 3 d, 30 s TWAP, jump path", fx(listedMonths1, 2), ev1.jump, fx(ev1.jump / Math.max(listedMonths1, 1e-9), 2), ""],
    ["1m candles, 3 d, 30 s TWAP, smooth path", fx(listedMonths1, 2), ev1.smooth, fx(ev1.smooth / Math.max(listedMonths1, 1e-9), 2), ""],
    ["slow collapse: −70% within 1 h, no 5-min trigger (5m, 30 d)", fx(listedMonths5, 2), slow5, fx(slow5 / Math.max(listedMonths5, 1e-9), 2), "no Settling; longs are liquidated on the way down"],
  ];
  out.push("#### D1. Settling triggers per listed pool-month (listed = was ≥120 SOL Q_real ≥30 min after migration; counted while Q_real at the 5-min peak ≥ 60)\n");
  out.push(mdTable(["method", "listed pool-months", "events", "events per pool-month", "note"], evRows));
  json.D1 = { evRows, ev5List };

  // D2 payoffs at settlement, jump model events
  const evs = settle.filter((e) => e.model === "jump");
  const xs = evs.map((e) => e.x);
  const payRows: (string | number)[][] = [];
  for (const L of [1n, 3n, 5n, 10n]) {
    // entry at the 5-min TWAP peak (worst case for longs, best for shorts) and 1 h before the trigger
    const one = (entry: "peak" | "1h", side: "long" | "short") => {
      const vals = evs.map((e) => {
        const rel = entry === "peak" ? e.x : e.rel1h; // settlement TWAP / entry price
        const depth = 1_000_000_000_000n;
        const c0 = 1_000_000_000n;
        const o = computeOpen({ side, collateral: c0, leverage: L, priceX18: PX, depth }, DEFAULT_PARAMS);
        const pos = { side, size: o.size, entryPriceX18: PX, collateral: o.collateral, initialCollateral: c0, entryNotional: o.entryNotional, borrowIndexX18: 0n };
        const lmax = L < 3n ? 3n : L;
        const liq = Number(liquidationPriceX18(pos, lmax, DEFAULT_PARAMS)) / Number(PX);
        if (side === "long" && liq > 0 && rel <= liq) return -1; // liquidated on the way down, nothing back
        if (side === "short" && rel >= liq) return -1;
        const cl = computeClose({ pos, priceX18: BigInt(Math.round(Number(PX) * rel)), depth, borrowIndexNowX18: 0n }, DEFAULT_PARAMS);
        return Number(cl.payout - c0) / 1e9;
      });
      return `${pct(quantile(vals, 0.5), 0)} (${pct(Math.min(...vals), 0)} … ${pct(Math.max(...vals), 0)})`;
    };
    payRows.push([`${L}x`, one("peak", "long"), one("peak", "short"), one("1h", "long"), one("1h", "short")]);
  }
  out.push(`\n#### D2. Settlement price and payoffs (1m TWAP events, jump path; n = ${evs.length})\n`);
  out.push(
    `Settlement TWAP / 5-min TWAP peak: median ${fx(quantile(xs, 0.5), 3)} (range ${fx(Math.min(...xs), 3)}–${fx(Math.max(...xs), 3)}); TWAP 5 min later / peak: median ${fx(quantile(evs.map((e) => e.xPlus5m), 0.5), 3)}. Return on collateral (payout/c₀ − 1), median (min … max) over events; −100% = liquidated before settlement.\n`,
  );
  out.push(mdTable(["leverage", "long opened at the 5-min peak", "short opened at the 5-min peak", "long opened 1 h before", "short opened 1 h before"], payRows));
  json.D2 = { settle, payRows };

  // pool cost per Settling event if the short side was full at the OI cap (an insider shorting before a rug)
  const shortRows: (string | number)[][] = [];
  const shortJson: any[] = [];
  for (const E of [500, 5000]) {
    const losses: number[] = [];
    for (const e of evs) {
      const depthL = BigInt(Math.round(e.tierQ * 1e9));
      const lMax = maxLeverage(depthL, P);
      const L = lMax === 0n ? 3n : lMax;
      const N = Math.min(0.03 * e.tierQ, 0.05 * E);
      let left = N, pay = 0;
      while (left > 1e-9) {
        const nPos = Math.min(left, 5 * Number(L));
        const c0 = BigInt(Math.round((nPos / Number(L)) * 1e9));
        const o = computeOpen({ side: "short", collateral: c0, leverage: L, priceX18: PX, depth: depthL }, P);
        const pos = { side: "short" as const, size: o.size, entryPriceX18: PX, collateral: o.collateral, initialCollateral: c0, entryNotional: o.entryNotional, borrowIndexX18: 0n };
        const cl = computeClose({ pos, priceX18: BigInt(Math.round(Number(PX) * e.x)), depth: BigInt(Math.round(Math.max(0, (e.tierQ + 17.58) * Math.sqrt(e.x) - 17.58) * 1e9)), borrowIndexNowX18: 0n }, P);
        pay += Number(cl.payout - c0) / 1e9;
        left -= nPos;
      }
      losses.push(pay);
    }
    const meanLoss = losses.reduce((a, x) => a + x, 0) / Math.max(1, evs.length);
    const rate1 = ev1.jump / Math.max(listedMonths1, 1e-9), rate5 = ev5 / Math.max(listedMonths5, 1e-9);
    shortRows.push([E, evs.length, fx(quantile(losses, 0.5), 2), fx(Math.max(...losses), 2), pct(quantile(losses, 0.5) / E, 2), `${fx(meanLoss * rate5, 1)} / ${fx(meanLoss * rate1, 1)}`]);
    shortJson.push({ E, n: evs.length, median: quantile(losses, 0.5), max: Math.max(...losses), meanLoss, rate1, rate5 });
  }
  out.push("\n#### D2b. What the pool pays at a Settling event if the short side was full (OI cap, tier L_max, entry at the 5-min peak)\n");
  out.push(mdTable(["pool equity", "events", "median payout to shorts (SOL)", "max (SOL)", "median as % of pool", "expected per listed market-month (SOL), at the 5m-30d / 1m-TWAP-3d event rate"], shortRows));
  json.D2b = shortJson;

  // D3 table
  const d3Rows: (string | number)[][] = [];
  for (const L of [3, 5, 10])
    for (const side of ["long", "short"]) {
      const J = d3[`jump|${L}|${side}`], Sm = d3[`smooth|${L}|${side}`];
      if (!J) continue;
      d3Rows.push([
        `${L}x (${L === 10 ? "≥1500" : L === 5 ? "400–1500" : "120–400"})`,
        side,
        J.starts,
        pct(J.liqs / J.starts, 1),
        ...KS.map((_, ki) => `${pct(J.bad[ki]! / Math.max(1, J.liqs), 1)}${Sm ? ` / ${pct(Sm.bad[ki]! / Math.max(1, Sm.liqs), 1)}` : ""}`),
        `${J.events.size} / ${KS.map((_, ki) => J.badEvents[ki]!.size).join(", ")}`,
        `${pct(quantile(J.sf[1]!, 0.5), 0)} / ${pct(quantile(J.sf[4]!, 0.5), 0)}`,
      ]);
    }
  out.push("\n#### D3. Liquidations that gap past zero equity (bad debt), by tier and keeper latency K (positions at the tier's L_max opened every 5 min, 6 h horizon)\n");
  out.push("Each cell: share of liquidations with value < 0, jump path / smooth path. Liquidation and fill both at the 30 s TWAP.\n");
  out.push(mdTable(["tier (Q_real)", "side", "starts", "liquidated within 6 h", ...KS.map((k) => `K=${k} (${(k * 0.214).toFixed(k < 47 ? 1 : 0)} s)`), "distinct liquidation events / with bad debt at K=2,10,47,140,1400 (jump)", "median shortfall / collateral, K=10 / K=1400"], d3Rows));
  json.D3 = Object.fromEntries(Object.entries(d3).map(([k, v]) => [k, { starts: v.starts, liqs: v.liqs, bad: v.bad, events: v.events.size, badEvents: v.badEvents.map((x) => x.size) }]));
  return { md: out.join("\n"), json };
}
