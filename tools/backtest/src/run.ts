/**
 * Phase 0 backtest: run every analysis on the cached data and write data/results.md + data/results.json.
 *   tsx src/run.ts            # everything
 *   tsx src/run.ts A B D      # a subset (C is the slow one, ~minutes)
 *   QUICK=1 tsx src/run.ts C  # thin parameter grid for a smoke test
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runA } from "./analysisA";
import { runB } from "./analysisB";
import { calibrateWick, runC, runCResolution, runCSensitivity } from "./analysisC";
import { runD } from "./analysisD";
import { DATA, fx, loadUniverse, mdTable, pct, quantile, tierOf } from "./lib/data";

const want = new Set(process.argv.slice(2).map((s) => s.toUpperCase()));
const all = want.size === 0;
const { u, pools, missing } = loadUniverse();
const md: string[] = [];
const json: any = { nowTs: u.nowTs, pools: pools.length, missing };

// ---------------------------------------------------------------- data summary
{
  const rows: (string | number)[][] = [];
  let d5 = 0, d1 = 0;
  for (const p of pools) {
    const days5 = p.m5 ? (p.m5.t.length * 300) / 86400 : 0;
    const days1 = p.m1 ? (p.m1.t.length * 60) / 86400 : 0;
    d5 += days5;
    d1 += days1;
    const fill5 = p.m5 ? 1 - p.m5.filled.reduce((a, x) => a + x, 0) / p.m5.t.length : 0;
    let mx = 0, mn = Infinity, maxDD = 0, pk = 0;
    if (p.m5)
      for (let i = 0; i < p.m5.t.length; i++) {
        mx = Math.max(mx, p.m5.qReal[i]!);
        mn = Math.min(mn, p.m5.qReal[i]!);
        // closes, not lows: the first PumpSwap candle's low is the pool-creation price, not a trade
        pk = Math.max(pk, p.m5.c[i]!);
        maxDD = Math.max(maxDD, 1 - p.m5.c[i]! / pk);
      }
    rows.push([
      `\`${p.short}\``,
      p.group,
      fx(p.qRealNow, 0),
      tierOf(p.qRealNow),
      fx(days5, 1),
      pct(fill5, 0),
      `${fx(mn, 0)}–${fx(mx, 0)}`,
      pct(maxDD, 0),
      fx((p.pLast / p.pNow - 1) * 100, 2) + "%",
    ]);
  }
  rows.sort((a, b) => Number(b[2]) - Number(a[2]));
  md.push("### Data: pools in the sample\n");
  md.push(
    `${pools.length} pools loaded (${missing.length} not fetched). 5m coverage ${fx(d5, 1)} pool-days, 1m coverage ${fx(d1, 1)} pool-days.\n`,
  );
  md.push(
    mdTable(
      ["pool", "group", "Q_real now (SOL)", "tier now", "5m days", "5m buckets with trades", "Q_real range over window (constant product)", "max drawdown in window (5m closes)", "last 1m close vs on-chain price"],
      rows,
    ),
  );
  json.summary = { d5, d1, groups: pools.reduce((a: any, p) => ((a[p.group] = (a[p.group] ?? 0) + 1), a), {}), rows };
  const qs = pools.map((p) => p.pLast / p.pNow - 1);
  json.priceCheck = { median: quantile(qs.map(Math.abs), 0.5), max: Math.max(...qs.map(Math.abs)) };
}

const t0 = Date.now();
if (all || want.has("A")) {
  const a = runA(pools);
  md.push("\n### A. TWAP vs spot\n", a.md);
  json.A = a.json;
  console.log(`A done ${(Date.now() - t0) / 1000}s`);
}
if (all || want.has("B")) {
  const b = runB(pools, u);
  md.push("\n### B. Manipulation cost\n", b.md);
  json.B = b.json;
  console.log(`B done ${(Date.now() - t0) / 1000}s`);
}
if (all || want.has("C")) {
  const wick = calibrateWick(pools);
  json.wick = wick;
  md.push("\n### C. Pool P&L simulation\n");
  md.push(`TWAP wick calibration on 1m data (${wick.buckets} five-minute buckets at Q_real ≥ 120): the 30 s TWAP reaches ${pct(wick.jump, 0)} (jump path) / ${pct(wick.smooth, 0)} (smooth path) of the spot wick beyond max/min(open, close). Inside a single 1m candle the TWAP reaches ${pct(wick.m1Jump, 0)} of the wick (jump path). C uses κ = ${fx(wick.jump, 2)} on 5m candles (jump, the larger); a κ = 1 row shows raw spot wicks.\n`);
  const c = runC(pools, { quick: !!process.env.QUICK, wick: wick.jump });
  md.push(c.md);
  json.C = c.json;
  console.log(`C done ${(Date.now() - t0) / 1000}s`);
  const cs = runCSensitivity(pools, wick.jump);
  md.push("\n", cs.md);
  json.C3 = cs.json;
  const cr = runCResolution(pools, wick.jump, wick.m1Jump, u.since1m);
  md.push("\n", cr.md);
  json.C4 = cr.json;
  console.log(`C3 done ${(Date.now() - t0) / 1000}s`);
}
if (all || want.has("D")) {
  const d = runD(pools);
  md.push("\n### D. Rugs and liquidation gaps\n", d.md);
  json.D = d.json;
  console.log(`D done ${(Date.now() - t0) / 1000}s`);
}
const suffix = all ? "" : `-${[...want].join("")}`;
writeFileSync(join(DATA, `results${suffix}.md`), md.join("\n") + "\n");
writeFileSync(join(DATA, `results${suffix}.json`), JSON.stringify(json, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1));
console.log(`wrote data/results${suffix}.md`);
