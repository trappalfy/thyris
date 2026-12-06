/**
 * PumpSwap swap events from transaction logs (docs/phase0/pumpswap.md §6).
 * Offsets are relative to the event payload with the 8-byte event discriminator at 0
 * (the `Program data:` log carries the payload without the 8-byte emit_cpi tag).
 */
import { getAddressDecoder } from "@solana/kit";
import { PUMPSWAP_PROGRAM, SYSTEM_PROGRAM } from "./pumpswap";
import { hex, readI64, readU64 } from "./util";

export const BUY_EVENT_DISC = "67f4521f2cf57777";
export const SELL_EVENT_DISC = "3e2f370aa503dc2a";
export const BOOST_BUY_AND_BURN_EVENT_DISC = "3f451c16305cc2b9";
export const CREATE_POOL_EVENT_DISC = "b1310cd2a076a774";

/** fixed part of BuyEvent before the variable-length `ix_name` (u32 len at 401) */
const BUY_MIN_LEN = 405;
/** SellEvent is fixed-size: 449 B (457 B as CPI data) */
const SELL_MIN_LEN = 441;

const addr = getAddressDecoder();
const pk = (b: Uint8Array, off: number) => addr.decode(b.subarray(off, off + 32));

export interface SwapEvent {
  kind: "buy" | "sell";
  /** unix seconds from the event */
  timestamp: number;
  /** raw base units bought or sold */
  baseAmount: bigint;
  /**
   * SOL that changed hands, lamports. Buy: curve input incl. LP fee + protocol fee + creator fee
   * (= the user's total spend for exact-quote-in buys). Sell: gross curve output (`quote_amount_out`).
   */
  quoteVolume: bigint;
  /** pre-trade raw reserves */
  poolBaseReserves: bigint;
  poolQuoteReserves: bigint;
  lpFeeBps: bigint;
  protocolFeeBps: bigint;
  coinCreatorFeeBps: bigint;
  pool: string;
  user: string;
  userBaseTokenAccount: string;
  /** protocol-driven boost buy-and-burn: excluded from organic volume and trade counts */
  boost: boolean;
}

/** Decode a BuyEvent / SellEvent payload. Returns null for any other event or a malformed payload. */
export function decodeSwapEvent(b: Uint8Array): SwapEvent | null {
  if (b.length < 8) return null;
  const disc = hex(b.subarray(0, 8));
  if (disc === BUY_EVENT_DISC) {
    if (b.length < BUY_MIN_LEN) return null;
    const lpFeeBps = readU64(b, 72);
    const lpFee = readU64(b, 80);
    const protocolFeeBps = readU64(b, 88);
    const protocolFee = readU64(b, 96);
    const inWithLpFee = readU64(b, 104);
    const coinCreatorFeeBps = readU64(b, 344);
    const coinCreatorFee = readU64(b, 352);
    void lpFee;
    const userBaseTokenAccount = pk(b, 184);
    return {
      kind: "buy",
      timestamp: Number(readI64(b, 8)),
      baseAmount: readU64(b, 16),
      quoteVolume: inWithLpFee + protocolFee + coinCreatorFee,
      poolBaseReserves: readU64(b, 48),
      poolQuoteReserves: readU64(b, 56),
      lpFeeBps,
      protocolFeeBps,
      coinCreatorFeeBps,
      pool: pk(b, 120),
      user: pk(b, 152),
      userBaseTokenAccount,
      boost: lpFeeBps === 0n && protocolFeeBps === 0n && coinCreatorFeeBps === 0n && userBaseTokenAccount === SYSTEM_PROGRAM,
    };
  }
  if (disc === SELL_EVENT_DISC) {
    if (b.length < SELL_MIN_LEN) return null;
    return {
      kind: "sell",
      timestamp: Number(readI64(b, 8)),
      baseAmount: readU64(b, 16),
      quoteVolume: readU64(b, 64),
      poolBaseReserves: readU64(b, 48),
      poolQuoteReserves: readU64(b, 56),
      lpFeeBps: readU64(b, 72),
      protocolFeeBps: readU64(b, 88),
      coinCreatorFeeBps: readU64(b, 344),
      pool: pk(b, 120),
      user: pk(b, 152),
      userBaseTokenAccount: pk(b, 184),
      boost: false,
    };
  }
  return null;
}

const INVOKE_RE = /^Program (\w{32,44}) invoke \[\d+\]$/;
const EXIT_RE = /^Program (\w{32,44}) (success|failed)/;
const DATA_PREFIX = "Program data: ";

/**
 * Extract swap events from a transaction's log lines. Only `Program data:` lines emitted while
 * PumpSwap is the executing program count, so another program cannot fake volume by logging
 * look-alike bytes. A transaction that contains a BoostBuyAndBurnEvent marks its buys as boost.
 */
export function swapsFromLogs(logs: readonly string[], programId: string = PUMPSWAP_PROGRAM): SwapEvent[] {
  const stack: string[] = [];
  const out: SwapEvent[] = [];
  let boostTx = false;
  for (const line of logs) {
    const inv = INVOKE_RE.exec(line);
    if (inv) {
      stack.push(inv[1]!);
      continue;
    }
    if (EXIT_RE.test(line)) {
      stack.pop();
      continue;
    }
    if (line === "Program log: Instruction: BoostBuyAndBurn" && stack[stack.length - 1] === programId) {
      boostTx = true;
      continue;
    }
    if (!line.startsWith(DATA_PREFIX) || stack[stack.length - 1] !== programId) continue;
    let bytes: Buffer;
    try {
      bytes = Buffer.from(line.slice(DATA_PREFIX.length), "base64");
    } catch {
      continue;
    }
    if (bytes.length >= 8 && hex(bytes.subarray(0, 8)) === BOOST_BUY_AND_BURN_EVENT_DISC) {
      boostTx = true;
      continue;
    }
    const ev = decodeSwapEvent(bytes);
    if (ev) out.push(ev);
  }
  if (boostTx) for (const ev of out) if (ev.kind === "buy") ev.boost = true;
  return out;
}
