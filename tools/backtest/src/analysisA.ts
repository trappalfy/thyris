/**
 * A. TWAP vs spot on 1m candles (last 3 days).
 * For each pool and path model we build a slot path, compute the trailing TWAP for several windows,
 * and measure: share of time opens are blocked by MAX_DEV, share of open requests delayed / expired
 * (REQUEST_TTL 140 slots), the TWAP lag in fast minutes, and the edge of "stale TWAP" trades
 * (open in the direction of spot when spot already leads TWAP by < MAX_DEV, close 1–2 min later).
 */
import { DEFAULT_PARAMS } from "@thyris/core";
import { type PoolData, TIERS, fx, mdTable, pct, quantile, tierOf } from "./lib/data";
import { type PathModel, SLOTS_PER_MIN, buildPath, checkTwapAgainstCore, twapSeries } from "./lib/path";

const S = SLOTS_PER_MIN;
const TTL = Number(DEFAULT_PARAMS.requestTtlSlots); // 140
const MIN_DELAY = Number(DEFAULT_PARAMS.minDelaySlots); // 2
export const WINDOWS = [70, 140, 280, 700]; // 15 s, 30 s, 60 s, 150 s
const DEVS = [0.02, 0.03, 0.05];

interface Acc {
  slots: number;
  blocked: Record<string, number>; // key `${W}|${dev}`
  delayed: Record<string, number>;
  expired: Record<string, number>;
  minutes: number;
  minutesAny: Record<string, number>;
  boundMinutes: number; // (H2-L2)/L2 > 3% over two adjacent candles: block *possible*
}
const newAcc = (): Acc => ({ slots: 0, blocked: {}, delayed: {}, expired: {}, minutes: 0, minutesAny: {}, boundMinutes: 0 });
const inc = (r: Record<string, number>, k: string, v = 1) => (r[k] = (r[k] ?? 0) + v);

export function runA(pools: PoolData[]) {
  const acc: Record<PathModel, Record<string, Acc>> = { smooth: {}, jump: {} };
  // lag in fast minutes, W=140: per model, bucket -> list of end-of-minute |dev| and max |dev|
  const lagEnd: Record<string, number[]> = {};
  const lagMax: Record<string, number[]> = {};
  const fastCount: Record<string, number> = {};
  // stale-TWAP edge, W=140, listable minutes
  const edge: Record<string, { r1: number[]; r2: number[]; w1: number[] }> = {};
  const perPool: { pool: string; tier: string; minutes: number; blockedJump: number; blockedSmooth: number; expiredJump: number }[] = [];
  let twapCheck = { relErr: 0, n: 0 };
  let listableMinutes = 0;

  for (const p of pools) {
    const s = p.m1;
    if (!s || s.t.length < 10) continue;
    const n = s.t.length;
    const listable = new Uint8Array(n);
    // listed: >= 30 min after pool creation and Q_real >= 120 SOL (we ignore hysteresis here)
    for (let i = 0; i < n; i++) listable[i] = s.t[i]! - p.createdAt >= 1800 && s.qReal[i]! >= 120 ? 1 : 0;
    let poolMin = 0, pBlockedJ = 0, pBlockedS = 0, pExpJ = 0, pSlots = 0;
    for (const model of ["smooth", "jump"] as PathModel[]) {
      const path = buildPath(s, model);
      for (const W of WINDOWS) {
        const tw = twapSeries(path, W);
        if (model === "jump" && W === 140 && n > 20) {
          for (const at of [Math.floor(path.length / 3), Math.floor((2 * path.length) / 3)]) {
            const chk = checkTwapAgainstCore(path, W, at);
            twapCheck.relErr = Math.max(twapCheck.relErr, chk.relErr);
            twapCheck.n++;
          }
        }
        const devs = W === 140 ? DEVS : [0.03];
        for (const D of devs) {
          const key = `${W}|${D}`;
          // blocked flags and next-unblocked index (backwards)
          const len = path.length;
          const blocked = new Uint8Array(len);
          for (let j = 0; j < len; j++) blocked[j] = Math.abs(path[j]! - tw[j]!) / tw[j]! > D ? 1 : 0;
          const nextOk = new Int32Array(len + 1);
          nextOk[len] = 2 ** 30; // "never unblocked"
          for (let j = len - 1; j >= 0; j--) nextOk[j] = blocked[j] ? nextOk[j + 1]! : j;
          for (let i = 1; i < n - 1; i++) {
            if (!listable[i]) continue;
            const tier = tierOf(s.qReal[i]!);
            const a = (acc[model][tier] ??= newAcc());
            const b = i * S;
            let any = 0;
            for (let j = b; j < b + S; j++) {
              if (blocked[j]) {
                inc(a.blocked, key);
                any = 1;
              }
              const first = j + MIN_DELAY;
              if (blocked[first]) inc(a.delayed, key);
              if (nextOk[first]! > j + TTL) inc(a.expired, key);
            }
            if (any) inc(a.minutesAny, key);
            if (W === 140 && D === 0.03) {
              a.slots += S;
              a.minutes++;
              if (model === "jump") {
                const H2 = Math.max(s.h[i - 1]!, s.h[i]!), L2 = Math.min(s.l[i - 1]!, s.l[i]!);
                if ((H2 - L2) / L2 > 0.03) a.boundMinutes++;
                listableMinutes++;
                poolMin++;
              }
              let bc = 0;
              for (let j = b; j < b + S; j++) bc += blocked[j]!;
              if (model === "jump") {
                pBlockedJ += bc;
                pSlots += S;
                for (let j = b; j < b + S; j++) if (nextOk[j + MIN_DELAY]! > j + TTL) pExpJ++;
              } else pBlockedS += bc;
            }
          }
        }
        if (W === 140) {
          for (let i = 1; i < n - 3; i++) {
            if (!listable[i]) continue;
            const r = Math.abs(s.c[i]! / s.o[i]! - 1);
            const range = s.h[i]! / s.l[i]! - 1;
            const bucket = r >= 0.2 ? "|Δ1m| ≥ 20%" : r >= 0.1 ? "|Δ1m| 10–20%" : r >= 0.05 ? "|Δ1m| 5–10%" : range >= 0.05 ? "range ≥ 5%, |Δ| < 5%" : null;
            if (bucket) {
              const end = i * S + S - 1;
              const k = `${model}|${bucket}`;
              (lagEnd[k] ??= []).push(Math.abs(path[end]! - tw[end]!) / tw[end]!);
              let mx = 0;
              for (let j = i * S; j < i * S + S; j++) mx = Math.max(mx, Math.abs(path[j]! - tw[j]!) / tw[j]!);
              (lagMax[k] ??= []).push(mx);
              if (model === "jump") fastCount[bucket] = (fastCount[bucket] ?? 0) + 1;
            }
            // stale-TWAP edge: at minute end, spot leads TWAP by dev; trader opens toward spot
            const e = i * S + S - 1;
            const dev = (path[e]! - tw[e]!) / tw[e]!;
            const ad = Math.abs(dev);
            const b2 = ad < 0.005 ? "0–0.5%" : ad < 0.01 ? "0.5–1%" : ad < 0.02 ? "1–2%" : ad <= 0.03 ? "2–3%" : null;
            if (!b2 || e + MIN_DELAY + 2 * S >= tw.length) continue;
            const sign = dev >= 0 ? 1 : -1;
            const open = tw[e + MIN_DELAY]!;
            const k2 = `${model}|${b2}`;
            const E = (edge[k2] ??= { r1: [], r2: [], w1: [] });
            E.r1.push(sign * (tw[e + MIN_DELAY + S]! / open - 1));
            E.r2.push(sign * (tw[e + MIN_DELAY + 2 * S]! / open - 1));
            // alternative rule: opens and voluntary closes fill at the worse of spot and TWAP for the trader
            const j0 = e + MIN_DELAY, j1 = e + MIN_DELAY + S;
            const openW = sign > 0 ? Math.max(path[j0]!, tw[j0]!) : Math.min(path[j0]!, tw[j0]!);
            const closeW = sign > 0 ? Math.min(path[j1]!, tw[j1]!) : Math.max(path[j1]!, tw[j1]!);
            E.w1.push(sign * (closeW / openW - 1));
          }
        }
      }
    }
    if (pSlots > 0)
      perPool.push({
        pool: p.short,
        tier: tierOf(p.qRealNow),
        minutes: poolMin,
        blockedJump: pBlockedJ / pSlots,
        blockedSmooth: pBlockedS / pSlots,
        expiredJump: pExpJ / pSlots,
      });
  }

  // ---------------------------------------------------------------- tables
  const out: string[] = [];
  const json: any = { listableMinutes, twapCheck, perPool };
  const tiersPresent = TIERS.filter((t) => acc.jump[t]);
  const all = (m: PathModel): Acc => {
    const a = newAcc();
    for (const t of tiersPresent) {
      const x = acc[m][t]!;
      a.slots += x.slots;
      a.minutes += x.minutes;
      a.boundMinutes += x.boundMinutes;
      for (const r of ["blocked", "delayed", "expired", "minutesAny"] as const) for (const [k, v] of Object.entries(x[r])) inc(a[r], k, v);
    }
    return a;
  };
  const rowsFor = (key: string) => {
    const rows: (string | number)[][] = [];
    for (const t of [...tiersPresent, "all listable"]) {
      const sm = t === "all listable" ? all("smooth") : acc.smooth[t]!;
      const jp = t === "all listable" ? all("jump") : acc.jump[t]!;
      rows.push([
        t,
        jp.minutes,
        `${pct((sm.blocked[key] ?? 0) / sm.slots)} / ${pct((jp.blocked[key] ?? 0) / jp.slots)}`,
        `${pct((sm.minutesAny[key] ?? 0) / sm.minutes)} / ${pct((jp.minutesAny[key] ?? 0) / jp.minutes)}`,
        pct(jp.boundMinutes / jp.minutes),
        `${pct((sm.delayed[key] ?? 0) / sm.slots)} / ${pct((jp.delayed[key] ?? 0) / jp.slots)}`,
        `${pct((sm.expired[key] ?? 0) / sm.slots, 2)} / ${pct((jp.expired[key] ?? 0) / jp.slots, 2)}`,
      ]);
    }
    return rows;
  };
  out.push("#### A1. MAX_DEV = 3%, TWAP 140 slots (30 s), by Q_real tier (listable minutes only)\n");
  out.push("Each cell: smooth-path model / jump-path model. \"Bound\" = share of minutes where the two-candle range exceeds 3%, i.e. a block is *possible* at all.\n");
  out.push(
    mdTable(
      ["Q_real tier (SOL)", "minutes", "time blocked", "minutes with any block", "bound: block possible", "requests delayed (first try)", "requests expired (TTL 140)"],
      rowsFor("140|0.03"),
    ),
  );
  json.A1 = rowsFor("140|0.03");

  // window / maxdev sensitivity (all listable)
  const sens: (string | number)[][] = [];
  for (const W of WINDOWS) {
    const devs = W === 140 ? DEVS : [0.03];
    for (const D of devs) {
      const key = `${W}|${D}`;
      const sm = all("smooth"), jp = all("jump");
      sens.push([
        `${W} (${(W * 0.214).toFixed(0)} s)`,
        pct(D, 0),
        `${pct((sm.blocked[key] ?? 0) / sm.slots)} / ${pct((jp.blocked[key] ?? 0) / jp.slots)}`,
        `${pct((sm.minutesAny[key] ?? 0) / sm.minutes)} / ${pct((jp.minutesAny[key] ?? 0) / jp.minutes)}`,
        `${pct((sm.delayed[key] ?? 0) / sm.slots)} / ${pct((jp.delayed[key] ?? 0) / jp.slots)}`,
        `${pct((sm.expired[key] ?? 0) / sm.slots, 2)} / ${pct((jp.expired[key] ?? 0) / jp.slots, 2)}`,
      ]);
    }
  }
  out.push("\n#### A2. Sensitivity to TWAP window and MAX_DEV (all listable minutes)\n");
  out.push(mdTable(["TWAP window (slots)", "MAX_DEV", "time blocked", "minutes with any block", "requests delayed", "requests expired"], sens));
  json.A2 = sens;

  // lag
  const lagRows: (string | number)[][] = [];
  for (const b of ["range ≥ 5%, |Δ| < 5%", "|Δ1m| 5–10%", "|Δ1m| 10–20%", "|Δ1m| ≥ 20%"]) {
    const se = lagEnd[`smooth|${b}`] ?? [], je = lagEnd[`jump|${b}`] ?? [];
    const sx = lagMax[`smooth|${b}`] ?? [], jx = lagMax[`jump|${b}`] ?? [];
    lagRows.push([
      b,
      fastCount[b] ?? 0,
      `${pct(quantile(se, 0.5))} / ${pct(quantile(je, 0.5))}`,
      `${pct(quantile(sx, 0.5))} / ${pct(quantile(jx, 0.5))}`,
      `${pct(quantile(sx, 0.9))} / ${pct(quantile(jx, 0.9))}`,
    ]);
  }
  out.push("\n#### A3. How far the 30 s TWAP lags spot in fast minutes (smooth / jump model)\n");
  out.push(mdTable(["minute type", "count", "lag at minute end, median", "max lag in minute, median", "max lag in minute, p90"], lagRows));
  json.A3 = lagRows;

  // edge
  const edgeRows: (string | number)[][] = [];
  for (const b of ["0–0.5%", "0.5–1%", "1–2%", "2–3%"]) {
    for (const m of ["smooth", "jump"] as PathModel[]) {
      const E = edge[`${m}|${b}`];
      if (!E) continue;
      const m1 = E.r1.reduce((a, x) => a + x, 0) / E.r1.length;
      const m2 = E.r2.reduce((a, x) => a + x, 0) / E.r2.length;
      const mw = E.w1.reduce((a, x) => a + x, 0) / E.w1.length;
      edgeRows.push([b, m, E.r1.length, pct(m1, 2), pct(quantile(E.r1, 0.5), 2), pct(E.r1.filter((x) => x > 0).length / E.r1.length, 0), pct(m2, 2), pct(mw, 2)]);
    }
  }
  out.push("\n#### A4. Stale-TWAP edge: open toward spot when spot leads TWAP by |dev| (under MAX_DEV), close at TWAP 1 or 2 min later\n");
  out.push("Gross of Thyris costs. Round-trip cost is 0.09% fee plus 2 × impact (0.1 × N/Q_real, max 0.3% each side).\n");
  out.push(mdTable(["|spot−TWAP| at entry", "model", "n", "mean edge, +1 min", "median, +1 min", "win rate", "mean edge, +2 min", "mean edge +1 min if fills use worse of spot/TWAP"], edgeRows));
  json.A4 = edgeRows;
  json.twapCheckMaxRelErr = twapCheck.relErr;
  return { md: out.join("\n"), json };
}
