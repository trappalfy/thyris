import type { PriceBuffer as RawPriceBuffer, PriceSample as RawSample } from "./generated/perps";
import { MarketStatus, Side } from "./generated/perps";

/** The program stores u128 prices as two u64 halves (zero-copy layout). */
export function joinU128(lo: bigint, hi: bigint): bigint {
  return (hi << 64n) | lo;
}

/** Same shape as `PriceSample` in packages/core (kept structural so the sdk does not depend on core). */
export interface Sample {
  slot: bigint;
  priceX18: bigint;
  depth: bigint;
}

const toSample = (s: RawSample): Sample => ({ slot: s.slot, priceX18: joinU128(s.priceLo, s.priceHi), depth: s.depth });

/** Valid ring samples, oldest first (the ring writes at `head`, `count` entries are valid). */
export function bufferSamples(b: RawPriceBuffer): Sample[] {
  const cap = b.samples.length;
  const n = Math.min(b.count, cap);
  const out: Sample[] = [];
  for (let i = n; i >= 1; i--) out.push(toSample(b.samples[(b.head - i + cap * 2) % cap]!));
  return out;
}

/** Coarse TWAP history used by the Settling checks, oldest first. */
export function bufferHistory(b: RawPriceBuffer): Sample[] {
  const cap = b.history.length;
  const n = Math.min(b.histCount, cap);
  const out: Sample[] = [];
  for (let i = n; i >= 1; i--) out.push(toSample(b.history[(b.histHead - i + cap * 2) % cap]!));
  return out;
}

export type StatusName = "active" | "reduceOnly" | "settling" | "delisted";
export function statusName(s: MarketStatus): StatusName {
  switch (s) {
    case MarketStatus.Active:
      return "active";
    case MarketStatus.ReduceOnly:
      return "reduceOnly";
    case MarketStatus.Settling:
      return "settling";
    default:
      return "delisted";
  }
}

export const sideName = (s: Side): "long" | "short" => (s === Side.Long ? "long" : "short");
export const toSide = (s: "long" | "short"): Side => (s === "long" ? Side.Long : Side.Short);
