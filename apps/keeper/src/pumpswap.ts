import { getAddressDecoder } from "@solana/kit";
import { pumpswapReserves } from "@thyris/core";

/**
 * Read-only PumpSwap decoding for the keeper. Same offsets and rules as the program
 * (programs/thyris-perps/src/pumpswap.rs, docs/phase0/pumpswap.md): the keeper predicts what
 * `crank_price` / `update_market_status` will see, the program re-checks everything.
 */

export const PUMPSWAP_PROGRAM = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

const POOL_DISC = [0xf1, 0x9a, 0x6d, 0x04, 0x11, 0xb1, 0x6d, 0xbc];
const POOL_MIN_LEN = 211;
const POOL_KNOWN_LEN = 287;
const POOL_MAX_LEN = 301;
const OFF_BASE_MINT = 43;
const OFF_QUOTE_MINT = 75;
const OFF_BASE_VAULT = 139;
const OFF_QUOTE_VAULT = 171;
const OFF_MAYHEM = 243;
const OFF_VQR = 245;
const OFF_PROTOCOL_FEES = 271;
const OFF_CREATOR_FEES = 279;
const TOKEN_ACCOUNT_LEN = 165;
const ACCOUNT_TYPE_ACCOUNT = 2;

/** Raw account as the RPC returns it (base64 decoded). */
export interface RawAccount {
  owner: string;
  lamports: bigint;
  data: Uint8Array;
}

export interface PoolView {
  baseMint: string;
  quoteMint: string;
  baseVault: string;
  quoteVault: string;
  isMayhem: boolean;
  virtualQuoteReserves: bigint;
  protocolFees: bigint;
  creatorFees: bigint;
  /** false when longer than any known layout or with non-zero bytes past the known struct */
  layoutClear: boolean;
}

const addrDec = getAddressDecoder();
const pk = (d: Uint8Array, off: number) => addrDec.decode(d.subarray(off, off + 32)) as string;
const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const u64At = (d: Uint8Array, off: number) => (d.length < off + 8 ? 0n : view(d).getBigUint64(off, true));
function i128At(d: Uint8Array, off: number): bigint {
  const lo = view(d).getBigUint64(off, true);
  const hi = view(d).getBigInt64(off + 8, true);
  return (hi << 64n) | lo;
}

/** `parse_pool`: owner, discriminator and minimum length; short layouts read missing fields as 0. */
export function parsePool(acc: RawAccount | null): PoolView | null {
  if (!acc || acc.owner !== PUMPSWAP_PROGRAM) return null;
  const d = acc.data;
  if (d.length < POOL_MIN_LEN || POOL_DISC.some((b, i) => d[i] !== b)) return null;
  const tailZero = d.length <= POOL_KNOWN_LEN || d.subarray(POOL_KNOWN_LEN).every((b) => b === 0);
  const known = d.length >= POOL_KNOWN_LEN;
  return {
    baseMint: pk(d, OFF_BASE_MINT),
    quoteMint: pk(d, OFF_QUOTE_MINT),
    baseVault: pk(d, OFF_BASE_VAULT),
    quoteVault: pk(d, OFF_QUOTE_VAULT),
    isMayhem: d.length > OFF_MAYHEM && d[OFF_MAYHEM] !== 0,
    virtualQuoteReserves: d.length >= OFF_VQR + 16 ? i128At(d, OFF_VQR) : 0n,
    protocolFees: known ? u64At(d, OFF_PROTOCOL_FEES) : 0n,
    creatorFees: known ? u64At(d, OFF_CREATOR_FEES) : 0n,
    layoutClear: d.length <= POOL_MAX_LEN && tailZero,
  };
}

/** `vault_amount`: token program, account type, mint, owner (the pool) and state (initialized). */
export function vaultAmount(acc: RawAccount | null, mint: string, pool: string, tokenProgram: string): bigint | null {
  if (!acc || acc.owner !== tokenProgram) return null;
  const d = acc.data;
  if (d.length < TOKEN_ACCOUNT_LEN) return null;
  if (d.length > TOKEN_ACCOUNT_LEN && d[TOKEN_ACCOUNT_LEN] !== ACCOUNT_TYPE_ACCOUNT) return null;
  if (pk(d, 0) !== mint || pk(d, 32) !== pool || d[108] !== 1) return null;
  return u64At(d, 64);
}

export interface PoolRead {
  /** the pool still forms a valid market (update_market_status `pool_valid`) */
  valid: boolean;
  /** pool layout unknown: the program treats the market as admin ReduceOnly and refuses cranks */
  unclear: boolean;
  /** current spot reading, when valid and clear (what fulfill / auto_close read as live spot) */
  spot?: { priceX18: bigint; depth: bigint };
}

/**
 * What `update_market_status` / `crank_price` / `fulfill` would read for a market whose PumpSwap
 * accounts are `pool`, `baseVault`, `quoteVault` (the addresses stored in the Market at listing).
 * Same classification as the program: a pool no longer owned by PumpSwap is gone (Settling); a
 * PumpSwap account whose layout is not understood is unclear (ReduceOnly, no cranks, no live spot);
 * only a readable layout that shows changed mints, vaults or mayhem is invalid.
 */
export function readPool(
  m: { tokenMint: string; tokenProgram: string; pumpPool: string; baseVault: string; quoteVault: string },
  pool: RawAccount | null,
  baseVault: RawAccount | null,
  quoteVault: RawAccount | null,
): PoolRead {
  if (!pool || pool.owner !== PUMPSWAP_PROGRAM) return { valid: false, unclear: false };
  const v = parsePool(pool);
  if (!v || !v.layoutClear) return { valid: true, unclear: true };
  const same = v.baseMint === m.tokenMint && v.quoteMint === WSOL_MINT && v.baseVault === m.baseVault && v.quoteVault === m.quoteVault && !v.isMayhem;
  if (!same) return { valid: false, unclear: false };
  const base = vaultAmount(baseVault, m.tokenMint, m.pumpPool, m.tokenProgram);
  const quote = vaultAmount(quoteVault, WSOL_MINT, m.pumpPool, TOKEN_PROGRAM);
  if (base === null || quote === null) return { valid: false, unclear: false };
  try {
    const r = pumpswapReserves({ quoteVault: quote, baseVault: base, virtualQuoteReserves: v.virtualQuoteReserves, protocolFees: v.protocolFees, creatorFees: v.creatorFees });
    return { valid: true, unclear: false, spot: { priceX18: r.priceX18, depth: r.depth } };
  } catch {
    return { valid: false, unclear: false };
  }
}
