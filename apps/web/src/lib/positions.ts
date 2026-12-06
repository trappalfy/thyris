import {
  E9,
  equity,
  lamportsToSol,
  liquidationPriceX18,
  priceX18ToSolPerToken,
  solPerTokenToPriceX18,
  type EquityBreakdown,
  type MarketDetail,
  type PaperPosition,
  type PositionState,
  type ProtocolParams,
} from "@thyris/core";

/** Everything a position row shows, computed with the same core math the engine uses. */
export interface PositionView {
  pos: PaperPosition;
  state: PositionState;
  /** mark = market TWAP when known (closes fill there), else spot */
  markX18: bigint | null;
  markSol: number | null;
  entrySol: number;
  sizeTokens: number;
  /** current notional, SOL */
  valueSol: number | null;
  collateralSol: number;
  eq: EquityBreakdown | null;
  pnlSol: number | null;
  /** PnL as a fraction of the initial margin */
  pnlFrac: number | null;
  liqSol: number | null;
  tpSol: number | null;
  slSol: number | null;
}

export function toState(p: PaperPosition): PositionState {
  return {
    side: p.side,
    size: BigInt(p.size),
    entryPriceX18: BigInt(p.entryPriceX18),
    collateral: BigInt(p.collateral),
    initialCollateral: BigInt(p.initialCollateral),
    entryNotional: BigInt(p.entryNotional),
    borrowIndexX18: BigInt(p.borrowIndexX18),
  };
}

export function markFrom(detail: MarketDetail | null | undefined): bigint | null {
  if (!detail) return null;
  if (detail.oracle?.twapX18 && detail.oracle.twapX18 !== "0") return BigInt(detail.oracle.twapX18);
  if (detail.priceSol > 0) return solPerTokenToPriceX18(detail.priceSol, detail.decimals);
  return null;
}

/** A position as the app reads it. On chain it also carries the L_max stored at open/increase (maintenance = 0.5 / L_max). */
export type PositionLike = PaperPosition & { lMax?: number };

export function viewPosition(
  pos: PositionLike,
  detail: MarketDetail | null | undefined,
  borrowIndexNowX18: bigint | null,
  params: ProtocolParams,
): PositionView {
  const state = toState(pos);
  const markX18 = markFrom(detail);
  const lMax = BigInt(pos.lMax || detail?.lMax || pos.leverage || 3);
  const eq = markX18 !== null ? equity(state, markX18, borrowIndexNowX18 ?? state.borrowIndexX18, lMax, params) : null;
  const liq = liquidationPriceX18(state, lMax, params);
  const sol = (x18: bigint) => priceX18ToSolPerToken(x18, pos.decimals);
  const scale = 10 ** pos.decimals;
  return {
    pos,
    state,
    markX18,
    markSol: markX18 !== null ? sol(markX18) : null,
    entrySol: sol(state.entryPriceX18),
    sizeTokens: Number(state.size) / scale,
    valueSol: markX18 !== null ? lamportsToSol((state.size * markX18) / 10n ** 18n) : null,
    collateralSol: lamportsToSol(state.collateral),
    eq,
    pnlSol: eq ? lamportsToSol(eq.pnl - eq.borrow) : null,
    pnlFrac: eq && state.initialCollateral > 0n ? Number(((eq.pnl - eq.borrow) * E9) / state.initialCollateral) / 1e9 : null,
    liqSol: liq > 0n ? sol(liq) : null,
    tpSol: pos.tp ? sol(BigInt(pos.tp)) : null,
    slSol: pos.sl ? sol(BigInt(pos.sl)) : null,
  };
}

/** Account totals in lamports. Equity = free balance + what each position would return if closed now. */
export function accountTotals(balance: bigint, views: PositionView[]) {
  let used = 0n;
  let eq = 0n;
  for (const v of views) {
    used += v.state.collateral;
    // what closing everything would return now; a position can't owe more than its margin
    eq += v.eq ? (v.eq.equity > 0n ? v.eq.equity : 0n) : v.state.collateral;
  }
  return { equity: balance + eq, available: balance, marginUsed: used };
}
