/**
 * Load the cached universe and candles into regular, forward-filled grids, and reconstruct depth
 * with the constant-product approximation (canonical pools cannot add/remove LP after boost):
 *   Q_eff(t)  = Q_eff_now * sqrt(p(t) / p_ref)
 *   Q_real(t) = Q_eff(t) - boost          (boost = vqr + waiting fees, ~17.58 SOL, constant)
 * p_ref is the on-chain reserve price Q_eff/B read in the same slot as Q_eff_now. GeckoTerminal closes match it
 * within ~0.2–2% for most pools; the last 1m close is not used as the anchor because it can postdate the
 * snapshot (one pool dumped 35% later in the snapshot minute).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data");

export interface Series {
  step: number;
  t: Float64Array;
  o: Float64Array;
  h: Float64Array;
  l: Float64Array;
  c: Float64Array;
  /** volume in SOL (GeckoTerminal currency=token) */
  v: Float64Array;
  /** 1 if the bucket had no trades (forward-filled) */
  filled: Uint8Array;
  qEff: Float64Array;
  qReal: Float64Array;
}

export interface PoolData {
  pool: string;
  short: string;
  group: "established" | "young" | "collapsing";
  createdAt: number;
  qEffNow: number;
  qRealNow: number;
  boost: number;
  pNow: number;
  pRef: number;
  /** last GeckoTerminal 1m close (data check only) */
  pLast: number;
  decimals: number;
  m5: Series | null;
  m1: Series | null;
  calls: number;
}

export interface Universe {
  nowTs: number;
  since5m: number;
  since1m: number;
  pools: any[];
}

export const shortAddr = (a: string) => `${a.slice(0, 4)}…`;

function grid(raw: number[][], step: number, endTs: number, startTs: number | null): Omit<Series, "qEff" | "qReal"> | null {
  if (raw.length === 0) return null;
  const first = startTs ?? raw[0]![0]!;
  const t0 = Math.floor(first / step) * step;
  const t1 = Math.floor((endTs - 1) / step) * step;
  const n = Math.floor((t1 - t0) / step) + 1;
  if (n <= 0) return null;
  const s = {
    step,
    t: new Float64Array(n),
    o: new Float64Array(n),
    h: new Float64Array(n),
    l: new Float64Array(n),
    c: new Float64Array(n),
    v: new Float64Array(n),
    filled: new Uint8Array(n),
  };
  const map = new Map<number, number[]>();
  for (const r of raw) map.set(r[0]!, r);
  let prev = raw[0]![1]!;
  for (let i = 0; i < n; i++) {
    const ts = t0 + i * step;
    s.t[i] = ts;
    const r = map.get(ts);
    if (r && r[4]! > 0) {
      s.o[i] = r[1]!;
      s.h[i] = Math.max(r[2]!, r[1]!, r[4]!);
      s.l[i] = Math.min(r[3]!, r[1]!, r[4]!);
      s.c[i] = r[4]!;
      s.v[i] = r[5]!;
      prev = r[4]!;
    } else {
      s.o[i] = s.h[i] = s.l[i] = s.c[i] = prev;
      s.v[i] = 0;
      s.filled[i] = 1;
    }
  }
  return s;
}

function withDepth(s: Omit<Series, "qEff" | "qReal">, qEffNow: number, boost: number, pRef: number): Series {
  const n = s.t.length;
  const qEff = new Float64Array(n);
  const qReal = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    qEff[i] = qEffNow * Math.sqrt(s.c[i]! / pRef);
    qReal[i] = Math.max(0, qEff[i]! - boost);
  }
  return { ...s, qEff, qReal };
}

/** Q_eff at an arbitrary price (same constant-product mapping) */
export const qEffAt = (p: PoolData, price: number) => p.qEffNow * Math.sqrt(price / p.pRef);
export const qRealAt = (p: PoolData, price: number) => Math.max(0, qEffAt(p, price) - p.boost);

export function loadUniverse(): { u: Universe; pools: PoolData[]; missing: string[] } {
  const u: Universe = JSON.parse(readFileSync(join(DATA, "universe.json"), "utf8"));
  const pools: PoolData[] = [];
  const missing: string[] = [];
  for (const p of u.pools) {
    const f = join(DATA, "candles", `${p.pool}.json`);
    if (!existsSync(f)) {
      missing.push(p.pool);
      continue;
    }
    const d = JSON.parse(readFileSync(f, "utf8"));
    if (!d.m5Done || !d.m1Done) {
      missing.push(p.pool);
      continue;
    }
    const raw1: number[][] = d.m1;
    const raw5: number[][] = d.m5;
    const last = raw1.length ? raw1[raw1.length - 1]![4]! : raw5.length ? raw5[raw5.length - 1]![4]! : p.pNow;
    const pRef = p.pNow > 0 ? p.pNow : last;
    const g5 = grid(raw5, 300, u.nowTs, null);
    const g1 = grid(raw1, 60, u.nowTs, null);
    pools.push({
      pool: p.pool,
      short: shortAddr(p.pool),
      group: p.group,
      createdAt: p.createdAt,
      qEffNow: p.qEffSol,
      qRealNow: p.qRealSol,
      boost: p.boostSol,
      pNow: p.pNow,
      pRef,
      pLast: last,
      decimals: p.decimals,
      m5: g5 ? withDepth(g5, p.qEffSol, p.boostSol, pRef) : null,
      m1: g1 ? withDepth(g1, p.qEffSol, p.boostSol, pRef) : null,
      calls: d.calls,
    });
  }
  return { u, pools, missing };
}

export function loadFeeTiers(): { flatBps: number; tiers: { mcapSol: number; totalBps: number; lpBps: number }[] } {
  return JSON.parse(readFileSync(join(DATA, "fee-tiers.json"), "utf8"));
}

/** PumpSwap total fee (bps) for a market cap in SOL, from the live FeeConfig tiers */
export function pumpFeeBps(mcapSol: number, tiers: { mcapSol: number; totalBps: number }[]): number {
  let bps = tiers[0]!.totalBps;
  for (const t of tiers) if (mcapSol >= t.mcapSol) bps = t.totalBps;
  return bps;
}

// ------------------------------------------------------------------ small stats helpers

export function quantile(xs: ArrayLike<number>, q: number): number {
  const a = Array.from(xs).filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (a.length === 0) return NaN;
  const pos = (a.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return a[lo]! + (a[hi]! - a[lo]!) * (pos - lo);
}
export const mean = (xs: ArrayLike<number>) => {
  let s = 0, n = 0;
  for (let i = 0; i < xs.length; i++) if (Number.isFinite(xs[i]!)) { s += xs[i]!; n++; }
  return n ? s / n : NaN;
};
export const pct = (x: number, d = 1) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : "–");
export const fx = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "–");

/** depth tier label for a Q_real value */
export function tierOf(qReal: number): string {
  if (qReal >= 1500) return "≥1500 (10x)";
  if (qReal >= 400) return "400–1500 (5x)";
  if (qReal >= 120) return "120–400 (3x)";
  if (qReal >= 60) return "60–120 (RO)";
  return "<60";
}
export const TIERS = ["120–400 (3x)", "400–1500 (5x)", "≥1500 (10x)", "60–120 (RO)", "<60"];

export function mdTable(head: string[], rows: (string | number)[][]): string {
  // escape literal pipes (|Δ|, |spot−TWAP|) so they do not split cells
  const line = (r: (string | number)[]) => `| ${r.map((c) => String(c).replace(/\|/g, "\\|")).join(" | ")} |`;
  return [line(head), line(head.map(() => "---")), ...rows.map(line)].join("\n");
}
