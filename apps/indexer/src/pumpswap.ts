/**
 * PumpSwap decoding and validation. Every offset and rule here comes from docs/phase0/pumpswap.md
 * (verified byte-exact on live pools, 2026-12-06).
 */
import { address, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";
import { pumpswapReserves } from "@thyris/core";
import type { RawAccount } from "./rpc";
import { hex, readI128, readU16, readU32, readU64 } from "./util";

export const PUMPSWAP_PROGRAM = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
export const PUMP_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";

export const POOL_DISCRIMINATOR = "f19a6d0411b16dbc";
/** shortest Pool ever allocated (2025-04 layout) */
export const POOL_MIN_LEN = 211;
/** end of the current struct (`POOL_SIZE` in SDK 2.2.0) */
export const POOL_STRUCT_LEN = 287;
/** largest allocation seen (new pools); anything longer is an unknown layout */
export const POOL_MAX_KNOWN_LEN = 301;

const addrDecoder = getAddressDecoder();
const addrEncoder = getAddressEncoder();
const pk = (b: Uint8Array, off: number): string => addrDecoder.decode(b.subarray(off, off + 32));

export interface PoolAccount {
  poolBump: number;
  index: number;
  creator: string;
  baseMint: string;
  quoteMint: string;
  lpMint: string;
  baseVault: string;
  quoteVault: string;
  lpSupply: bigint;
  coinCreator: string;
  isMayhemMode: boolean;
  isCashbackCoin: boolean;
  /** signed i128; 0 if the account predates the field */
  virtualQuoteReserves: bigint;
  creatorFeeBps: bigint;
  canEditCreatorFee: boolean;
  isHolderReward: boolean;
  protocolFees: bigint;
  creatorFees: bigint;
  dataLen: number;
  /** longer than any known allocation, or non-zero bytes past the known struct: treat as ReduceOnly */
  layoutUnclear: boolean;
}

export class DecodeError extends Error {}

/**
 * Decode a Pool account. Short accounts are valid: missing trailing fields read as 0/false
 * (the program does the same, SDK `padTrailing`).
 */
export function decodePool(data: Uint8Array): PoolAccount {
  if (data.length < POOL_MIN_LEN) throw new DecodeError(`pool too short (${data.length})`);
  if (hex(data.subarray(0, 8)) !== POOL_DISCRIMINATOR) throw new DecodeError("pool discriminator mismatch");
  const has = (end: number) => data.length >= end;
  const zeroPk = SYSTEM_PROGRAM;
  let tailNonZero = false;
  for (let i = POOL_STRUCT_LEN; i < data.length; i++) {
    if (data[i] !== 0) {
      tailNonZero = true;
      break;
    }
  }
  return {
    poolBump: data[8]!,
    index: readU16(data, 9),
    creator: pk(data, 11),
    baseMint: pk(data, 43),
    quoteMint: pk(data, 75),
    lpMint: pk(data, 107),
    baseVault: pk(data, 139),
    quoteVault: pk(data, 171),
    lpSupply: readU64(data, 203),
    coinCreator: has(243) ? pk(data, 211) : zeroPk,
    isMayhemMode: has(244) ? data[243] !== 0 : false,
    isCashbackCoin: has(245) ? data[244] !== 0 : false,
    virtualQuoteReserves: has(261) ? readI128(data, 245) : 0n,
    creatorFeeBps: has(270) ? readU64(data, 261) : 0n,
    canEditCreatorFee: has(270) ? data[269] !== 0 : false,
    isHolderReward: has(271) ? data[270] !== 0 : false,
    protocolFees: has(287) ? readU64(data, 271) : 0n,
    creatorFees: has(287) ? readU64(data, 279) : 0n,
    dataLen: data.length,
    layoutUnclear: data.length > POOL_MAX_KNOWN_LEN || tailNonZero,
  };
}

export interface TokenAccount {
  mint: string;
  owner: string;
  amount: bigint;
  /** 0 uninitialized, 1 initialized, 2 frozen */
  state: number;
}

/** SPL Token and Token-2022 share the base layout: mint 0..32, owner 32..64, amount 64..72, state 108. */
export function decodeTokenAccount(data: Uint8Array): TokenAccount {
  if (data.length < 165) throw new DecodeError(`token account too short (${data.length})`);
  return { mint: pk(data, 0), owner: pk(data, 32), amount: readU64(data, 64), state: data[108]! };
}

export interface TokenMetadataExt {
  name: string;
  symbol: string;
  uri: string;
}

export interface MintInfo {
  program: string;
  supply: bigint;
  decimals: number;
  isInitialized: boolean;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  /** Token-2022 extension type ids present on the mint */
  extensions: number[];
  metadata: TokenMetadataExt | null;
}

/** Token-2022 ExtensionType ids (spl-token-2022 `ExtensionType`). */
export const EXT = {
  TransferFeeConfig: 1,
  MintCloseAuthority: 3,
  ConfidentialTransferMint: 4,
  DefaultAccountState: 6,
  NonTransferable: 9,
  InterestBearingConfig: 10,
  PermanentDelegate: 12,
  TransferHook: 14,
  MetadataPointer: 18,
  TokenMetadata: 19,
  ScaledUiAmount: 25,
  Pausable: 26,
} as const;

/**
 * Mint extensions that make a token unsafe to list. TransferFee and TransferHook are required by
 * pumpswap.md; the others let a third party freeze, seize, pause or rescale balances, which would
 * break the oracle or trap pool liquidity, so they are rejected too.
 */
export const BLOCKED_MINT_EXTENSIONS: ReadonlyMap<number, string> = new Map([
  [EXT.TransferFeeConfig, "TransferFee"],
  [EXT.TransferHook, "TransferHook"],
  [EXT.NonTransferable, "NonTransferable"],
  [EXT.PermanentDelegate, "PermanentDelegate"],
  [EXT.Pausable, "Pausable"],
  [EXT.ScaledUiAmount, "ScaledUiAmount"],
  [EXT.InterestBearingConfig, "InterestBearing"],
  [EXT.DefaultAccountState, "DefaultAccountState"],
]);

function readCOptionPubkey(b: Uint8Array, off: number): string | null {
  return readU32(b, off) === 1 ? pk(b, off + 4) : null;
}

function readBorshString(b: Uint8Array, off: number, end: number): { v: string; next: number } {
  if (off + 4 > end) throw new DecodeError("string header out of bounds");
  const len = readU32(b, off);
  if (off + 4 + len > end || len > 10_000) throw new DecodeError("string out of bounds");
  return { v: Buffer.from(b.subarray(off + 4, off + 4 + len)).toString("utf8"), next: off + 4 + len };
}

/** Mint (SPL Token or Token-2022). Token-2022 extensions are parsed from the TLV area after byte 166. */
export function decodeMint(data: Uint8Array, program: string): MintInfo {
  if (data.length < 82) throw new DecodeError(`mint too short (${data.length})`);
  const info: MintInfo = {
    program,
    mintAuthority: readCOptionPubkey(data, 0),
    supply: readU64(data, 36),
    decimals: data[44]!,
    isInitialized: data[45] === 1,
    freezeAuthority: readCOptionPubkey(data, 46),
    extensions: [],
    metadata: null,
  };
  if (program === TOKEN_2022_PROGRAM && data.length > 82) {
    if (data.length < 166) throw new DecodeError("token-2022 mint with truncated extension area");
    if (data[165] !== 1) throw new DecodeError("token-2022 account type is not Mint");
    let off = 166;
    while (off + 4 <= data.length) {
      const type = readU16(data, off);
      const len = readU16(data, off + 2);
      if (type === 0 && len === 0) break;
      const start = off + 4;
      const end = start + len;
      if (end > data.length) throw new DecodeError("extension out of bounds");
      info.extensions.push(type);
      if (type === EXT.TokenMetadata) {
        try {
          // update_authority(32) mint(32) name symbol uri additional_metadata
          let p = start + 64;
          const name = readBorshString(data, p, end);
          p = name.next;
          const symbol = readBorshString(data, p, end);
          p = symbol.next;
          const uri = readBorshString(data, p, end);
          info.metadata = { name: name.v, symbol: symbol.v, uri: uri.v };
        } catch {
          info.metadata = null;
        }
      }
      off = end;
    }
  }
  return info;
}

// ---------------------------------------------------------------- canonical pool

const pdaCache = new Map<string, string>();

/**
 * Canonical pump migration pool: PDA(["pool", u16_le(0), pool_authority, base_mint, quote_mint], pAMM)
 * where pool_authority = PDA(["pool-authority", base_mint], pump).
 */
export async function canonicalPoolAddress(baseMint: string, quoteMint: string = WSOL_MINT): Promise<string> {
  const key = `${baseMint}:${quoteMint}`;
  const hit = pdaCache.get(key);
  if (hit) return hit;
  const [authority] = await getProgramDerivedAddress({
    programAddress: address(PUMP_PROGRAM),
    seeds: ["pool-authority", addrEncoder.encode(address(baseMint))],
  });
  const [pool] = await getProgramDerivedAddress({
    programAddress: address(PUMPSWAP_PROGRAM),
    seeds: [
      "pool",
      new Uint8Array([0, 0]),
      addrEncoder.encode(authority),
      addrEncoder.encode(address(baseMint)),
      addrEncoder.encode(address(quoteMint)),
    ],
  });
  if (pdaCache.size > 50_000) pdaCache.clear();
  pdaCache.set(key, pool);
  return pool;
}

export async function poolAuthority(baseMint: string): Promise<string> {
  const [authority] = await getProgramDerivedAddress({
    programAddress: address(PUMP_PROGRAM),
    seeds: ["pool-authority", addrEncoder.encode(address(baseMint))],
  });
  return authority;
}

// ---------------------------------------------------------------- validation

export interface Reserves {
  baseAmount: bigint;
  quoteAmount: bigint;
  /** Q_eff = quote_vault + vqr: price and impact */
  qEff: bigint;
  /** Q_real = quote_vault - protocol_fees - creator_fees: tiers, limits, status */
  depth: bigint;
  /** lamports per raw base unit * 1e18 */
  priceX18: bigint;
}

export type ValidationOk = {
  ok: true;
  pool: PoolAccount;
  base: TokenAccount;
  quote: TokenAccount;
  mint: MintInfo | null;
  reserves: Reserves;
  /** ok, but the layout is newer than we know: market goes ReduceOnly */
  layoutUnclear: boolean;
};
/**
 * `unclear`: the account is still PumpSwap's but its layout is not understood (unknown discriminator
 * or size, or an unclear layout whose fields no longer match). thyris-perps treats that as ReduceOnly,
 * not as a pool that is gone (I1), so the hot path must not count it toward Settling.
 */
export type ValidationFail = { ok: false; reason: string; permanent: boolean; unclear?: boolean };
export type ValidationResult = ValidationOk | ValidationFail;

export interface ValidationInput {
  poolAddress: string;
  pool: RawAccount | null;
  baseVault: RawAccount | null;
  quoteVault: RawAccount | null;
  /** mint account; required at discovery (extension checks), optional on the hot path */
  mint?: RawAccount | null;
  /** canonical PDA for the pool's base mint (from `canonicalPoolAddress`); skip only on the hot path */
  canonicalAddress?: string;
  /** addresses recorded when the market was added */
  expected?: { baseMint: string; baseVault: string; quoteVault: string };
  programId?: string;
}

const fail = (reason: string, permanent = true): ValidationFail => ({ ok: false, reason, permanent });

/** All checks from pumpswap.md "What this changes" #3 and #4. Pure, no I/O. */
export function validatePool(i: ValidationInput): ValidationResult {
  const programId = i.programId ?? PUMPSWAP_PROGRAM;
  if (!i.pool) return fail("poolNotFound", false);
  if (i.pool.owner !== programId) return fail("poolWrongOwner");
  let pool: PoolAccount;
  try {
    pool = decodePool(i.pool.data);
  } catch (e) {
    return { ...fail(e instanceof DecodeError && e.message.includes("short") ? "poolTooShort" : "poolDiscriminator"), unclear: true };
  }
  const r = validateDecoded(i, pool);
  return !r.ok && pool.layoutUnclear ? { ...r, unclear: true } : r;
}

function validateDecoded(i: ValidationInput, pool: PoolAccount): ValidationResult {
  if (pool.quoteMint !== WSOL_MINT) return fail("quoteNotWsol");
  if (pool.isMayhemMode) return fail("mayhem");
  if (pool.index !== 0) return fail("notCanonical");
  if (i.canonicalAddress !== undefined && i.canonicalAddress !== i.poolAddress) return fail("notCanonical");
  if (i.expected) {
    if (pool.baseMint !== i.expected.baseMint) return fail("baseMintChanged");
    if (pool.baseVault !== i.expected.baseVault || pool.quoteVault !== i.expected.quoteVault) return fail("vaultChanged");
  }
  if (!i.baseVault || !i.quoteVault) return fail("vaultNotFound", false);
  const tokenPrograms = [TOKEN_PROGRAM, TOKEN_2022_PROGRAM];
  if (!tokenPrograms.includes(i.baseVault.owner) || !tokenPrograms.includes(i.quoteVault.owner)) return fail("vaultOwner");
  if (i.quoteVault.owner !== TOKEN_PROGRAM) return fail("quoteVaultOwner");
  let base: TokenAccount;
  let quote: TokenAccount;
  try {
    base = decodeTokenAccount(i.baseVault.data);
    quote = decodeTokenAccount(i.quoteVault.data);
  } catch {
    return fail("vaultDecode");
  }
  if (base.mint !== pool.baseMint || quote.mint !== pool.quoteMint) return fail("vaultMint");
  if (base.owner !== i.poolAddress || quote.owner !== i.poolAddress) return fail("vaultAuthority");
  if (base.state !== 1 || quote.state !== 1) return fail("vaultFrozen", false);

  let mint: MintInfo | null = null;
  if (i.mint !== undefined) {
    if (!i.mint) return fail("mintNotFound", false);
    if (!tokenPrograms.includes(i.mint.owner)) return fail("mintOwner");
    if (i.mint.owner !== i.baseVault.owner) return fail("mintProgramMismatch");
    try {
      mint = decodeMint(i.mint.data, i.mint.owner);
    } catch {
      return fail("mintDecode");
    }
    if (!mint.isInitialized) return fail("mintUninitialized");
    for (const ext of mint.extensions) {
      const name = BLOCKED_MINT_EXTENSIONS.get(ext);
      if (name) return fail(`mintExtension:${name}`);
    }
  }

  if (base.amount === 0n) return fail("emptyBaseVault", false);
  let r: { qEff: bigint; depth: bigint; priceX18: bigint };
  try {
    r = pumpswapReserves({
      quoteVault: quote.amount,
      baseVault: base.amount,
      virtualQuoteReserves: pool.virtualQuoteReserves,
      protocolFees: pool.protocolFees,
      creatorFees: pool.creatorFees,
    });
  } catch {
    return fail("reserves", false);
  }
  if (r.priceX18 === 0n) return fail("zeroPrice", false);
  return {
    ok: true,
    pool,
    base,
    quote,
    mint,
    reserves: { baseAmount: base.amount, quoteAmount: quote.amount, ...r },
    layoutUnclear: pool.layoutUnclear,
  };
}
