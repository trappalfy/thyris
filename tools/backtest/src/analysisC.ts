/**
 * C. Pool P&L simulation with default limits: momentum, contrarian, random populations over a parameter
 * grid, plus a perfect-foresight stress (all OI on the winning side every time). See sim.ts for the model.
 */
import { DEFAULT_PARAMS, type ProtocolParams } from "@thyris/core";
import { type PoolData, fx, mdTable, pct, quantile } from "./lib/data";
import { type PathModel, buildPath, twapSeries } from "./lib/path";
import { type SimConfig, type SimResult, defaultConfig, simulate } from "./sim";

/**
 * Calibrate how much of a 5m candle's spot wick the 30 s TWAP actually reaches, using the 1m data:
 * for each 5-min bucket, TWAP excursion beyond max(o,c) (or below min(o,c)) / spot excursion, wick-weighted.
 */
export function calibrateWick(pools: PoolData[]): Record<PathModel, number> & { buckets: number; m1Jump: number } {
  const num: Record<PathModel, number> = { smooth: 0, jump: 0 };
  let den = 0, buckets = 0, num1 = 0, den1 = 0;
  for (const p of pools) {
    const s1 = p.m1;
    if (!s1 || !p.m5) continue;
    const idx = new Map<number, number>();
    for (let i = 0; i < s1.t.length; i++) idx.set(s1.t[i]!, i);
    for (const model of ["jump", "smooth"] as PathModel[]) {
      const path = buildPath(s1, model);
      const tw = twapSeries(path, 140);
      if (model === "jump")
        for (let i = 1; i < s1.t.length; i++) {
          if (s1.qReal[i]! < 120) continue;
          const top = Math.max(s1.o[i]!, s1.c[i]!), bot = Math.min(s1.o[i]!, s1.c[i]!);
          let tH = 0, tL = Infinity;
          for (let j = i * 280; j < i * 280 + 280; j++) {
            tH = Math.max(tH, tw[j]!);
            tL = Math.min(tL, tw[j]!);
          }
          const wu = (s1.h[i]! - top) / top, wd = (bot - s1.l[i]!) / bot;
          if (wu > 0.005) { num1 += Math.max(0, (tH - top) / top); den1 += wu; }
          if (wd > 0.005) { num1 += Math.max(0, (bot - tL) / bot); den1 += wd; }
        }
      for (let i0 = 1; i0 + 5 <= s1.t.length; i0++) {
        if (s1.t[i0]! % 300 !== 0 || s1.qReal[i0]! < 120) continue;
        const o = s1.o[i0]!, c = s1.c[i0 + 4]!;
        let H = 0, L = Infinity, tH = 0, tL = Infinity;
        for (let i = i0; i < i0 + 5; i++) {
          H = Math.max(H, s1.h[i]!);
          L = Math.min(L, s1.l[i]!);
        }
        for (let j = i0 * 280; j < (i0 + 5) * 280; j++) {
          tH = Math.max(tH, tw[j]!);
          tL = Math.min(tL, tw[j]!);
        }
        const top = Math.max(o, c), bot = Math.min(o, c);
        const wu = (H - top) / top, wd = (bot - L) / bot;
        if (wu > 0.005) {
          num[model] += Math.max(0, (tH - top) / top);
          if (model === "jump") den += wu;
        }
        if (wd > 0.005) {
          num[model] += Math.max(0, (bot - tL) / bot);
          if (model === "jump") den += wd;
        }
        if (model === "jump") buckets++;
      }
    }
  }
  return { smooth: num.smooth / den, jump: num.jump / den, buckets, m1Jump: num1 / den1 };
}

function grid(pop: "momentum" | "contrarian", equity0: number, params: ProtocolParams, lev: "max" | "2x" = "max"): SimConfig[] {
  const out: SimConfig[] = [];
  for (const lookback of [1, 3, 12])
    for (const threshold of [0.05, 0.1, 0.2])
      for (const [tp, sl] of [[0.1, 0.05], [0.25, 0.1], [0.5, 0.2], [null, null]] as [number | null, number | null][])
        for (const holdSteps of [12, 72, 288])
          out.push(
            defaultConfig({
              name: `${pop} lb${lookback} x${threshold} tp${tp ?? "-"} sl${sl ?? "-"} h${holdSteps} ${lev}`,
              lev,
              population: pop,
              lookback,
              threshold,
              tp,
              sl,
              holdSteps,
              equity0,
              params,
            }),
          );
  return out;
}

function randomGrid(equity0: number, params: ProtocolParams, lev: "max" | "2x" = "max"): SimConfig[] {
  const out: SimConfig[] = [];
  for (const [tp, sl] of [[0.1, 0.05], [0.25, 0.1], [0.5, 0.2], [null, null]] as [number | null, number | null][])
    for (const holdSteps of [12, 72, 288])
      for (const seed of [1, 2, 3])
        out.push(defaultConfig({ name: `random tp${tp ?? "-"} sl${sl ?? "-"} h${holdSteps} s${seed} ${lev}`, population: "random", tp, sl, holdSteps, seed, equity0, params, lev }));
  return out;
}

function oracleGrid(equity0: number, params: ProtocolParams): SimConfig[] {
  const out: SimConfig[] = [];
  for (const holdSteps of [12, 72, 288])
    for (const lev of ["max", "1x"] as const)
      out.push(defaultConfig({ name: `oracle h${holdSteps} ${lev}`, population: "oracle", holdSteps, lev, equity0, params }));
  return out;
}

function oracleDirGrid(equity0: number, params: ProtocolParams): SimConfig[] {
  const out: SimConfig[] = [];
  for (const holdSteps of [12, 72, 288])
    for (const lev of ["max", "1x"] as const)
      out.push(defaultConfig({ name: `winning side h${holdSteps} ${lev}`, population: "oracleDir", holdSteps, lev, equity0, params }));
  return out;
}

function summarize(label: string, rs: SimResult[]): (string | number)[] {
  const pnl = rs.map((r) => r.poolPnlPct);
  const worst = rs.map((r) => r.worstDay / r.config.equity0);
  const dd = rs.map((r) => r.maxDDPct);
  const closes = rs.reduce((a, r) => a + Object.values(r.closes).reduce((x, y) => x + y, 0), 0);
  const caps = rs.reduce((a, r) => a + r.capHits, 0);
  const capCut = rs.reduce((a, r) => a + r.capCutCount, 0);
  const liqs = rs.reduce((a, r) => a + r.liqs, 0);
  const bd = rs.reduce((a, r) => a + r.badDebtCount, 0);
  const bdSol = rs.map((r) => r.badDebtSol);
  return [
    label,
    rs.length,
    `${pct(quantile(pnl, 0.5))}`,
    `${pct(quantile(pnl, 0.05))} / ${pct(Math.min(...pnl))}`,
    `${pct(quantile(pnl, 0.95))}`,
    `${pct(rs.filter((r) => r.poolPnl < 0).length / rs.length, 0)}`,
    `${pct(quantile(worst, 0.5))} / ${pct(Math.min(...worst))}`,
    `${pct(quantile(dd, 0.5))} / ${pct(Math.max(...dd))}`,
    `${fx(rs.reduce((a, r) => a + r.positions, 0) / rs.length, 0)}`,
    `${pct(caps / Math.max(1, closes), 2)} (+${capCut})`,
    `${pct(liqs / Math.max(1, closes), 1)}`,
    `${bd} / ${fx(quantile(bdSol, 0.5), 2)} / ${fx(Math.max(...bdSol), 2)}`,
  ];
}

const HEAD = [
  "population",
  "runs",
  "30-day pool P&L, median",
  "p5 / worst",
  "p95",
  "runs losing",
  "worst day, median / worst",
  "max drawdown, median / worst",
  "positions per run",
  "profit-cap closes (+ capped settlements)",
  "liquidations / closes",
  "bad-debt events / median SOL / max SOL",
];

export function runC(pools: PoolData[], opts: { equities?: number[]; quick?: boolean; wick: number } ) {
  const out: string[] = [];
  const json: any = { runs: [] as any[] };
  const equities = opts.equities ?? [500, 5000];
  const t0 = Date.now();
  const W = opts.wick;
  for (const E of equities) {
    const P = DEFAULT_PARAMS;
    const withWick = (cs: SimConfig[], w: number) => cs.map((c) => ({ ...c, wickScale: w }));
    const groups: [string, SimConfig[]][] = [
      ["momentum, L_max", withWick(grid("momentum", E, P), W)],
      ["momentum, 2x", withWick(grid("momentum", E, P, "2x"), W)],
      ["contrarian, L_max", withWick(grid("contrarian", E, P), W)],
      ["contrarian, 2x", withWick(grid("contrarian", E, P, "2x"), W)],
      ["random, L_max", withWick(randomGrid(E, P), W)],
      ["random, 2x", withWick(randomGrid(E, P, "2x"), W)],
      ["all three, raw spot wicks (κ = 1)", withWick([...grid("momentum", E, P), ...grid("contrarian", E, P), ...randomGrid(E, P)].filter((_, i) => i % 4 === 0), 1)],
      ["stress: all OI on the winning side", withWick(oracleDirGrid(E, P), W)],
      ["stress: perfect foresight, best exit", withWick(oracleGrid(E, P), W)],
    ];
    const rows: (string | number)[][] = [];
    const all: Record<string, SimResult[]> = {};
    for (const [label, cfgs] of groups) {
      const sel = opts.quick ? cfgs.filter((_, i) => i % 9 === 0) : cfgs;
      const rs = sel.map((c) => simulate(pools, c));
      all[label] = rs;
      rows.push(summarize(label, rs));
      for (const r of rs) json.runs.push({ E, label, ...r, config: { ...r.config } });
    }
    out.push(`#### C${E === 500 ? 1 : 2}. Pool equity ${E} SOL, all ${pools.filter((p) => p.m5).length} markets share the pool, default parameters, keeper latency 10 slots, TWAP wick factor κ = ${fx(W, 2)}\n`);
    out.push(mdTable(HEAD, rows));
    for (const label of ["stress: all OI on the winning side", "stress: perfect foresight, best exit"]) {
      const or = all[label]!;
      out.push(`\n${label} (equity ${E} SOL):\n`);
      out.push(
        mdTable(
          ["run", "pool P&L", "trader P&L", "fees to pool", "worst day", "days until pool −50%", "positions", "TP closes", "profit-cap closes", "capped settlements", "liquidations", "Settling events", "peak locked OI (SOL)"],
          or.map((r) => [
            r.name,
            `${fx(r.poolPnl, 1)} (${pct(r.poolPnlPct)})`,
            fx(r.traderPnl, 1),
            fx(r.feesToPool, 1),
            `${fx(r.worstDay, 1)} (${pct(r.worstDay / E)})`,
            r.daysTo50 === null ? "never" : fx(r.daysTo50, 1),
            r.positions,
            r.closes["takeProfit"] ?? 0,
            r.capHits,
            r.capCutCount,
            r.liqs,
            r.settleEvents,
            fx(r.peakLocked, 1),
          ]),
        ),
      );
      const agg: Record<string, number> = {};
      for (const r of or) for (const [k, v] of Object.entries(r.perMarket)) agg[k] = (agg[k] ?? 0) + v / or.length;
      const top = Object.entries(agg).sort((a, b) => a[1] - b[1]).slice(0, 6);
      out.push(`\nMarkets contributing most (mean pool P&L per run, SOL): ${top.map(([k, v]) => `\`${k}\` ${fx(v, 1)}`).join(", ")}\n`);
      json[`byMarket|${label}|${E}`] = agg;
    }
    // where the pool's P&L comes from, trader populations only (median over runs)
    const dec: (string | number)[][] = [];
    for (const [label, rs] of Object.entries(all)) {
      if (label.startsWith("stress") || label.startsWith("all three")) continue;
      dec.push([
        label,
        fx(quantile(rs.map((r) => r.poolPnl), 0.5), 1),
        fx(quantile(rs.map((r) => r.feesToPool), 0.5), 1),
        fx(quantile(rs.map((r) => r.liqRemainder), 0.5), 1),
        fx(quantile(rs.map((r) => r.poolPnl - r.feesToPool - r.liqRemainder), 0.5), 1),
      ]);
    }
    out.push(`\nWhere the pool's P&L comes from (median SOL over runs, equity ${E} SOL). "Liquidation remainder" is the equity still in a position when it is liquidated (≈ mmr·N − reward, with mmr = 0.5/L_max), which the pool keeps:\n`);
    out.push(mdTable(["population", "pool P&L", "fees to pool (70%)", "liquidation remainder", "trading P&L vs traders (rest)"], dec));
    const nonOr = Object.entries(all).filter(([k]) => !k.startsWith("stress") && !k.startsWith("all three")).flatMap(([, v]) => v).sort((a, b) => a.poolPnl - b.poolPnl).slice(0, 5);
    out.push(`\nFive worst trader-population runs (equity ${E} SOL):\n`);
    out.push(
      mdTable(
        ["run", "pool P&L", "fees to pool", "worst day", "max DD", "positions", "liquidations", "profit-cap closes"],
        nonOr.map((r) => [r.name, `${fx(r.poolPnl, 1)} (${pct(r.poolPnlPct)})`, fx(r.feesToPool, 1), fx(r.worstDay, 1), pct(r.maxDDPct), r.positions, r.liqs, r.capHits]),
      ),
    );
    out.push("");
  }
  json.elapsedSec = (Date.now() - t0) / 1000;
  const resid = Math.max(...json.runs.map((r: any) => Math.abs(r.conservationResidual)));
  const mism = json.runs.reduce((a: number, r: any) => a + r.liqCheckMismatch, 0);
  json.maxConservationResidual = resid;
  out.push(`Accounting check over ${json.runs.length} runs: max |pool + traders + treasury + keeper rewards| = ${resid.toExponential(2)} SOL; liquidations where @thyris/core equity() did not confirm liquidatable at the fill: ${mism}.\n`);
  return { md: out.join("\n"), json };
}

/** Sensitivity of the stress runs and a representative momentum run to OI_DEPTH_FRAC and MAX_PROFIT_MULT */
export function runCSensitivity(pools: PoolData[], wick: number) {
  const rows: (string | number)[][] = [];
  const json: any[] = [];
  for (const E of [500, 5000])
    for (const oi of ["0.01", "0.02", "0.03", "0.05"])
      for (const mult of [5n, 9n, 20n]) {
        const P: ProtocolParams = { ...DEFAULT_PARAMS, oiDepthFracE9: BigInt(Math.round(Number(oi) * 1e9)), maxProfitMult: mult };
        const dir = [12, 72, 288].map((h) => simulate(pools, defaultConfig({ name: `dir h${h}`, population: "oracleDir", holdSteps: h, lev: "max", equity0: E, params: P, wickScale: wick })));
        const wd = dir.reduce((a, r) => (r.worstDay < a.worstDay ? r : a));
        const best = [12, 72, 288].map((h) => simulate(pools, defaultConfig({ name: `best h${h}`, population: "oracle", holdSteps: h, lev: "max", equity0: E, params: P, wickScale: wick })));
        const wb = best.reduce((a, r) => (r.worstDay < a.worstDay ? r : a));
        const mom = simulate(pools, defaultConfig({ name: "momentum", population: "momentum", lookback: 3, threshold: 0.1, tp: 0.5, sl: 0.2, holdSteps: 72, equity0: E, params: P, wickScale: wick }));
        // the worst trader-population family in C1/C2: low-leverage momentum riding pumps with no stops
        const mom2 = [0.05, 0.1, 0.2].map((x) => simulate(pools, defaultConfig({ name: "momentum 2x", population: "momentum", lookback: 1, threshold: x, tp: null, sl: null, holdSteps: 288, lev: "2x", equity0: E, params: P, wickScale: wick })));
        const m2 = mom2.reduce((a, r) => (r.poolPnl < a.poolPnl ? r : a));
        const caps = dir.reduce((a, r) => a + r.capHits, 0) + best.reduce((a, r) => a + r.capHits, 0);
        rows.push([E, oi, `${mult}x`, pct(Math.min(...dir.map((r) => r.poolPnlPct))), pct(wd.worstDay / E), pct(wb.worstDay / E), wb.daysTo50 === null ? "never" : fx(wb.daysTo50, 1), caps, pct(mom.poolPnlPct), `${pct(m2.poolPnlPct)} (worst day ${pct(m2.worstDay / E)}, ${m2.capHits} cap closes)`]);
        json.push({ E, oi, mult: Number(mult), dirWorst: Math.min(...dir.map((r) => r.poolPnlPct)), dirWorstDay: wd.worstDay / E, bestWorstDay: wb.worstDay / E, bestDaysTo50: wb.daysTo50, caps, momentum: mom.poolPnlPct, momentum2x: m2.poolPnlPct, momentum2xWorstDay: m2.worstDay / E, momentum2xCaps: m2.capHits });
      }
  const md =
    "#### C3. Sensitivity to OI_DEPTH_FRAC and MAX_PROFIT_MULT (stress runs at L_max, holding 1 h / 6 h / 24 h; worst of the three)\n\n" +
    mdTable(["pool equity", "OI_DEPTH_FRAC", "MAX_PROFIT_MULT", "winning side: 30-day pool P&L", "winning side: worst day", "perfect foresight: worst day", "perfect foresight: days to −50%", "profit-cap closes (all stress runs)", "momentum L_max (15 min, 10%, TP 50%/SL 20%, 6 h): pool P&L", "momentum 2x, no stops, 24 h hold (worst of 5/10/20% triggers): pool P&L"], rows);
  return { md, json };
}

/** Same configs on the last 3 days: 5m candles vs 1m candles (each with its own TWAP wick factor). */
export function runCResolution(pools: PoolData[], wick5: number, wick1: number, fromTs: number) {
  const P = DEFAULT_PARAMS;
  const cfgs: [string, SimConfig][] = [];
  for (const pop of ["momentum", "contrarian"] as const)
    for (const [lb, x] of [[1, 0.05], [3, 0.1], [12, 0.2]] as [number, number][])
      for (const [tp, sl, h] of [[0.1, 0.05, 12], [0.5, 0.2, 72]] as [number, number, number][])
        cfgs.push([pop, defaultConfig({ name: `${pop} lb${lb} x${x} tp${tp} h${h}`, population: pop, lookback: lb, threshold: x, tp, sl, holdSteps: h, equity0: 500, params: P })]);
  for (const h of [12, 72]) for (const seed of [1, 2, 3]) cfgs.push(["random", defaultConfig({ name: `random h${h} s${seed}`, population: "random", tp: 0.25, sl: 0.1, holdSteps: h, seed, equity0: 500, params: P })]);
  for (const h of [12, 72]) cfgs.push(["stress: winning side", defaultConfig({ name: `dir h${h}`, population: "oracleDir", holdSteps: h, equity0: 500, params: P })]);
  const by: Record<string, { p5: number[]; p1: number[]; l5: number[]; l1: number[]; s5: number[]; s1: number[] }> = {};
  for (const [label, c] of cfgs) {
    const r5 = simulate(pools, { ...c, res: "m5", fromTs, wickScale: wick5 });
    const r1 = simulate(pools, { ...c, res: "m1", fromTs, wickScale: wick1 });
    const b = (by[label] ??= { p5: [], p1: [], l5: [], l1: [], s5: [], s1: [] });
    b.p5.push(r5.poolPnlPct); b.p1.push(r1.poolPnlPct);
    const cl = (r: SimResult) => Object.values(r.closes).reduce((a, x) => a + x, 0);
    b.l5.push(r5.liqs / Math.max(1, cl(r5))); b.l1.push(r1.liqs / Math.max(1, cl(r1)));
    b.s5.push(r5.settleEvents); b.s1.push(r1.settleEvents);
  }
  const rows = Object.entries(by).map(([k, b]) => [
    k,
    b.p5.length,
    `${pct(quantile(b.p5, 0.5))} / ${pct(quantile(b.p1, 0.5))}`,
    `${pct(Math.min(...b.p5))} / ${pct(Math.min(...b.p1))}`,
    `${pct(quantile(b.l5, 0.5))} / ${pct(quantile(b.l1, 0.5))}`,
    `${quantile(b.s5, 0.5)} / ${quantile(b.s1, 0.5)}`,
  ]);
  const md =
    `#### C4. Resolution check: the same configs on the last 3 days, 5m candles (κ = ${fx(wick5, 2)}) / 1m candles (κ = ${fx(wick1, 2)}), equity 500 SOL\n\n` +
    mdTable(["population", "configs", "3-day pool P&L, median (5m / 1m)", "worst (5m / 1m)", "liquidations / closes (5m / 1m)", "Settling events (5m / 1m)"], rows);
  return { md, json: by };
}
