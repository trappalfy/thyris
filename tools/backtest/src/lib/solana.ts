/**
 * Minimal read-only Solana helpers with node built-ins only: base58, PDA derivation,
 * getMultipleAccounts, and the PumpSwap Pool decoder (docs/phase0/pumpswap.md §3–§4, §7).
 * Never signs or sends anything.
 */
import { createHash } from "node:crypto";

export const RPC_URL = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
export const PUMPSWAP = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
export const PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
export const WSOL = "So11111111111111111111111111111111111111112";
export const POOL_DISC = "f19a6d0411b16dbc";

// ------------------------------------------------------------------ base58

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ALPHA_MAP = new Map([...ALPHABET].map((c, i) => [c, BigInt(i)]));

export function b58decode(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const v = ALPHA_MAP.get(c);
    if (v === undefined) throw new Error(`bad base58 char ${c}`);
    n = n * 58n + v;
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.push(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== "1") break;
    bytes.push(0);
  }
  return Uint8Array.from(bytes.reverse());
}

export function b58encode(b: Uint8Array): string {
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const x of b) {
    if (x !== 0) break;
    out = "1" + out;
  }
  return out;
}

export function pubkeyBytes(s: string): Uint8Array {
  const b = b58decode(s);
  if (b.length === 32) return b;
  const out = new Uint8Array(32);
  out.set(b, 32 - b.length);
  return out;
}

// ------------------------------------------------------------------ PDA (ed25519 on-curve check)

const P = (1n << 255n) - 19n;
function modp(a: bigint): bigint {
  const r = a % P;
  return r >= 0n ? r : r + P;
}
function powmod(b: bigint, e: bigint): bigint {
  let r = 1n;
  b = modp(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}
const D = modp(-121665n * powmod(121666n, P - 2n));

/** true if the 32 bytes decode to a point on the ed25519 curve (then it cannot be a PDA) */
export function isOnCurve(bytes: Uint8Array): boolean {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i]! & 0x7f : bytes[i]!);
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const u = modp(y2 - 1n);
  const v = modp(D * y2 + 1n);
  const w = (u * powmod(v, P - 2n)) % P;
  if (w === 0n) return true;
  return powmod(w, (P - 1n) / 2n) === 1n;
}

export function findProgramAddress(seeds: Uint8Array[], programId: string): [string, number] {
  const prog = pubkeyBytes(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash("sha256");
    for (const s of seeds) h.update(s);
    h.update(Uint8Array.of(bump));
    h.update(prog);
    h.update(Buffer.from("ProgramDerivedAddress"));
    const d = new Uint8Array(h.digest());
    if (!isOnCurve(d)) return [b58encode(d), bump];
  }
  throw new Error("no PDA");
}

/** canonical pool authority = PDA(["pool-authority", base_mint], pump) */
export function poolAuthority(baseMint: string): string {
  return findProgramAddress([Buffer.from("pool-authority"), pubkeyBytes(baseMint)], PUMP)[0];
}

/** canonical pool = PDA(["pool", u16le(0), pool_authority, base_mint, quote_mint], pAMM) */
export function canonicalPool(baseMint: string, quoteMint = WSOL): string {
  const auth = poolAuthority(baseMint);
  return findProgramAddress(
    [Buffer.from("pool"), Uint8Array.of(0, 0), pubkeyBytes(auth), pubkeyBytes(baseMint), pubkeyBytes(quoteMint)],
    PUMPSWAP,
  )[0];
}

// ------------------------------------------------------------------ RPC

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface AccountInfo {
  owner: string;
  lamports: number;
  data: Buffer;
}

let lastRpc = 0;
async function rpc<T>(method: string, params: unknown[]): Promise<{ result: T; slot?: number }> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const wait = lastRpc + 1200 - Date.now(); // gentle: <= ~1 call/s
    if (wait > 0) await sleep(wait);
    lastRpc = Date.now();
    try {
      const res = await fetch(RPC_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (res.status === 429 || res.status >= 500) {
        await sleep(5000 * (attempt + 1));
        continue;
      }
      const j = (await res.json()) as { result?: T; error?: { message: string } };
      if (j.error) throw new Error(`${method}: ${j.error.message}`);
      return { result: j.result as T };
    } catch (e) {
      if (attempt === 5) throw e;
      await sleep(3000 * (attempt + 1));
    }
  }
  throw new Error(`${method}: retries exhausted`);
}

/** getMultipleAccounts in chunks of 100. Returns slot of each chunk with the data. */
export async function getMultipleAccounts(keys: string[]): Promise<{ slot: number; accounts: (AccountInfo | null)[] }> {
  const out: (AccountInfo | null)[] = [];
  let slot = 0;
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100);
    const { result } = await rpc<{
      context: { slot: number };
      value: ({ owner: string; lamports: number; data: [string, string] } | null)[];
    }>("getMultipleAccounts", [chunk, { encoding: "base64", commitment: "confirmed" }]);
    slot = result.context.slot;
    for (const v of result.value) out.push(v ? { owner: v.owner, lamports: v.lamports, data: Buffer.from(v.data[0], "base64") } : null);
  }
  return { slot, accounts: out };
}

// ------------------------------------------------------------------ PumpSwap Pool decode

export interface PoolAccount {
  index: number;
  creator: string;
  baseMint: string;
  quoteMint: string;
  baseVault: string;
  quoteVault: string;
  coinCreator: string | null;
  isMayhem: boolean;
  /** signed i128, lamports; 0 if account shorter than 261 */
  vqr: bigint;
  protocolFees: bigint;
  creatorFees: bigint;
  len: number;
}

const pk = (d: Buffer, off: number) => b58encode(d.subarray(off, off + 32));

function readI128LE(d: Buffer, off: number): bigint {
  const lo = d.readBigUInt64LE(off);
  const hi = d.readBigInt64LE(off + 8);
  return (hi << 64n) + lo;
}

export function decodePool(d: Buffer): PoolAccount | null {
  if (d.length < 211) return null;
  if (d.subarray(0, 8).toString("hex") !== POOL_DISC) return null;
  return {
    index: d.readUInt16LE(9),
    creator: pk(d, 11),
    baseMint: pk(d, 43),
    quoteMint: pk(d, 75),
    baseVault: pk(d, 139),
    quoteVault: pk(d, 171),
    coinCreator: d.length >= 243 ? pk(d, 211) : null,
    isMayhem: d.length >= 244 ? d[243] === 1 : false,
    vqr: d.length >= 261 ? readI128LE(d, 245) : 0n,
    protocolFees: d.length >= 287 ? d.readBigUInt64LE(271) : 0n,
    creatorFees: d.length >= 287 ? d.readBigUInt64LE(279) : 0n,
    len: d.length,
  };
}

/** SPL Token / Token-2022 account amount (offset 64) */
export const tokenAmount = (d: Buffer): bigint => d.readBigUInt64LE(64);
/** SPL Token / Token-2022 mint decimals (offset 44) */
export const mintDecimals = (d: Buffer): number => d[44]!;
