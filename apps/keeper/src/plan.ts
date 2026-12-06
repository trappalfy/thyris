import {
  PriceBuffer,
  accrueBorrowIndex,
  borrowRateHE9,
  canList,
  computeLiquidation,
  equity,
  nextMarketStatus,
  readOracle,
  triggerFill,
  utilizationE9,
  type OracleRead,
  type ProtocolParams,
} from "@thyris/core";
import type { Action, KMarket, Snapshot } from "./model";

export interface PlanOptions {
  /** min slots between two cranks of one market after its pool moved */
  crankMinSlots: bigint;
  /** slot of the last crank this keeper sent per market (sent, not necessarily landed) */
  lastCrankSent: ReadonlyMap<string, bigint>;
  listMarkets: boolean;
  /** stop listing once this many markets exist */
  maxMarkets: number;
  /** listings per plan, keeps rent spend gradual */
  maxListingsPerTick: number;
}

/** Slots before the 5-minute ReduceOnly staleness at which an idle market gets a heartbeat crank. */
export const HEARTBEAT_MARGIN_SLOTS = 280n;

const ORDER: Record<Action["kind"], number> = {
  liquidate: 0,
  settle: 1,
  updateStatus: 2,
  fulfill: 3,
  trigger: 4,
  profitCap: 5,
  cancelExpired: 6,
  crank: 7,
  list: 8,
};

export interface MarketView {
  market: KMarket;
  oracle: OracleRead | undefined;
  latestSlot: bigint;
}

export function viewMarket(m: KMarket, slot: bigint, p: ProtocolParams): MarketView {
  const sorted = [...m.samples].sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0));
  const buf = PriceBuffer.from(sorted);
  const latest = buf.latest();
  return { market: m, oracle: readOracle(buf, slot, p), latestSlot: latest ? latest.slot : 0n };
}

/** Pool borrow index advanced to `nowSecs`, the way the program accrues it before using it. */
export function borrowIndexNow(s: Snapshot, p: ProtocolParams): bigint {
  const rate = borrowRateHE9(utilizationE9(s.pool.locked, s.pool.equity), p);
  return accrueBorrowIndex(s.pool.borrowIndexX18, rate, s.nowSecs - s.pool.lastAccrualSecs);
}

/**
 * Everything the keeper should do at this snapshot, most urgent first (§6.1):
 * liquidations protect the pool, Settling closes everyone at TWAP, status changes gate trading,
 * market requests have a TTL, triggers and profit caps follow, then price cranks and listings.
 * Pure: the same snapshot always gives the same plan. The program re-checks every condition.
 */
export function plan(s: Snapshot, p: ProtocolParams, o: PlanOptions): Action[] {
  const out: Action[] = [];
  const views = new Map<string, MarketView>();
  for (const m of s.markets) views.set(m.address, viewMarket(m, s.slot, p));
  const idxNow = borrowIndexNow(s, p);

  // a crank folded into another action this tick; the plain crank pass skips these markets
  const crankedBy = new Set<string>();
  const priceMoved = (v: MarketView) => v.market.poolChangedSlot > v.latestSlot;
  const crankable = (m: KMarket) => m.poolValid && m.crankable !== false && m.status !== "delisted";
  const openNeedsFresh = (v: MarketView) => !v.oracle || v.oracle.stale || priceMoved(v);

  // ---- market status (§3.7)
  for (const v of views.values()) {
    const m = v.market;
    if (m.status === "delisted") continue;
    if (!v.oracle && m.poolValid) continue; // no history yet: nothing to judge
    const next = nextMarketStatus(
      {
        status: m.status,
        adminReduceOnly: m.adminReduceOnly,
        slotNow: s.slot,
        lastSampleSlot: v.latestSlot,
        priceX18: v.oracle?.twap.priceX18 ?? 0n,
        depthSafe: v.oracle?.depthSafe ?? 0n,
        twapDepth: v.oracle?.twap.depth ?? 0n,
        history: m.history,
        poolValid: m.poolValid,
        oiLong: m.oiLong,
        oiShort: m.oiShort,
      },
      p,
    );
    if (next.status !== m.status) out.push({ kind: "updateStatus", market: m.address, from: m.status, to: next.status, reason: next.reason });
  }

  // ---- positions: settle, liquidate, profit cap
  for (const pos of s.positions) {
    const v = views.get(pos.market);
    if (!v?.oracle || pos.state.size === 0n) continue;
    const m = v.market;
    if (m.status === "delisted") continue;
    if (m.status === "settling") {
      out.push({ kind: "settle", market: m.address, position: pos.address });
      continue;
    }
    const price = v.oracle.twap.priceX18;
    // the program uses the L_max stored on the position (maintenance margin at open), not the market's current one
    const eq = equity(pos.state, price, idxNow, pos.lMax ?? m.lMax, p);
    if (eq.liquidatable) {
      const liq = computeLiquidation({ pos: pos.state, priceX18: price, depth: v.oracle.depthSafe, borrowIndexNowX18: idxNow }, p);
      out.push({ kind: "liquidate", market: m.address, position: pos.address, estBadDebt: liq.badDebt, estReward: liq.reward });
    } else if (eq.profitCapHit) {
      out.push({ kind: "profitCap", market: m.address, position: pos.address });
    }
  }

  // ---- market requests: fulfill after MIN_DELAY, cancel after TTL (§3.3)
  for (const r of s.requests) {
    const age = s.slot - r.createdSlot;
    if (age > p.requestTtlSlots) {
      out.push({ kind: "cancelExpired", market: r.market, request: r.address });
      continue;
    }
    if (age < p.minDelaySlots) continue;
    const v = views.get(r.market);
    if (!v) continue;
    const isOpen = r.kind === "open" || r.kind === "increase";
    // fulfill refuses (does not refund) an open while opens are paused or the market is ReduceOnly:
    // leave it to wait for the status to change or for cancel_expired after the TTL
    if (isOpen && (s.pool.pauseOpens || s.pool.pauseAll || v.market.status === "reduceOnly")) continue;
    // opens need a fresh sample; closes settle at TWAP but a moved pool should be sampled first
    const withCrank = crankable(v.market) && (isOpen ? openNeedsFresh(v) : priceMoved(v));
    if (withCrank) crankedBy.add(r.market);
    out.push({ kind: "fulfill", market: r.market, request: r.address, withCrank });
  }

  // ---- triggers (§3.3): limit opens and TP fire when the worse of live spot and TWAP reaches the
  // level, SL on the TWAP (triggerFill, as fulfill / auto_close decide); TP/SL not in the slot set
  const positionsByAddr = new Map(s.positions.map((x) => [x.address, x]));
  for (const t of s.triggers) {
    const v = views.get(t.market);
    if (!v?.oracle) continue;
    const st = v.market.status;
    if (st === "delisted" || st === "settling") continue; // Settling closes positions itself
    if (t.kind === "limitOpen" && (st !== "active" || s.pool.pauseOpens || s.pool.pauseAll)) continue;
    if (t.position && !positionsByAddr.has(t.position)) continue; // position already gone
    if (t.setSlot !== undefined && s.slot <= t.setSlot) continue;
    if (triggerFill(t.side, t.kind, v.market.spotX18, v.oracle.twap.priceX18, t.levelX18) === undefined) continue;
    const withCrank = t.kind === "limitOpen" ? crankable(v.market) && openNeedsFresh(v) : false;
    if (withCrank) crankedBy.add(t.market);
    out.push({ kind: "trigger", market: t.market, trigger: t.address, triggerKind: t.kind, ...(t.position ? { position: t.position } : {}), withCrank });
  }

  // ---- price cranks
  for (const v of views.values()) {
    const m = v.market;
    if (!crankable(m) || crankedBy.has(m.address)) continue;
    const sent = o.lastCrankSent.get(m.address) ?? 0n;
    const last = v.latestSlot > sent ? v.latestSlot : sent;
    const since = s.slot - last;
    const empty = m.samples.length === 0;
    const moved = priceMoved(v);
    const heartbeat = s.slot - v.latestSlot >= p.reduceOnlyStaleSlots - HEARTBEAT_MARGIN_SLOTS;
    if ((empty || moved) && since >= o.crankMinSlots) out.push({ kind: "crank", market: m.address });
    else if (heartbeat && since >= o.crankMinSlots) out.push({ kind: "crank", market: m.address });
  }

  // ---- listings (§3.8)
  if (o.listMarkets && s.markets.length < o.maxMarkets) {
    const listed = new Set(s.markets.map((m) => m.mint));
    let n = 0;
    const room = Math.min(o.maxListingsPerTick, o.maxMarkets - s.markets.length);
    for (const c of s.candidates) {
      if (n >= room) break;
      if (listed.has(c.mint)) continue;
      const ok = canList(
        { quoteIsWsol: c.quoteIsWsol, depth: c.depth, migratedAtSecs: c.migratedAtSecs, nowSecs: Number(s.nowSecs), volume1hLamports: c.volume1hLamports },
        p,
      );
      if (!ok.ok) continue;
      out.push({ kind: "list", mint: c.mint, pool: c.pool });
      n++;
    }
  }

  return out.sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
}
