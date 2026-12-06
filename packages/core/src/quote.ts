import { E9, mulDivFloor } from "./fixed";
import { checkOpenLimits, type LimitError, type MarketOi } from "./limits";
import type { ProtocolParams } from "./params";
import {
  borrowRateHE9,
  computeOpen,
  fillPriceX18,
  impactRateE9,
  liquidationPriceX18,
  maxLeverage,
  type OpenResult,
  type Side,
  utilizationE9,
} from "./position";

export interface MarketSnapshot {
  /** TWAP price, X18 */
  twapX18: bigint;
  /** fresh spot price, X18; undefined when stale. Market opens fill at the worse of spot and TWAP. */
  spotX18?: bigint;
  /** min(spot, twap) depth, lamports */
  depthSafe: bigint;
  oi: MarketOi;
}

export interface PoolSnapshot {
  /** pool equity used for limits, lamports */
  equity: bigint;
  /** locked notional, lamports (for utilization) */
  locked: bigint;
  /** sum over markets of |long - short|, lamports */
  absNetExposure: bigint;
}

export interface TicketQuote {
  lMax: bigint;
  /** expected fill price (the program's `fill_price`), X18 */
  fillX18: bigint;
  open: OpenResult;
  liqPriceX18: bigint;
  impactRateE9: bigint;
  /** hourly borrow rate after this position is added, E9 */
  borrowRateHE9: bigint;
  /** borrow per hour on this position, lamports */
  borrowPerHour: bigint;
  limits: { ok: boolean; error?: LimitError; maxCollateral: bigint; maxNotional: bigint };
}

/** Everything the ticket shows for a market order, computed exactly as the program will at fill time. */
export function quoteOpen(
  input: { side: Side; collateral: bigint; leverage: bigint },
  market: MarketSnapshot,
  pool: PoolSnapshot,
  p: ProtocolParams,
): TicketQuote {
  const lMax = maxLeverage(market.depthSafe, p);
  const fillX18 = fillPriceX18(input.side, true, market.spotX18, market.twapX18);
  const open = computeOpen(
    { side: input.side, collateral: input.collateral, leverage: input.leverage, priceX18: fillX18, depth: market.depthSafe },
    p,
  );
  const liq = lMax > 0n
    ? liquidationPriceX18(
        { side: input.side, size: open.size, entryPriceX18: fillX18, collateral: open.collateral },
        lMax,
        p,
      )
    : 0n;
  const u = utilizationE9(pool.locked + open.notional, pool.equity);
  const rate = borrowRateHE9(u, p);
  const limits = checkOpenLimits(
    {
      side: input.side,
      collateral: input.collateral,
      leverage: input.leverage,
      lMax,
      depthSafe: market.depthSafe,
      poolEquity: pool.equity,
      oi: market.oi,
      poolAbsNetExposure: pool.absNetExposure,
    },
    p,
  );
  return {
    lMax,
    fillX18,
    open,
    liqPriceX18: liq,
    impactRateE9: impactRateE9(open.notional, market.depthSafe, p),
    borrowRateHE9: rate,
    borrowPerHour: mulDivFloor(open.notional, rate, E9),
    limits,
  };
}

export type TicketButton =
  | { kind: "connect" }
  | { kind: "createVault" }
  | { kind: "addMargin" }
  | { kind: "enterSize" }
  | { kind: "blocked"; reason: string }
  | { kind: "submit"; side: Side }
  | { kind: "waiting"; slotsLeft: number };

/** Button state machine from §8.2. */
export function ticketButton(s: {
  mode: "test" | "real";
  connected: boolean;
  hasVault: boolean;
  vaultBalance: bigint;
  sizeEntered: boolean;
  blockedReason?: string;
  pendingSlotsLeft?: number;
  side: Side;
}): TicketButton {
  if (s.pendingSlotsLeft !== undefined) return { kind: "waiting", slotsLeft: s.pendingSlotsLeft };
  if (s.mode === "real") {
    if (!s.connected) return { kind: "connect" };
    if (!s.hasVault) return { kind: "createVault" };
    if (s.vaultBalance === 0n) return { kind: "addMargin" };
  }
  if (!s.sizeEntered) return { kind: "enterSize" };
  if (s.blockedReason) return { kind: "blocked", reason: s.blockedReason };
  return { kind: "submit", side: s.side };
}
