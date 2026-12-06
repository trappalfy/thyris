import type { HistoryPoint, MarketStatus, PositionState, PriceSample, ProtocolParams, Side, TriggerKind } from "@thyris/core";

/**
 * What the keeper needs to know about thyris-perps state. The chain adapter (src/chain.ts) fills it
 * from decoded accounts; the planner (src/plan.ts) only reads it. Integers as on chain.
 */

export interface KMarket {
  address: string;
  mint: string;
  status: MarketStatus;
  adminReduceOnly: boolean;
  lMax: bigint;
  /** PriceBuffer samples, any order (planner rebuilds the ring) */
  samples: PriceSample[];
  /** coarse history ring used by the Settling checks */
  history: HistoryPoint[];
  /** PumpSwap pool still owned by PumpSwap, same vaults, WSOL quote */
  poolValid: boolean;
  /** crank_price would accept the pool (valid and a known layout); undefined = same as poolValid */
  crankable?: boolean;
  /** last slot the PumpSwap pool reserves were seen to change (swap), 0 if unknown */
  poolChangedSlot: bigint;
  /** live pool spot (what fulfill / auto_close read); undefined when the pool is unreadable */
  spotX18?: bigint;
  oiLong: bigint;
  oiShort: bigint;
}

export type RequestKind = "open" | "close" | "increase" | "decrease";

/** A market request waiting for `fulfill` (MIN_DELAY..TTL slots after creation). */
export interface KRequest {
  address: string;
  market: string;
  kind: RequestKind;
  side: Side;
  createdSlot: bigint;
}

/**
 * A trigger: a limit open (request) or a TP/SL on a position. No TTL. Fires per `triggerFill`:
 * limit opens and take profits when the worse of spot and TWAP reaches the level, stop losses on TWAP.
 */
export interface KTrigger {
  address: string;
  market: string;
  kind: TriggerKind;
  side: Side;
  levelX18: bigint;
  /** the position a TP/SL closes; undefined for limit opens */
  position?: string;
  /** TP/SL: slot they were set; auto_close acts only in a later slot */
  setSlot?: bigint;
}

export interface KPosition {
  address: string;
  market: string;
  state: PositionState;
  /** market L_max stored on the position at open / last increase; the program's maintenance margin uses it */
  lMax?: bigint;
}

export interface KPool {
  /** SOL held for LPs, lamports */
  equity: bigint;
  /** sum of open entry notionals, lamports */
  locked: bigint;
  borrowIndexX18: bigint;
  /** unix seconds of the last index accrual */
  lastAccrualSecs: bigint;
  pauseOpens: boolean;
  pauseAll: boolean;
}

/** Listing candidate from the indexer (trending tab), §3.8. */
export interface KCandidate {
  mint: string;
  pool: string;
  quoteIsWsol: boolean;
  depth: bigint;
  migratedAtSecs: number;
  volume1hLamports: bigint;
}

export interface Snapshot {
  slot: bigint;
  /** unix seconds (cluster clock) */
  nowSecs: bigint;
  pool: KPool;
  markets: KMarket[];
  requests: KRequest[];
  triggers: KTrigger[];
  positions: KPosition[];
  candidates: KCandidate[];
  keeperBalance: bigint | null;
  /** protocol params as stored on chain (Config.params); the keeper falls back to its env params */
  params?: ProtocolParams;
}

export type ActionKind =
  | "liquidate"
  | "settle"
  | "updateStatus"
  | "fulfill"
  | "trigger"
  | "profitCap"
  | "cancelExpired"
  | "crank"
  | "list";

export type Action =
  | { kind: "liquidate"; market: string; position: string; estBadDebt: bigint; estReward: bigint }
  | { kind: "settle"; market: string; position: string }
  | { kind: "updateStatus"; market: string; from: MarketStatus; to: MarketStatus; reason: string }
  | { kind: "fulfill"; market: string; request: string; withCrank: boolean }
  | { kind: "trigger"; market: string; trigger: string; triggerKind: TriggerKind; position?: string; withCrank: boolean }
  | { kind: "profitCap"; market: string; position: string }
  | { kind: "cancelExpired"; market: string; request: string }
  | { kind: "crank"; market: string }
  | { kind: "list"; mint: string; pool: string };

/** Stable id for in-flight dedupe: one action per target at a time. */
/**
 * Slots to wait before retrying an action whose last `failures` attempts failed: the first retry is immediate,
 * then 2, 4, 8 slots. Risk-reducing actions (liquidations, TP/SL, profit cap, Settling closes) wait at most 2
 * slots, so a stuck request cannot crowd them out of the RPC budget and they never wait long.
 */
export function retryHoldSlots(kind: Action["kind"], failures: number): bigint {
  if (failures <= 1) return 0n;
  const cap = kind === "liquidate" || kind === "trigger" || kind === "profitCap" || kind === "settle" ? 2 : 8;
  return BigInt(Math.min(cap, 2 ** (failures - 1)));
}

export function actionKey(a: Action): string {
  switch (a.kind) {
    case "liquidate":
    case "settle":
    case "profitCap":
      return `pos:${a.position}`;
    case "fulfill":
    case "cancelExpired":
      return `req:${a.request}`;
    case "trigger":
      return `trg:${a.trigger}`;
    case "updateStatus":
      return `status:${a.market}`;
    case "crank":
      return `crank:${a.market}`;
    case "list":
      return `list:${a.mint}`;
  }
}
