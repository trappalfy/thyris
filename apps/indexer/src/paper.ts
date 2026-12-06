/**
 * Test funds (§6.4): paper trading with exactly the program's mechanics from @thyris/core.
 * Request + fulfil after MIN_DELAY_SLOTS at the worse of spot and TWAP (`fillPriceX18`), TTL expiry
 * with refund, slippage cancel,
 * limit/TP/SL triggers, liquidations, profit cap, Settling, borrow index on a virtual paper pool.
 * State is in memory (hot path) and written through to a PaperStore (Postgres in production).
 */
import { randomUUID } from "node:crypto";
import {
  E9,
  ERROR_COPY,
  MathError,
  acceptablePrice,
  accrueBorrowIndex,
  atProfitCap,
  borrowRateHE9,
  checkOpenLimits,
  computeClose,
  computeDecrease,
  computeIncrease,
  computeLiquidation,
  computeOpen,
  equity,
  fillPriceX18,
  formatSol,
  lamportsToSol,
  priceX18ToSolPerToken,
  spotForFill,
  statusAllows,
  triggerFill,
  triggerFires,
  utilizationE9,
  withinSlippage,
  type CloseReasonLabel,
  type LimitError,
  type MarketOi,
  type MarketStatus,
  type OracleRead,
  type PaperAccount,
  type PaperOrder,
  type PaperOrderKind,
  type PaperOrderState,
  type PaperPosition,
  type PaperSide,
  type PaperTrade,
  type PositionState,
  type ProtocolParams,
} from "@thyris/core";
import { nowSec } from "./util";

/** default slippage for market orders when the client sends none: 1% */
export const DEFAULT_SLIPPAGE_E9 = 10_000_000n;
export const MAX_SLIPPAGE_E9 = 500_000_000n;
export const MAX_PENDING_ORDERS = 20;
export const MAX_POSITIONS = 50;
const KEEP_FINISHED_ORDERS = 50;
const KEEP_TRADES = 100;

export interface PaperMarket {
  mint: string;
  symbol: string;
  decimals: number;
  status: MarketStatus;
  lMax: bigint;
  oracle: OracleRead | null;
}

export interface PaperMarkets {
  get(mint: string): PaperMarket | undefined;
}

export interface Pos {
  id: string;
  owner: string;
  mint: string;
  symbol: string;
  decimals: number;
  leverage: number;
  /** L_max of the market when the position was opened or last increased; sets mmr = 0.5 / L_max */
  lMax: bigint;
  state: PositionState;
  tp: bigint | null;
  sl: bigint | null;
  openedAt: number;
}

export interface Order {
  id: string;
  owner: string;
  mint: string;
  symbol: string;
  decimals: number;
  kind: PaperOrderKind;
  side: PaperSide;
  collateral: bigint;
  leverage: number;
  /** limit level (limit), acceptable price (market), 0 (close/decrease) */
  priceX18: bigint;
  tp: bigint | null;
  sl: bigint | null;
  reduceOnly: boolean;
  createdSlot: bigint;
  createdAt: number;
  state: PaperOrderState;
  reason: string | null;
  positionId: string | null;
  fractionE9: bigint | null;
  updatedAt: number;
}

export interface LoadedAccount {
  owner: string;
  balance: bigint;
  createdAt: number;
  positions: Pos[];
  /** pending orders plus the most recent finished ones */
  orders: Order[];
  /** newest first */
  trades: PaperTrade[];
}

export type PaperWrite =
  | { t: "account"; owner: string; balance: bigint; createdAt: number; now: number }
  | { t: "position"; pos: Pos }
  | { t: "positionDelete"; id: string }
  | { t: "order"; order: Order }
  | { t: "trade"; owner: string; trade: PaperTrade }
  | { t: "reset"; owner: string; balance: bigint; now: number }
  | { t: "pool"; borrowIndexX18: bigint; lastAccrual: number };

export interface PaperStore {
  loadAccount(owner: string): Promise<LoadedAccount | null>;
  /** owners with open positions or pending orders */
  activeOwners(): Promise<string[]>;
  loadPool(): Promise<{ borrowIndexX18: bigint; lastAccrual: number } | null>;
  /** enqueue writes; applied in order */
  write(ops: PaperWrite[]): void;
}

export interface PaperEvents {
  accountChanged(owner: string): void;
  fill(owner: string, orderId: string, ok: boolean, reason: string | null): void;
  poolChanged?(): void;
}

export class PaperError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface Account {
  owner: string;
  balance: bigint;
  createdAt: number;
  persisted: boolean;
  positions: Map<string, Pos>;
  orders: Map<string, Order>;
  trades: PaperTrade[];
  touchedAt: number;
}

export interface PaperOpenInput {
  owner: string;
  mint: string;
  side: PaperSide;
  kind: "market" | "limit";
  collateral: bigint;
  leverage: bigint;
  slippageE9?: bigint;
  limitX18?: bigint;
  tpX18?: bigint | null;
  slX18?: bigint | null;
}

export interface PaperPoolSnapshot {
  equity: bigint;
  locked: bigint;
  absNetExposure: bigint;
  borrowIndexX18: bigint;
  borrowRateHE9: bigint;
  utilizationE9: bigint;
}

const sol = (lamports: bigint) => formatSol(lamportsToSol(lamports));

/** user-facing copy for a failed limit check */
export function limitErrorCopy(err: LimitError, ctx: { maxCollateral: bigint; lMax: bigint; p: ProtocolParams }): string {
  switch (err) {
    case "BelowMinCollateral":
      return ERROR_COPY.BelowMinCollateral(sol(ctx.p.minCollateralLamports));
    case "AboveMaxCollateral":
      return ERROR_COPY.AboveMaxCollateral(sol(ctx.p.maxCollateralLamports));
    case "LeverageTooHigh":
      return ERROR_COPY.LeverageTooHigh(ctx.lMax.toString());
    case "PoolTooThin":
      return ERROR_COPY.PoolTooThin(sol(ctx.maxCollateral));
    case "SideFull":
    case "NetExposure":
      return ERROR_COPY.SideFull();
  }
}

function statusCopy(status: MarketStatus): string {
  if (status === "settling") return ERROR_COPY.Settling();
  if (status === "delisted") return ERROR_COPY.Delisted();
  return ERROR_COPY.ReduceOnly();
}

export interface PaperEngineOptions {
  params: ProtocolParams;
  markets: PaperMarkets;
  store: PaperStore;
  events: PaperEvents;
  testBalance: bigint;
  poolEquity: bigint;
  now?: () => number;
}

export class PaperEngine {
  readonly params: ProtocolParams;
  private readonly accounts = new Map<string, Account>();
  private readonly loading = new Map<string, Promise<Account | null>>();
  private readonly pending = new Map<string, Order>();
  private readonly positions = new Map<string, Pos>();
  private readonly oi = new Map<string, MarketOi>();
  borrowIndexX18 = 0n;
  lastAccrual = 0;
  private lastPoolWrite = 0;
  lastTickAt = 0;
  lastTickSlot = 0n;
  private writes: PaperWrite[] = [];
  private changed = new Set<string>();
  private fills: { owner: string; orderId: string; ok: boolean; reason: string | null }[] = [];
  private lastEviction = 0;
  private now: () => number;

  constructor(private readonly o: PaperEngineOptions) {
    this.params = o.params;
    this.now = o.now ?? nowSec;
  }

  async init() {
    const pool = await this.o.store.loadPool();
    if (pool) {
      this.borrowIndexX18 = pool.borrowIndexX18;
      this.lastAccrual = pool.lastAccrual;
    }
    for (const owner of await this.o.store.activeOwners()) await this.load(owner, false);
  }

  // ------------------------------------------------------------ queries

  oiFor(mint: string): MarketOi {
    return this.oi.get(mint) ?? { longNotional: 0n, shortNotional: 0n };
  }

  /** mints with open positions or pending orders (markets that must not be dropped) */
  mintsInUse(): Set<string> {
    const s = new Set<string>();
    for (const p of this.positions.values()) s.add(p.mint);
    for (const o of this.pending.values()) s.add(o.mint);
    return s;
  }

  get openPositions() {
    return this.positions.size;
  }

  get pendingOrders() {
    return this.pending.size;
  }

  pool(): PaperPoolSnapshot {
    let locked = 0n;
    let absNet = 0n;
    for (const oi of this.oi.values()) {
      locked += oi.longNotional + oi.shortNotional;
      const net = oi.longNotional - oi.shortNotional;
      absNet += net < 0n ? -net : net;
    }
    const u = utilizationE9(locked, this.o.poolEquity);
    return {
      equity: this.o.poolEquity,
      locked,
      absNetExposure: absNet,
      borrowIndexX18: this.borrowIndexX18,
      borrowRateHE9: borrowRateHE9(u, this.params),
      utilizationE9: u,
    };
  }

  /** Account view; unknown owners get a fresh (unsaved) account. */
  async account(owner: string): Promise<PaperAccount> {
    const a = await this.load(owner, false);
    return a ? this.view(a) : { owner, balance: this.o.testBalance.toString(), positions: [], orders: [], trades: [] };
  }

  /** Synchronous view of an in-memory account (stream snapshots), or null. */
  cachedAccount(owner: string): PaperAccount | null {
    const a = this.accounts.get(owner);
    return a ? this.view(a) : null;
  }

  // ------------------------------------------------------------ commands

  async placeOrder(req: PaperOpenInput, slot: bigint): Promise<{ orderId: string }> {
    const p = this.params;
    const a = (await this.load(req.owner, true))!;
    const m = this.o.markets.get(req.mint);
    if (!m) throw new PaperError(404, "Unknown market.");
    if (!statusAllows(m.status).open || m.lMax === 0n) throw new PaperError(400, statusCopy(m.status));
    if (req.collateral < p.minCollateralLamports) throw new PaperError(400, ERROR_COPY.BelowMinCollateral(sol(p.minCollateralLamports)));
    if (req.collateral > p.maxCollateralLamports) throw new PaperError(400, ERROR_COPY.AboveMaxCollateral(sol(p.maxCollateralLamports)));
    if (req.leverage < 1n || req.leverage > m.lMax) throw new PaperError(400, ERROR_COPY.LeverageTooHigh(m.lMax.toString()));
    if (!m.oracle || slot === 0n) throw new PaperError(409, ERROR_COPY.PriceCatchingUp());
    if (req.collateral > a.balance) throw new PaperError(400, ERROR_COPY.NotEnoughMargin(sol(req.collateral - a.balance)));
    if ([...a.orders.values()].filter((o) => o.state === "pending").length >= MAX_PENDING_ORDERS)
      throw new PaperError(429, "Too many open orders. Cancel one first.");
    if (a.positions.size >= MAX_POSITIONS) throw new PaperError(429, "Too many open positions.");

    // slippage is measured from the expected fill: the worse of spot and TWAP (H2), as the ticket quotes
    const expected = fillPriceX18(req.side, true, spotForFill(m.oracle), m.oracle.twap.priceX18);
    let priceX18: bigint;
    if (req.kind === "market") {
      const lim = this.limits(req.side, req.collateral, req.leverage, m);
      if (!lim.ok) throw new PaperError(400, limitErrorCopy(lim.error!, { maxCollateral: lim.maxCollateral, lMax: m.lMax, p }));
      const slip = req.slippageE9 ?? DEFAULT_SLIPPAGE_E9;
      if (slip < 0n || slip > MAX_SLIPPAGE_E9) throw new PaperError(400, "Slippage must be between 0% and 50%.");
      priceX18 = acceptablePrice(req.side, true, expected, slip);
    } else {
      if (!req.limitX18 || req.limitX18 <= 0n) throw new PaperError(400, "Set a limit price.");
      priceX18 = req.limitX18;
    }
    const ref = req.kind === "limit" ? priceX18 : expected;
    this.checkTriggerLevels(req.side, ref, req.tpX18 ?? null, req.slX18 ?? null);

    const now = this.now();
    const order: Order = {
      id: randomUUID(),
      owner: a.owner,
      mint: m.mint,
      symbol: m.symbol,
      decimals: m.decimals,
      kind: req.kind,
      side: req.side,
      collateral: req.collateral,
      leverage: Number(req.leverage),
      priceX18,
      tp: req.tpX18 ?? null,
      sl: req.slX18 ?? null,
      reduceOnly: false,
      createdSlot: slot,
      createdAt: now,
      state: "pending",
      reason: null,
      positionId: null,
      fractionE9: null,
      updatedAt: now,
    };
    a.balance -= req.collateral; // escrow
    a.orders.set(order.id, order);
    this.pending.set(order.id, order);
    this.saveAccount(a);
    this.writes.push({ t: "order", order: { ...order } });
    this.flush();
    return { orderId: order.id };
  }

  async requestClose(owner: string, positionId: string, fractionE9: bigint | undefined, slot: bigint): Promise<{ orderId: string }> {
    const a = await this.load(owner, false);
    const pos = a?.positions.get(positionId);
    if (!a || !pos) throw new PaperError(404, "Position not found.");
    const frac = fractionE9 ?? E9;
    if (frac <= 0n || frac > E9) throw new PaperError(400, "Close between 0% and 100% of the position.");
    const m = this.o.markets.get(pos.mint);
    if (m && !statusAllows(m.status).reduce) throw new PaperError(400, ERROR_COPY.Delisted());
    for (const o of this.pending.values())
      if (o.positionId === pos.id && (o.kind === "close" || o.kind === "decrease"))
        throw new PaperError(409, "A close for this position is already pending.");
    if (slot === 0n) throw new PaperError(409, ERROR_COPY.PriceCatchingUp());
    const now = this.now();
    const order: Order = {
      id: randomUUID(),
      owner: a.owner,
      mint: pos.mint,
      symbol: pos.symbol,
      decimals: pos.decimals,
      kind: frac === E9 ? "close" : "decrease",
      side: pos.state.side,
      collateral: 0n,
      leverage: pos.leverage,
      priceX18: 0n,
      tp: null,
      sl: null,
      reduceOnly: true,
      createdSlot: slot,
      createdAt: now,
      state: "pending",
      reason: null,
      positionId: pos.id,
      fractionE9: frac,
      updatedAt: now,
    };
    a.orders.set(order.id, order);
    this.pending.set(order.id, order);
    this.writes.push({ t: "order", order: { ...order } });
    this.changed.add(a.owner);
    this.flush();
    return { orderId: order.id };
  }

  async cancel(owner: string, orderId: string): Promise<void> {
    const a = await this.load(owner, false);
    const o = a?.orders.get(orderId);
    if (!a || !o) throw new PaperError(404, "Order not found.");
    if (o.state !== "pending") throw new PaperError(409, "This order is no longer open.");
    if (o.kind !== "limit") throw new PaperError(409, "This order is already filling and can't be cancelled.");
    this.finish(a, o, "cancelled", null, true);
    this.flush();
  }

  async setTriggers(owner: string, positionId: string, tp: bigint | null | undefined, sl: bigint | null | undefined): Promise<void> {
    const a = await this.load(owner, false);
    const pos = a?.positions.get(positionId);
    if (!a || !pos) throw new PaperError(404, "Position not found.");
    const m = this.o.markets.get(pos.mint);
    const ref = m?.oracle?.twap.priceX18;
    const nextTp = tp === undefined ? pos.tp : tp;
    const nextSl = sl === undefined ? pos.sl : sl;
    if (ref !== undefined) this.checkTriggerLevels(pos.state.side, ref, tp === undefined ? null : nextTp, sl === undefined ? null : nextSl);
    pos.tp = nextTp;
    pos.sl = nextSl;
    this.writes.push({ t: "position", pos: clonePos(pos) });
    this.changed.add(a.owner);
    this.flush();
  }

  async reset(owner: string): Promise<PaperAccount> {
    const a = (await this.load(owner, true))!;
    for (const pos of a.positions.values()) {
      this.oiAdd(pos.mint, pos.state.side, -pos.state.entryNotional);
      this.positions.delete(pos.id);
    }
    for (const o of a.orders.values()) this.pending.delete(o.id);
    a.positions.clear();
    a.orders.clear();
    a.trades = [];
    a.balance = this.o.testBalance;
    a.persisted = true;
    this.writes.push({ t: "reset", owner: a.owner, balance: a.balance, now: this.now() });
    this.changed.add(a.owner);
    this.flush();
    return this.view(a);
  }

  // ------------------------------------------------------------ tick

  /** Run once per price tick, after oracles are updated. */
  tick(slot: bigint, now: number = this.now()) {
    this.lastTickAt = now;
    this.lastTickSlot = slot;
    this.accrue(now);
    const p = this.params;
    const idx = this.borrowIndexX18;

    // positions: settle, liquidate, profit cap, SL, TP
    for (const pos of [...this.positions.values()]) {
      const m = this.o.markets.get(pos.mint);
      const oracle = m?.oracle;
      if (!m || !oracle) continue;
      const twap = oracle.twap.priceX18;
      const spot = spotForFill(oracle);
      const depth = oracle.depthSafe;
      try {
        if (m.status === "settling" || m.status === "delisted") {
          this.closePosition(pos, twap, depth, "Settled");
          continue;
        }
        // liquidation and the profit cap are judged on the TWAP; voluntary closes fill at the worse
        // of spot and TWAP (auto_close)
        const eq = equity(pos.state, twap, idx, pos.lMax, p);
        if (eq.liquidatable) {
          this.liquidate(pos, twap, depth);
          continue;
        }
        const side = pos.state.side;
        if (eq.profitCapHit) {
          this.closePosition(pos, fillPriceX18(side, false, spot, twap), depth, "Profit cap");
          continue;
        }
        const sl = pos.sl !== null ? triggerFill(side, "stopLoss", spot, twap, pos.sl) : undefined;
        if (sl !== undefined) {
          this.closePosition(pos, sl, depth, "SL");
          continue;
        }
        const tp = pos.tp !== null ? triggerFill(side, "takeProfit", spot, twap, pos.tp) : undefined;
        if (tp !== undefined) {
          this.closePosition(pos, tp, depth, "TP");
          continue;
        }
      } catch (e) {
        if (!(e instanceof MathError)) throw e;
      }
    }

    // orders, oldest first
    const orders = [...this.pending.values()].sort((x, y) => (x.createdSlot < y.createdSlot ? -1 : x.createdSlot > y.createdSlot ? 1 : x.createdAt - y.createdAt));
    for (const o of orders) {
      if (o.state !== "pending") continue;
      const a = this.accounts.get(o.owner);
      if (!a) continue;
      if (o.kind === "market") this.tryMarket(a, o, slot);
      else if (o.kind === "limit") this.tryLimit(a, o, slot);
      else this.tryClose(a, o, slot);
    }

    if (now - this.lastEviction > 300) this.evictIdle(now);
    this.flush();
  }

  private tryMarket(a: Account, o: Order, slot: bigint) {
    const p = this.params;
    const m = this.o.markets.get(o.mint);
    if (m && (m.status === "settling" || m.status === "delisted")) return this.finish(a, o, "cancelled", statusCopy(m.status), true);
    if (slot < o.createdSlot + p.minDelaySlots) return;
    if (slot > o.createdSlot + p.requestTtlSlots) return this.finish(a, o, "expired", ERROR_COPY.Expired(), true);
    if (!m) return;
    if (!m.oracle || m.oracle.openIssues.length > 0) return;
    if (!statusAllows(m.status).open || m.lMax === 0n) return;
    if (!this.limits(o.side, o.collateral, BigInt(o.leverage), m).ok) return;
    const fill = fillPriceX18(o.side, true, spotForFill(m.oracle), m.oracle.twap.priceX18);
    if (!withinSlippage(o.side, true, fill, o.priceX18)) return this.finish(a, o, "cancelled", ERROR_COPY.Slippage(), true);
    this.fillOpen(a, o, fill, m);
  }

  private tryLimit(a: Account, o: Order, slot: bigint) {
    const m = this.o.markets.get(o.mint);
    if (m && (m.status === "settling" || m.status === "delisted")) return this.finish(a, o, "cancelled", statusCopy(m.status), true);
    if (slot < o.createdSlot + this.params.minDelaySlots) return;
    if (!m) return;
    if (!m.oracle || m.oracle.openIssues.length > 0) return;
    const fill = triggerFill(o.side, "limitOpen", spotForFill(m.oracle), m.oracle.twap.priceX18, o.priceX18);
    if (fill === undefined) return;
    if (!statusAllows(m.status).open || m.lMax === 0n) return;
    if (!this.limits(o.side, o.collateral, BigInt(o.leverage), m).ok) return;
    this.fillOpen(a, o, fill, m);
  }

  private tryClose(a: Account, o: Order, slot: bigint) {
    const p = this.params;
    if (slot < o.createdSlot + p.minDelaySlots) return;
    const pos = o.positionId ? this.positions.get(o.positionId) : undefined;
    if (!pos) return this.finish(a, o, "cancelled", null, false);
    const m = this.o.markets.get(pos.mint);
    if (!m?.oracle) {
      if (slot > o.createdSlot + p.requestTtlSlots) this.finish(a, o, "expired", ERROR_COPY.Expired(), false);
      return;
    }
    try {
      const fill = fillPriceX18(pos.state.side, false, spotForFill(m.oracle), m.oracle.twap.priceX18);
      this.decrease(pos, o.fractionE9 ?? E9, fill, m.oracle.depthSafe, "You");
      o.positionId = pos.id;
      this.finish(a, o, "filled", null, false);
    } catch (e) {
      if (!(e instanceof MathError)) throw e;
      this.finish(a, o, "rejected", null, false);
    }
  }

  // ------------------------------------------------------------ mechanics

  private limits(side: PaperSide, collateral: bigint, leverage: bigint, m: PaperMarket) {
    const pool = this.pool();
    return checkOpenLimits(
      {
        side,
        collateral,
        leverage,
        lMax: m.lMax,
        depthSafe: m.oracle?.depthSafe ?? 0n,
        poolEquity: pool.equity,
        oi: this.oiFor(m.mint),
        poolAbsNetExposure: pool.absNetExposure,
      },
      this.params,
    );
  }

  private checkTriggerLevels(side: PaperSide, refX18: bigint, tp: bigint | null, sl: bigint | null) {
    if (tp !== null) {
      if (tp <= 0n) throw new PaperError(400, "Set a take profit price.");
      if (triggerFires(side, "takeProfit", refX18, tp))
        throw new PaperError(400, side === "long" ? "Take profit must be above the current price." : "Take profit must be below the current price.");
    }
    if (sl !== null) {
      if (sl <= 0n) throw new PaperError(400, "Set a stop loss price.");
      if (triggerFires(side, "stopLoss", refX18, sl))
        throw new PaperError(400, side === "long" ? "Stop loss must be below the current price." : "Stop loss must be above the current price.");
    }
  }

  /** markets with any open position (the program's `active_oi_markets`) */
  private activeOiMarkets(): Set<string> {
    return new Set([...this.positions.values()].map((x) => x.mint));
  }

  private fillOpen(a: Account, o: Order, priceX18: bigint, m: PaperMarket) {
    const p = this.params;
    const depth = m.oracle!.depthSafe;
    const now = this.now();
    // H1: a market without positions may become active only below MAX_ACTIVE_OI_MARKETS
    const active = this.activeOiMarkets();
    if (!active.has(o.mint) && BigInt(active.size) >= p.maxActiveOiMarkets) return this.finish(a, o, "cancelled", ERROR_COPY.MarketsFull(), true);
    try {
      const existing = [...a.positions.values()].find((x) => x.mint === o.mint && x.state.side === o.side);
      // L2: adding margin must not lift the cap over profit the position already has
      if (existing && atProfitCap(existing.state, priceX18, p)) return this.finish(a, o, "cancelled", ERROR_COPY.AtProfitCap(), true);
      if (existing) {
        const inc = computeIncrease(existing.state, { collateral: o.collateral, leverage: BigInt(o.leverage), priceX18, depth }, this.borrowIndexX18, p);
        if (inc.size === 0n) throw new MathError("Negative", "size");
        this.oiAdd(o.mint, o.side, inc.next.entryNotional - existing.state.entryNotional);
        existing.state = inc.next;
        existing.lMax = m.lMax;
        existing.leverage = Math.round((Number(inc.next.entryNotional) / Number(inc.next.initialCollateral)) * 100) / 100;
        if (o.tp !== null) existing.tp = o.tp;
        if (o.sl !== null) existing.sl = o.sl;
        this.writes.push({ t: "position", pos: clonePos(existing) });
        this.trade(a, existing, "increase", null, priceX18, inc.size, null, inc.openFee + inc.impactFee + inc.borrowSettled);
        o.positionId = existing.id;
      } else {
        const r = computeOpen({ side: o.side, collateral: o.collateral, leverage: BigInt(o.leverage), priceX18, depth }, p);
        if (r.size === 0n) throw new MathError("Negative", "size");
        const pos: Pos = {
          id: randomUUID(),
          owner: a.owner,
          mint: o.mint,
          symbol: o.symbol,
          decimals: o.decimals,
          leverage: o.leverage,
          lMax: m.lMax,
          state: {
            side: o.side,
            size: r.size,
            entryPriceX18: priceX18,
            collateral: r.collateral,
            initialCollateral: o.collateral,
            entryNotional: r.entryNotional,
            borrowIndexX18: this.borrowIndexX18,
          },
          tp: o.tp,
          sl: o.sl,
          openedAt: now,
        };
        a.positions.set(pos.id, pos);
        this.positions.set(pos.id, pos);
        this.oiAdd(o.mint, o.side, r.entryNotional);
        this.writes.push({ t: "position", pos: clonePos(pos) });
        this.trade(a, pos, "open", null, priceX18, r.size, null, r.openFee + r.impactFee);
        o.positionId = pos.id;
      }
      this.finish(a, o, "filled", null, false);
    } catch (e) {
      if (!(e instanceof MathError)) throw e;
      this.finish(a, o, "rejected", "This size is too small to open.", true);
    }
  }

  private closePosition(pos: Pos, priceX18: bigint, depth: bigint, reason: CloseReasonLabel) {
    const a = this.accounts.get(pos.owner);
    if (!a) return;
    const r = computeClose({ pos: pos.state, priceX18, depth, borrowIndexNowX18: this.borrowIndexX18 }, this.params);
    a.balance += r.payout;
    this.removePosition(a, pos);
    this.trade(a, pos, "close", reason, priceX18, pos.state.size, r.payout - pos.state.collateral, r.fees);
    this.saveAccount(a);
  }

  private decrease(pos: Pos, fractionE9: bigint, priceX18: bigint, depth: bigint, reason: CloseReasonLabel) {
    if (fractionE9 >= E9) return this.closePosition(pos, priceX18, depth, reason);
    const a = this.accounts.get(pos.owner);
    if (!a) return;
    const r = computeDecrease(pos.state, fractionE9, priceX18, depth, this.borrowIndexX18, this.params);
    const sliceCollateral = r.next ? pos.state.collateral - r.next.collateral : pos.state.collateral;
    const sliceSize = r.next ? pos.state.size - r.next.size : pos.state.size;
    a.balance += r.slice.payout;
    if (!r.next) {
      this.removePosition(a, pos);
      this.trade(a, pos, "close", reason, priceX18, sliceSize, r.slice.payout - sliceCollateral, r.slice.fees);
    } else {
      this.oiAdd(pos.mint, pos.state.side, r.next.entryNotional - pos.state.entryNotional);
      pos.state = r.next;
      this.writes.push({ t: "position", pos: clonePos(pos) });
      this.trade(a, pos, "decrease", reason, priceX18, sliceSize, r.slice.payout - sliceCollateral, r.slice.fees);
    }
    this.saveAccount(a);
  }

  private liquidate(pos: Pos, twapX18: bigint, depth: bigint) {
    const a = this.accounts.get(pos.owner);
    if (!a) return;
    const r = computeLiquidation({ pos: pos.state, priceX18: twapX18, depth, borrowIndexNowX18: this.borrowIndexX18 }, this.params);
    this.removePosition(a, pos);
    this.trade(a, pos, "liquidation", "Liquidated", twapX18, pos.state.size, -pos.state.collateral, r.fees);
    this.saveAccount(a);
  }

  private removePosition(a: Account, pos: Pos) {
    this.oiAdd(pos.mint, pos.state.side, -pos.state.entryNotional);
    a.positions.delete(pos.id);
    this.positions.delete(pos.id);
    this.writes.push({ t: "positionDelete", id: pos.id });
    // pending closes for this position are moot now
    for (const o of [...this.pending.values()])
      if (o.positionId === pos.id && (o.kind === "close" || o.kind === "decrease")) this.finish(a, o, "cancelled", null, false);
  }

  private finish(a: Account, o: Order, state: PaperOrderState, reason: string | null, refund: boolean) {
    o.state = state;
    o.reason = reason;
    o.updatedAt = this.now();
    this.pending.delete(o.id);
    if (refund && o.collateral > 0n) {
      a.balance += o.collateral;
      this.saveAccount(a);
    }
    this.writes.push({ t: "order", order: { ...o } });
    this.fills.push({ owner: a.owner, orderId: o.id, ok: state === "filled", reason });
    this.changed.add(a.owner);
    this.trimOrders(a);
  }

  private trade(
    a: Account,
    pos: Pos,
    action: PaperTrade["action"],
    reason: CloseReasonLabel | null,
    priceX18: bigint,
    size: bigint,
    pnl: bigint | null,
    fees: bigint,
  ) {
    const t: PaperTrade = {
      id: randomUUID(),
      mint: pos.mint,
      symbol: pos.symbol,
      side: pos.state.side,
      action,
      reason,
      priceSol: priceX18ToSolPerToken(priceX18, pos.decimals),
      sizeTokens: Number(size) / 10 ** pos.decimals,
      pnlSol: pnl === null ? null : lamportsToSol(pnl),
      feesSol: lamportsToSol(fees),
      at: this.now(),
    };
    a.trades.unshift(t);
    if (a.trades.length > KEEP_TRADES) a.trades.length = KEEP_TRADES;
    this.writes.push({ t: "trade", owner: a.owner, trade: t });
    this.changed.add(a.owner);
  }

  private oiAdd(mint: string, side: PaperSide, delta: bigint) {
    const cur = this.oi.get(mint) ?? { longNotional: 0n, shortNotional: 0n };
    const next =
      side === "long"
        ? { longNotional: cur.longNotional + delta, shortNotional: cur.shortNotional }
        : { longNotional: cur.longNotional, shortNotional: cur.shortNotional + delta };
    if (next.longNotional < 0n) next.longNotional = 0n;
    if (next.shortNotional < 0n) next.shortNotional = 0n;
    if (next.longNotional === 0n && next.shortNotional === 0n) this.oi.delete(mint);
    else this.oi.set(mint, next);
    this.o.events.poolChanged?.();
  }

  private accrue(now: number) {
    if (this.lastAccrual === 0) {
      this.lastAccrual = now;
      this.writes.push({ t: "pool", borrowIndexX18: this.borrowIndexX18, lastAccrual: now });
      return;
    }
    const dt = now - this.lastAccrual;
    if (dt <= 0) return;
    const pool = this.pool();
    this.borrowIndexX18 = accrueBorrowIndex(this.borrowIndexX18, pool.borrowRateHE9, BigInt(dt));
    this.lastAccrual = now;
    if (now - this.lastPoolWrite >= 10) {
      this.lastPoolWrite = now;
      this.writes.push({ t: "pool", borrowIndexX18: this.borrowIndexX18, lastAccrual: now });
    }
  }

  // ------------------------------------------------------------ accounts

  private saveAccount(a: Account) {
    a.persisted = true;
    a.touchedAt = this.now();
    this.writes.push({ t: "account", owner: a.owner, balance: a.balance, createdAt: a.createdAt, now: this.now() });
    this.changed.add(a.owner);
  }

  private trimOrders(a: Account) {
    const finished = [...a.orders.values()].filter((o) => o.state !== "pending");
    if (finished.length <= KEEP_FINISHED_ORDERS) return;
    finished.sort((x, y) => y.updatedAt - x.updatedAt);
    for (const o of finished.slice(KEEP_FINISHED_ORDERS)) a.orders.delete(o.id);
  }

  /** Load from memory or the store. `create` makes a new account when none exists. */
  private async load(owner: string, create: boolean): Promise<Account | null> {
    const hit = this.accounts.get(owner);
    if (hit) {
      hit.touchedAt = this.now();
      return hit;
    }
    let p = this.loading.get(owner);
    if (!p) {
      p = this.o.store.loadAccount(owner).then((l) => {
        const again = this.accounts.get(owner);
        if (again) return again;
        if (!l) return null;
        const a: Account = {
          owner,
          balance: l.balance,
          createdAt: l.createdAt,
          persisted: true,
          positions: new Map(),
          orders: new Map(),
          trades: l.trades.slice(0, KEEP_TRADES),
          touchedAt: this.now(),
        };
        for (const raw of l.positions) {
          const pos = clonePos(raw);
          a.positions.set(pos.id, pos);
          this.positions.set(pos.id, pos);
          this.oiAdd(pos.mint, pos.state.side, pos.state.entryNotional);
        }
        for (const o of l.orders) {
          a.orders.set(o.id, o);
          if (o.state === "pending") this.pending.set(o.id, o);
        }
        this.accounts.set(owner, a);
        return a;
      });
      this.loading.set(owner, p);
      p.finally(() => this.loading.delete(owner)).catch(() => {});
    }
    const a = await p;
    if (a || !create) return a;
    const existing = this.accounts.get(owner);
    if (existing) return existing;
    const now = this.now();
    const fresh: Account = {
      owner,
      balance: this.o.testBalance,
      createdAt: now,
      persisted: false,
      positions: new Map(),
      orders: new Map(),
      trades: [],
      touchedAt: now,
    };
    this.accounts.set(owner, fresh);
    return fresh;
  }

  private evictIdle(now: number) {
    this.lastEviction = now;
    for (const [owner, a] of this.accounts) {
      if (a.positions.size > 0 || [...a.orders.values()].some((o) => o.state === "pending")) continue;
      if (now - a.touchedAt > 3600) this.accounts.delete(owner);
    }
  }

  private flush() {
    if (this.writes.length) this.o.store.write(this.writes.splice(0));
    for (const owner of this.changed) this.o.events.accountChanged(owner);
    this.changed.clear();
    for (const f of this.fills.splice(0)) this.o.events.fill(f.owner, f.orderId, f.ok, f.reason);
  }

  // ------------------------------------------------------------ views

  private view(a: Account): PaperAccount {
    const orders = [...a.orders.values()].sort((x, y) => {
      if ((x.state === "pending") !== (y.state === "pending")) return x.state === "pending" ? -1 : 1;
      return y.createdAt - x.createdAt;
    });
    return {
      owner: a.owner,
      balance: a.balance.toString(),
      positions: [...a.positions.values()].sort((x, y) => y.openedAt - x.openedAt).map(positionView),
      orders: orders.map(orderView),
      trades: a.trades.map((t) => ({ ...t })),
    };
  }
}

function clonePos(p: Pos): Pos {
  return { ...p, state: { ...p.state } };
}

export function positionView(p: Pos): PaperPosition {
  return {
    id: p.id,
    mint: p.mint,
    symbol: p.symbol,
    side: p.state.side,
    leverage: p.leverage,
    size: p.state.size.toString(),
    entryPriceX18: p.state.entryPriceX18.toString(),
    collateral: p.state.collateral.toString(),
    initialCollateral: p.state.initialCollateral.toString(),
    entryNotional: p.state.entryNotional.toString(),
    borrowIndexX18: p.state.borrowIndexX18.toString(),
    decimals: p.decimals,
    tp: p.tp === null ? null : p.tp.toString(),
    sl: p.sl === null ? null : p.sl.toString(),
    openedAt: p.openedAt,
  };
}

export function orderView(o: Order): PaperOrder {
  return {
    id: o.id,
    mint: o.mint,
    symbol: o.symbol,
    kind: o.kind,
    side: o.side,
    collateral: o.collateral.toString(),
    leverage: o.leverage,
    priceX18: o.priceX18.toString(),
    tp: o.tp === null ? null : o.tp.toString(),
    sl: o.sl === null ? null : o.sl.toString(),
    reduceOnly: o.reduceOnly,
    createdSlot: o.createdSlot.toString(),
    createdAt: o.createdAt,
    state: o.state,
    reason: o.reason,
    positionId: o.positionId,
    fractionE9: o.fractionE9 === null ? null : o.fractionE9.toString(),
  };
}
