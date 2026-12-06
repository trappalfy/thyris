/**
 * Intra-candle price paths at slot resolution. 1m candles only give open/high/low/close, so we bracket
 * the unknown path with two models:
 *  - "smooth": constant-speed piecewise-linear walk o -> first extreme -> second extreme -> c
 *    (least deviation between spot and TWAP for a given range; optimistic)
 *  - "jump": step function, o for the first 15 s, then each extreme for 15 s, then c
 *    (every move is a single-slot jump; pessimistic for deviation and for liquidation gaps)
 * Extreme order: if c >= o the low comes first (o -> l -> h -> c), otherwise the high comes first.
 * A minute is 280 slots (60 s / 0.214 s); the TWAP over W slots uses a prefix sum (same definition as
 * @thyris/core `twap()`: per-slot average with gaps filled by the last value). See checkTwapAgainstCore().
 */
import { PriceBuffer, twap as coreTwap } from "@thyris/core";
import type { Series } from "./data";

export const SLOTS_PER_MIN = 280;
export type PathModel = "smooth" | "jump";

export function extremesOrder(o: number, h: number, l: number, c: number): [number, number] {
  return c >= o ? [l, h] : [h, l];
}

/** Build a slot path for minutes [from, to) of a 1m series. */
export function buildPath(s: Series, model: PathModel, from = 0, to = s.t.length): Float64Array {
  const n = to - from;
  const out = new Float64Array(n * SLOTS_PER_MIN);
  const S = SLOTS_PER_MIN;
  for (let i = 0; i < n; i++) {
    const k = from + i;
    const o = s.o[k]!, h = s.h[k]!, l = s.l[k]!, c = s.c[k]!;
    const [e1, e2] = extremesOrder(o, h, l, c);
    const base = i * S;
    if (model === "jump") {
      const q = S / 4;
      for (let j = 0; j < S; j++) out[base + j] = j < q ? o : j < 2 * q ? e1 : j < 3 * q ? e2 : c;
      continue;
    }
    const pts = [o, e1, e2, c];
    const d = [Math.abs(Math.log(e1 / o)), Math.abs(Math.log(e2 / e1)), Math.abs(Math.log(c / e2))];
    const tot = d[0]! + d[1]! + d[2]!;
    if (!(tot > 0)) {
      out.fill(o, base, base + S);
      continue;
    }
    // slot boundaries of the 3 segments, proportional to log distance
    let acc = 0;
    const bounds = [0];
    for (const x of d) {
      acc += x;
      bounds.push((acc / tot) * (S - 1));
    }
    let seg = 0;
    for (let j = 0; j < S; j++) {
      while (seg < 2 && j > bounds[seg + 1]!) seg++;
      const a = bounds[seg]!, b = bounds[seg + 1]!;
      const w = b > a ? (j - a) / (b - a) : 1;
      const p0 = pts[seg]!, p1 = pts[seg + 1]!;
      out[base + j] = p0 * Math.pow(p1 / p0, Math.min(1, Math.max(0, w)));
    }
  }
  return out;
}

/** Trailing W-slot average (TWAP). Entries before W-1 use the partial window. */
export function twapSeries(path: Float64Array, W: number): Float64Array {
  const n = path.length;
  const out = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += path[i]!;
    if (i >= W) sum -= path[i - W]!;
    out[i] = sum / Math.min(i + 1, W);
  }
  return out;
}

/** Spot-check the float TWAP against @thyris/core twap() on a random stretch of slots (integer X18 math). */
export function checkTwapAgainstCore(path: Float64Array, W: number, at: number): { float: number; core: number; relErr: number } {
  const buf = new PriceBuffer(512);
  const scale = 1e21; // SOL/token -> lamports per raw unit * 1e18 for 6-decimals tokens
  for (let s = at - 300; s <= at; s++) buf.push({ slot: BigInt(s), priceX18: BigInt(Math.round(path[s]! * scale)), depth: 0n });
  const tw = coreTwap(buf, BigInt(at), BigInt(W))!;
  const f = twapSeries(path.subarray(at - 300, at + 1), W);
  const fl = f[f.length - 1]!;
  const co = Number(tw.priceX18) / scale;
  return { float: fl, core: co, relErr: Math.abs(fl - co) / co };
}
