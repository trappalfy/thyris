import { E9, X18, MathError, SECONDS_PER_HOUR, divFloorSigned, max, min, mulDivCeil, mulDivFloor } from "./fixed";
import type { ProtocolParams } from "./params";

export type Side = "long" | "short";

// ---------------------------------------------------------------- tiers

/** Max leverage for a pool depth. 0 means the market is below the listing threshold. */
export function maxLeverage(depth: bigint, p: ProtocolParams): bigint {
  if (depth >= p.tier10xQuoteLamports) return 10n;
  if (depth >= p.tier5xQuoteLamports) return 5n;
  if (depth >= p.listMinQuoteLamports) return 3n;
  return 0n;
}

/** Maintenance margin rate = 0.5 / L_max, E9. Rounded up (pool side). */
export function mmrE9(lMax: bigint): bigint {
  if (lMax <= 0n) throw new MathError("DivByZero", "mmr lMax=0");
  return (E9 / 2n + lMax - 1n) / lMax;
}

// ---------------------------------------------------------------- fees

/** Open or close fee on a notional (lamports). FEE_BPS_X10 tenths of a bp: fee = N * bpsX10 / 100_000, rounded up. */
export function tradeFee(notional: bigint, p: ProtocolParams): bigint {
  return mulDivCeil(notional, p.feeBpsX10, 100_000n);
}

/** Fee rate in E9 (for display). */
export function tradeFeeRateE9(p: ProtocolParams): bigint {
  return (p.feeBpsX10 * E9) / 100_000n;
}

/** impact rate = min(IMPACT_MAX, IMPACT_K * N / Q_eff), E9, rounded up */
export function impactRateE9(notional: bigint, depth: bigint, p: ProtocolParams): bigint {
  if (depth === 0n) return p.impactMaxE9;
  return min(p.impactMaxE9, mulDivCeil(p.impactKE9, notional, depth));
}

export function impactFee(notional: bigint, depth: bigint, p: ProtocolParams): bigint {
  return mulDivCeil(notional, impactRateE9(notional, depth, p), E9);
}

/** Split a fee between pool and treasury. Pool gets floor(fee * FEE_TO_POOL), treasury the rest. */
export function splitFee(fee: bigint, p: ProtocolParams): { pool: bigint; treasury: bigint } {
  const pool = mulDivFloor(fee, p.feeToPoolE9, E9);
  return { pool, treasury: fee - pool };
}

// ---------------------------------------------------------------- borrow

/** Utilization U = locked / pool, E9, capped at 1. */
export function utilizationE9(locked: bigint, poolLamports: bigint): bigint {
  if (poolLamports === 0n) return locked > 0n ? E9 : 0n;
  return min(E9, mulDivFloor(locked, E9, poolLamports));
}

/** Hourly borrow rate r_h = BASE + SLOPE * U, E9 */
export function borrowRateHE9(uE9: bigint, p: ProtocolParams): bigint {
  return p.borrowBaseHE9 + mulDivFloor(p.borrowSlopeHE9, uE9, E9);
}

/**
 * Advance the pool's cumulative borrow index (X18 per lamport of notional).
 * index += rate_h * elapsed_seconds / 3600, kept in X18 so a lamport of notional accrues
 * index / 1e18 lamports of borrow fee.
 */
export function accrueBorrowIndex(indexX18: bigint, rateHE9: bigint, elapsedSecs: bigint): bigint {
  if (elapsedSecs <= 0n) return indexX18;
  // rate_h (E9) -> X18: * 1e9
  return indexX18 + mulDivFloor(rateHE9 * E9, elapsedSecs, SECONDS_PER_HOUR);
}

/** Borrow owed by a position since it stored `entryIndexX18`. Rounded up. */
export function borrowAccrued(entryNotional: bigint, entryIndexX18: bigint, nowIndexX18: bigint): bigint {
  if (nowIndexX18 <= entryIndexX18) return 0n;
  return mulDivCeil(entryNotional, nowIndexX18 - entryIndexX18, X18);
}

// ---------------------------------------------------------------- open

export interface OpenInput {
  side: Side;
  /** collateral sent with the request, lamports (c0) */
  collateral: bigint;
  /** leverage chosen by the trader, integer x */
  leverage: bigint;
  /** execution price (TWAP), X18 */
  priceX18: bigint;
  /** conservative pool depth, lamports */
  depth: bigint;
}

export interface OpenResult {
  /** N = c0 * L */
  notional: bigint;
  /** q = N / p, raw token units, rounded down */
  size: bigint;
  openFee: bigint;
  impactFee: bigint;
  /** c = c0 - fees */
  collateral: bigint;
  /** q * p_entry, the notional the position actually holds (<= N due to rounding) */
  entryNotional: bigint;
}

export function computeOpen(i: OpenInput, p: ProtocolParams): OpenResult {
  if (i.priceX18 <= 0n) throw new MathError("DivByZero", "open price");
  const notional = i.collateral * i.leverage;
  const size = mulDivFloor(notional, X18, i.priceX18);
  const openFee = tradeFee(notional, p);
  const impact = impactFee(notional, i.depth, p);
  const collateral = i.collateral - openFee - impact;
  if (collateral <= 0n) throw new MathError("Negative", "collateral after fees");
  return {
    notional,
    size,
    openFee,
    impactFee: impact,
    collateral,
    entryNotional: mulDivFloor(size, i.priceX18, X18),
  };
}

// ---------------------------------------------------------------- position state

export interface PositionState {
  side: Side;
  /** q, raw token units */
  size: bigint;
  /** p_entry, X18 */
  entryPriceX18: bigint;
  /** c, lamports (after open fees) */
  collateral: bigint;
  /** c0, lamports deposited, basis for the profit cap */
  initialCollateral: bigint;
  /** notional at entry, lamports, basis for borrow */
  entryNotional: bigint;
  /** pool borrow index at entry (or last settlement), X18 */
  borrowIndexX18: bigint;
}

/** Signed PnL at price p, rounded toward -inf (pool side). */
export function pnl(pos: Pick<PositionState, "side" | "size" | "entryPriceX18">, priceX18: bigint): bigint {
  const diff = pos.side === "long" ? priceX18 - pos.entryPriceX18 : pos.entryPriceX18 - priceX18;
  return divFloorSigned(pos.size * diff, X18);
}

/** Current notional q * p, lamports, rounded down. */
export function notionalAt(size: bigint, priceX18: bigint): bigint {
  return mulDivFloor(size, priceX18, X18);
}

/** Profit cap: PnL can never exceed MAX_PROFIT_MULT * c0. */
export function profitCap(pos: Pick<PositionState, "initialCollateral">, p: ProtocolParams): bigint {
  return pos.initialCollateral * p.maxProfitMult;
}

export function cappedPnl(pos: PositionState, priceX18: bigint, p: ProtocolParams): bigint {
  const raw = pnl(pos, priceX18);
  return min(raw, profitCap(pos, p));
}

/** PnL at `priceX18` has reached the profit cap. An increase at such a price is refused (L2). */
export function atProfitCap(pos: PositionState, priceX18: bigint, p: ProtocolParams): boolean {
  return pnl(pos, priceX18) >= profitCap(pos, p);
}

export interface EquityBreakdown {
  pnl: bigint;
  borrow: bigint;
  closeFeeEst: bigint;
  /** E = c + PnL - borrow - close_fee_est (signed) */
  equity: bigint;
  /** mmr * q * p, rounded up */
  maintenance: bigint;
  liquidatable: boolean;
  profitCapHit: boolean;
}

/** E = c + PnL - borrow_accrued - close_fee_est; liquidatable when E < mmr * q * p_twap. */
export function equity(
  pos: PositionState,
  priceX18: bigint,
  borrowIndexNowX18: bigint,
  lMax: bigint,
  p: ProtocolParams,
): EquityBreakdown {
  const rawPnl = pnl(pos, priceX18);
  const cap = profitCap(pos, p);
  const pnlC = min(rawPnl, cap);
  const borrow = borrowAccrued(pos.entryNotional, pos.borrowIndexX18, borrowIndexNowX18);
  const notional = notionalAt(pos.size, priceX18);
  const closeFeeEst = tradeFee(notional, p);
  const eq = pos.collateral + pnlC - borrow - closeFeeEst;
  const maintenance = mulDivCeil(notional, mmrE9(lMax), E9);
  return {
    pnl: pnlC,
    borrow,
    closeFeeEst,
    equity: eq,
    maintenance,
    liquidatable: eq < maintenance,
    profitCapHit: rawPnl >= cap,
  };
}

/**
 * Estimated liquidation price, without borrow (display + tests, §3.4):
 *  long:  (p_entry - c/q) / (1 - mmr - f)
 *  short: (p_entry + c/q) / (1 + mmr + f)
 * Returns X18; 0 for a long that cannot be liquidated by price alone.
 */
export function liquidationPriceX18(
  pos: Pick<PositionState, "side" | "size" | "entryPriceX18" | "collateral">,
  lMax: bigint,
  p: ProtocolParams,
): bigint {
  if (pos.size === 0n) return 0n;
  const cPerQ = mulDivFloor(pos.collateral, X18, pos.size); // X18
  const m = mmrE9(lMax);
  const f = tradeFeeRateE9(p);
  if (pos.side === "long") {
    const num = pos.entryPriceX18 - cPerQ;
    if (num <= 0n) return 0n;
    return mulDivFloor(num, E9, E9 - m - f);
  }
  return mulDivFloor(pos.entryPriceX18 + cPerQ, E9, E9 + m + f);
}

// ---------------------------------------------------------------- close

export type CloseReason = "user" | "takeProfit" | "stopLoss" | "liquidated" | "settled" | "profitCap";

export interface CloseInput {
  pos: PositionState;
  /** execution price (TWAP or trigger fill), X18 */
  priceX18: bigint;
  /** conservative pool depth for the impact fee, lamports */
  depth: bigint;
  borrowIndexNowX18: bigint;
}

export interface CloseResult {
  pnl: bigint;
  exitNotional: bigint;
  closeFee: bigint;
  impactFee: bigint;
  borrow: bigint;
  /** lamports returned to the trader's vault (>= 0) */
  payout: bigint;
  /**
   * Pool's net cash flow from this close, signed (+ pool receives, - pool pays).
   * Position escrow holds `collateral`; payout comes out of it first, then out of the pool.
   * Fees are included here before the treasury split.
   */
  poolDelta: bigint;
  /** fees collected (close + impact + borrow), to be split pool/treasury */
  fees: bigint;
  /** shortfall the pool absorbs when the position is underwater */
  badDebt: bigint;
}

export function computeClose(i: CloseInput, p: ProtocolParams): CloseResult {
  const { pos } = i;
  const pnlC = cappedPnl(pos, i.priceX18, p);
  const exitNotional = notionalAt(pos.size, i.priceX18);
  const closeFee = tradeFee(exitNotional, p);
  const impact = impactFee(exitNotional, i.depth, p);
  const borrow = borrowAccrued(pos.entryNotional, pos.borrowIndexX18, i.borrowIndexNowX18);
  const gross = pos.collateral + pnlC - closeFee - impact - borrow;
  const payout = max(gross, 0n);
  // fees actually collected cannot exceed what the position had (c + pnl)
  const available = max(pos.collateral + pnlC, 0n);
  const feesWanted = closeFee + impact + borrow;
  const fees = min(feesWanted, available);
  const badDebt = gross < 0n && pos.collateral + pnlC < 0n ? -(pos.collateral + pnlC) : 0n;
  return {
    pnl: pnlC,
    exitNotional,
    closeFee,
    impactFee: impact,
    borrow,
    payout,
    poolDelta: pos.collateral - payout,
    fees,
    badDebt,
  };
}

// ---------------------------------------------------------------- liquidation

export interface LiquidationResult {
  pnl: bigint;
  exitNotional: bigint;
  borrow: bigint;
  closeFee: bigint;
  /** reward paid to whoever called liquidate */
  reward: bigint;
  /** what is left of the position after pnl, borrow, close fee and reward; goes to the pool if positive */
  remainder: bigint;
  /** pool's net cash flow (signed), including fees before the treasury split */
  poolDelta: bigint;
  /** fees collected (close fee + borrow), to be split */
  fees: bigint;
  badDebt: bigint;
}

/**
 * Liquidation at p_twap. Trader receives nothing. The keeper gets LIQ_REWARD * current notional,
 * paid from the position; if the position is underwater the pool pays the reward so liquidations
 * always happen. Anything left goes to the pool; a negative remainder is bad debt the pool covers.
 */
export function computeLiquidation(i: CloseInput, p: ProtocolParams): LiquidationResult {
  const { pos } = i;
  const pnlC = cappedPnl(pos, i.priceX18, p);
  const exitNotional = notionalAt(pos.size, i.priceX18);
  const borrow = borrowAccrued(pos.entryNotional, pos.borrowIndexX18, i.borrowIndexNowX18);
  const closeFee = tradeFee(exitNotional, p);
  const reward = mulDivFloor(exitNotional, p.liqRewardE9, E9);
  const value = pos.collateral + pnlC; // what the position is worth before costs
  const feesWanted = closeFee + borrow;
  const fees = min(feesWanted, max(value - reward, 0n));
  const remainder = value - reward - fees;
  const badDebt = value < reward ? reward - value : 0n;
  // escrow holds c; reward leaves the system; pool keeps c - reward (may be negative = pool pays)
  return {
    pnl: pnlC,
    exitNotional,
    borrow,
    closeFee,
    reward,
    remainder,
    poolDelta: pos.collateral - reward,
    fees,
    badDebt,
  };
}

// ---------------------------------------------------------------- increase / decrease

export interface IncreaseResult extends OpenResult {
  next: PositionState;
  /** borrow settled into collateral at the increase */
  borrowSettled: bigint;
}

/** Add collateral and size at a new price. Accrued borrow is settled out of collateral first. */
export function computeIncrease(
  pos: PositionState,
  add: Omit<OpenInput, "side">,
  borrowIndexNowX18: bigint,
  p: ProtocolParams,
): IncreaseResult {
  const o = computeOpen({ ...add, side: pos.side }, p);
  const borrowSettled = borrowAccrued(pos.entryNotional, pos.borrowIndexX18, borrowIndexNowX18);
  const size = pos.size + o.size;
  const entryNotional = pos.entryNotional + o.entryNotional;
  // weighted entry: total entry notional / total size
  const entryPriceX18 = mulDivFloor(entryNotional, X18, size);
  const collateral = pos.collateral + o.collateral - borrowSettled;
  if (collateral <= 0n) throw new MathError("Negative", "collateral after increase");
  return {
    ...o,
    borrowSettled,
    next: {
      side: pos.side,
      size,
      entryPriceX18,
      collateral,
      initialCollateral: increasedCapBase(pos, o.size, add.collateral, add.priceX18, p),
      entryNotional,
      borrowIndexX18: borrowIndexNowX18,
    },
  };
}

/**
 * Profit-cap base (c0) after an increase (L2). The existing piece keeps its own cap: the merged
 * position reaches its cap at the price where the old piece alone would, i.e.
 * cap = cap_old + room_old * q_new / q_old (room_old = cap_old - PnL_old at the fill price), and never
 * more than MAX_PROFIT_MULT x all margin put in. Mirrors `increased_cap_base` in Rust.
 */
export function increasedCapBase(pos: PositionState, addSize: bigint, addCollateral: bigint, priceX18: bigint, p: ProtocolParams): bigint {
  const sum = pos.initialCollateral + addCollateral;
  if (pos.size === 0n) return sum;
  const capOld = profitCap(pos, p);
  const room = capOld - pnl(pos, priceX18);
  if (room <= 0n) return pos.initialCollateral;
  const cap = capOld + mulDivFloor(room, addSize, pos.size);
  const mult = p.maxProfitMult > 1n ? p.maxProfitMult : 1n;
  return min(sum, cap / mult);
}

export interface DecreaseResult {
  /** close result for the removed slice */
  slice: CloseResult;
  /** remaining position, or undefined when fully closed */
  next: PositionState | undefined;
}

/**
 * Close `fractionE9` of the position (1e9 = all). The slice carries a proportional share of
 * size, collateral, c0 and entry notional; borrow on the slice is charged, the rest keeps accruing.
 */
export function computeDecrease(
  pos: PositionState,
  fractionE9: bigint,
  priceX18: bigint,
  depth: bigint,
  borrowIndexNowX18: bigint,
  p: ProtocolParams,
): DecreaseResult {
  if (fractionE9 <= 0n || fractionE9 > E9) throw new MathError("Overflow", "fraction");
  if (fractionE9 === E9) {
    return { slice: computeClose({ pos, priceX18, depth, borrowIndexNowX18 }, p), next: undefined };
  }
  const part = (v: bigint) => mulDivFloor(v, fractionE9, E9);
  const slicePos: PositionState = {
    side: pos.side,
    size: part(pos.size),
    entryPriceX18: pos.entryPriceX18,
    collateral: part(pos.collateral),
    initialCollateral: part(pos.initialCollateral),
    entryNotional: part(pos.entryNotional),
    borrowIndexX18: pos.borrowIndexX18,
  };
  const slice = computeClose({ pos: slicePos, priceX18, depth, borrowIndexNowX18 }, p);
  return {
    slice,
    next: {
      ...pos,
      size: pos.size - slicePos.size,
      collateral: pos.collateral - slicePos.collateral,
      initialCollateral: pos.initialCollateral - slicePos.initialCollateral,
      entryNotional: pos.entryNotional - slicePos.entryNotional,
    },
  };
}

// ---------------------------------------------------------------- triggers

export type TriggerKind = "limitOpen" | "takeProfit" | "stopLoss";

/** Whether a trigger fires at the current TWAP. */
export function triggerFires(side: Side, kind: TriggerKind, twapX18: bigint, levelX18: bigint): boolean {
  switch (kind) {
    case "limitOpen":
      return side === "long" ? twapX18 <= levelX18 : twapX18 >= levelX18;
    case "takeProfit":
      return side === "long" ? twapX18 >= levelX18 : twapX18 <= levelX18;
    case "stopLoss":
      return side === "long" ? twapX18 <= levelX18 : twapX18 >= levelX18;
  }
}

/**
 * Fill price for a fired trigger: the TWAP, but never better than the level for the trader (§3.3).
 * Buying (long open, short close) fills at max(twap, level); selling at min(twap, level).
 */
export function triggerFillPrice(side: Side, kind: TriggerKind, twapX18: bigint, levelX18: bigint): bigint {
  const traderBuys = kind === "limitOpen" ? side === "long" : side === "short";
  return traderBuys ? max(twapX18, levelX18) : min(twapX18, levelX18);
}

const traderBuys = (side: Side, isOpen: boolean) => (isOpen ? side === "long" : side === "short");

/**
 * Fill price of a market open or a voluntary close (H2): the worse of spot and TWAP for the trader,
 * so a lagging TWAP is never a free option against the pool. Without a fresh spot (`undefined`: the
 * pool could not be read, or the oracle is stale) the fill is the TWAP. Mirrors `fill_price` in Rust.
 */
export function fillPriceX18(side: Side, isOpen: boolean, spotX18: bigint | undefined, twapX18: bigint): bigint {
  if (spotX18 === undefined) return twapX18;
  return traderBuys(side, isOpen) ? max(spotX18, twapX18) : min(spotX18, twapX18);
}

/**
 * Trigger check and fill price (H2); undefined = does not fire. Mirrors `trigger_fill` in Rust.
 * Limit opens and take profits fire when the worse of spot and TWAP reaches the level and fill at the
 * level. Stop losses fire on the TWAP and fill at the worse of spot and TWAP.
 */
export function triggerFill(side: Side, kind: TriggerKind, spotX18: bigint | undefined, twapX18: bigint, levelX18: bigint): bigint | undefined {
  const px = fillPriceX18(side, kind === "limitOpen", spotX18, twapX18);
  const fires = kind === "stopLoss" ? triggerFires(side, kind, twapX18, levelX18) : triggerFires(side, kind, px, levelX18);
  return fires ? triggerFillPrice(side, kind, px, levelX18) : undefined;
}

/** Slippage check for market requests: the fill must not be worse than acceptable_price. */
export function withinSlippage(side: Side, isOpen: boolean, fillX18: bigint, acceptableX18: bigint): boolean {
  return traderBuys(side, isOpen) ? fillX18 <= acceptableX18 : fillX18 >= acceptableX18;
}

/** acceptable price from a reference price and slippage (E9). */
export function acceptablePrice(side: Side, isOpen: boolean, refX18: bigint, slippageE9: bigint): bigint {
  return traderBuys(side, isOpen) ? mulDivCeil(refX18, E9 + slippageE9, E9) : mulDivFloor(refX18, E9 - slippageE9, E9);
}
