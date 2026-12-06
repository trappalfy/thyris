import { E9, mulDivFloor } from "./fixed";
import type { ProtocolParams } from "./params";

export type MarketStatus = "active" | "reduceOnly" | "settling" | "delisted";

export interface HistoryPoint {
  slot: bigint;
  priceX18: bigint;
  depth: bigint;
}

/** Capacity of the coarse history ring kept per market (one point per ~minute). */
export const HISTORY_LEN = 16;
/** Minimum slots between two history points (~60 s at 214 ms). 16 points cover ~16 minutes. */
export const HISTORY_SPACING_SLOTS = 280n;

export interface StatusInput {
  status: MarketStatus;
  adminReduceOnly: boolean;
  slotNow: bigint;
  lastSampleSlot: bigint;
  /** current TWAP price and conservative depth min(spot, twap), used for ReduceOnly / recovery */
  priceX18: bigint;
  depthSafe: bigint;
  /** TWAP depth, used for the liquidity-collapse check (one manipulated sample cannot settle a market) */
  twapDepth: bigint;
  /** coarse history (any order), used for the 5-minute collapse checks */
  history: HistoryPoint[];
  /** PumpSwap pool still owned by PumpSwap, same token accounts, quote = WSOL */
  poolValid: boolean;
  oiLong: bigint;
  oiShort: bigint;
}

export type StatusReason =
  | "unchanged"
  | "poolInvalid"
  | "priceCollapse"
  | "liquidityCollapse"
  | "lowLiquidity"
  | "stalePrice"
  | "admin"
  | "recovered"
  | "settled";

/** drop from the window max to now, E9 (0 when now >= max) */
function dropE9(maxV: bigint, now: bigint): bigint {
  if (maxV === 0n || now >= maxV) return 0n;
  return mulDivFloor(maxV - now, E9, maxV);
}

/**
 * Status transitions (§3.7). Pure function of observable state, so anyone can call
 * `update_market_status` and the program re-derives the same answer.
 */
export function nextMarketStatus(i: StatusInput, p: ProtocolParams): { status: MarketStatus; reason: StatusReason } {
  if (i.status === "delisted") return { status: "delisted", reason: "unchanged" };
  if (i.status === "settling") {
    if (i.oiLong === 0n && i.oiShort === 0n) return { status: "delisted", reason: "settled" };
    return { status: "settling", reason: "unchanged" };
  }
  if (!i.poolValid) return { status: "settling", reason: "poolInvalid" };

  const from = i.slotNow > p.settleWindowSlots ? i.slotNow - p.settleWindowSlots : 0n;
  let maxP = i.priceX18;
  let maxQ = i.twapDepth;
  for (const h of i.history) {
    if (h.slot < from || h.slot > i.slotNow) continue;
    if (h.priceX18 > maxP) maxP = h.priceX18;
    if (h.depth > maxQ) maxQ = h.depth;
  }
  if (dropE9(maxP, i.priceX18) >= p.settlePriceDropE9) return { status: "settling", reason: "priceCollapse" };
  if (dropE9(maxQ, i.twapDepth) >= p.settleLiqDropE9) return { status: "settling", reason: "liquidityCollapse" };

  const stale = i.slotNow - i.lastSampleSlot > p.reduceOnlyStaleSlots;
  if (i.adminReduceOnly) return { status: "reduceOnly", reason: i.status === "reduceOnly" ? "unchanged" : "admin" };
  if (stale) return { status: "reduceOnly", reason: i.status === "reduceOnly" ? "unchanged" : "stalePrice" };
  if (i.depthSafe < p.reduceOnlyQuoteLamports)
    return { status: "reduceOnly", reason: i.status === "reduceOnly" ? "unchanged" : "lowLiquidity" };

  // hysteresis: ReduceOnly only returns to Active at the listing threshold
  if (i.status === "reduceOnly") {
    if (i.depthSafe >= p.listMinQuoteLamports) return { status: "active", reason: "recovered" };
    return { status: "reduceOnly", reason: "unchanged" };
  }
  return { status: "active", reason: "unchanged" };
}

/** What a market status allows. */
export function statusAllows(status: MarketStatus): { open: boolean; reduce: boolean } {
  switch (status) {
    case "active":
      return { open: true, reduce: true };
    case "reduceOnly":
      return { open: false, reduce: true };
    case "settling":
      return { open: false, reduce: true };
    case "delisted":
      return { open: false, reduce: false };
  }
}

/** Listing conditions (§3.8). `migratedAt` and `now` are unix seconds. */
export function canList(
  i: { quoteIsWsol: boolean; depth: bigint; migratedAtSecs: number; nowSecs: number; volume1hLamports: bigint },
  p: ProtocolParams,
): { ok: boolean; reason?: "quoteNotWsol" | "lowLiquidity" | "tooNew" | "noVolume" } {
  if (!i.quoteIsWsol) return { ok: false, reason: "quoteNotWsol" };
  if (i.depth < p.listMinQuoteLamports) return { ok: false, reason: "lowLiquidity" };
  if (i.nowSecs - i.migratedAtSecs < 30 * 60) return { ok: false, reason: "tooNew" };
  if (i.volume1hLamports <= 0n) return { ok: false, reason: "noVolume" };
  return { ok: true };
}
