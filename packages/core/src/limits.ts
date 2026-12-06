import { E9, abs, max, min, mulDivFloor } from "./fixed";
import type { ProtocolParams } from "./params";
import type { Side } from "./position";

export interface MarketOi {
  /** sum of entry notionals of open longs, lamports */
  longNotional: bigint;
  /** sum of entry notionals of open shorts, lamports */
  shortNotional: bigint;
}

/** Cap per market side: min(OI_DEPTH_FRAC * Q_eff, OI_POOL_FRAC * pool_equity). */
export function oiSideCap(depthSafe: bigint, poolEquity: bigint, p: ProtocolParams): { cap: bigint; depthCap: bigint; poolCap: bigint } {
  const depthCap = mulDivFloor(depthSafe, p.oiDepthFracE9, E9);
  const poolCap = mulDivFloor(max(poolEquity, 0n), p.oiPoolFracE9, E9);
  return { cap: min(depthCap, poolCap), depthCap, poolCap };
}

export type LimitError =
  | "BelowMinCollateral"
  | "AboveMaxCollateral"
  | "LeverageTooHigh"
  | "PoolTooThin"
  | "SideFull"
  | "NetExposure";

export interface OpenLimitInput {
  side: Side;
  collateral: bigint;
  leverage: bigint;
  lMax: bigint;
  depthSafe: bigint;
  poolEquity: bigint;
  oi: MarketOi;
  /** pool-wide sum over markets of |long - short| entry notionals */
  poolAbsNetExposure: bigint;
}

export interface OpenLimitResult {
  ok: boolean;
  error?: LimitError;
  /** largest notional this side can still take, lamports */
  maxNotional: bigint;
  /** largest collateral at this leverage that passes every limit, lamports */
  maxCollateral: bigint;
}

/**
 * Check every pool limit for a new or increased position (§3.6). Reduce-only flows skip this.
 * Order of errors matches the messages in the UI: collateral bounds, leverage, depth, side, exposure.
 */
export function checkOpenLimits(i: OpenLimitInput, p: ProtocolParams): OpenLimitResult {
  const notional = i.collateral * i.leverage;
  const { depthCap, poolCap } = oiSideCap(i.depthSafe, i.poolEquity, p);
  const sideOi = i.side === "long" ? i.oi.longNotional : i.oi.shortNotional;
  const depthRoom = max(depthCap - sideOi, 0n);
  const poolRoom = max(poolCap - sideOi, 0n);

  // net exposure room: how much this side can add before sum|net| hits the cap
  const netBefore = i.oi.longNotional - i.oi.shortNotional;
  const expCap = mulDivFloor(max(i.poolEquity, 0n), p.maxNetExposureE9, E9);
  const otherMarkets = i.poolAbsNetExposure - abs(netBefore);
  const signed = i.side === "long" ? 1n : -1n;
  // adding x on this side moves net by signed*x; room until |net| reaches expCap - otherMarkets
  const allowedAbsNet = max(expCap - otherMarkets, 0n);
  // if the trade first reduces |net| (opposite side heavy), it can go through zero and up to allowedAbsNet
  const towardZero = signed * netBefore < 0n ? abs(netBefore) : 0n;
  const expRoom = signed * netBefore < 0n ? towardZero + allowedAbsNet : max(allowedAbsNet - abs(netBefore), 0n);

  const maxNotional = min(min(depthRoom, poolRoom), expRoom);
  const lev = i.leverage > 0n ? i.leverage : 1n;
  const maxCollateral = min(maxNotional / lev, p.maxCollateralLamports);

  const fail = (error: LimitError): OpenLimitResult => ({ ok: false, error, maxNotional, maxCollateral });
  if (i.collateral < p.minCollateralLamports) return fail("BelowMinCollateral");
  if (i.collateral > p.maxCollateralLamports) return fail("AboveMaxCollateral");
  if (i.leverage < 1n || i.leverage > i.lMax) return fail("LeverageTooHigh");
  if (notional > depthRoom) return fail("PoolTooThin");
  if (notional > poolRoom) return fail("SideFull");
  if (notional > expRoom) return fail("NetExposure");
  return { ok: true, maxNotional, maxCollateral };
}

/** Change of the pool-wide sum|net| when a market's OI moves from `before` to `after`. */
export function netExposureDelta(before: MarketOi, after: MarketOi): bigint {
  return abs(after.longNotional - after.shortNotional) - abs(before.longNotional - before.shortNotional);
}
