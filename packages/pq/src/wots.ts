/**
 * One-time target-sum Winternitz, byte-identical to `solana-winternitz` 0.3.0 (DKKW25 / hash-sig),
 * leaf index 0. Spec: docs/phase0/winternitz.md §4. Verified against winternitz-vector.json.
 *
 * Keys are derived per (vault, epoch) from a 32-byte secret, never from the ed25519 wallet.
 * Each key signs exactly one digest. The vault rotates to the next key with every valid signature.
 */
import { hkdf, expand } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { cat, equalBytes, te, u32le, u64le } from "./bytes";

export const CHAINS = 36;
export const W_MAX = 15;
export const TARGET_SUM = 297;
export const N = 23;
export const SALT_LEN = 21;
export const P_LEN = 18;
export const PK_LEN = 41;
export const SIG_LEN = 849;
export const MAX_TRIALS = 4096;

const INFO_EPOCH = te.encode("thyris/wots");
const INFO_KEY = te.encode("thyris/wots/v1/key");
const INFO_SALT = te.encode("thyris/wots/v1/salt");

/** 36 base-16 digits of the message, or undefined when they don't sum to the target. */
export function encode(salt: Uint8Array, P: Uint8Array, digest: Uint8Array): Uint8Array | undefined {
  const d = keccak_256(cat(salt, P, Uint8Array.of(2, 0, 0, 0, 0), digest));
  const x = new Uint8Array(CHAINS);
  let sum = 0;
  for (let i = 0; i < CHAINS; i++) {
    x[i] = (d[i >> 1]! >> ((i & 1) * 4)) & 15;
    sum += x[i]!;
  }
  return sum === TARGET_SUM ? x : undefined;
}

/** Walk chain `i` from position `from` to `to`. */
export function walk(P: Uint8Array, i: number, from: number, to: number, v: Uint8Array): Uint8Array {
  const buf = new Uint8Array(48);
  buf.set(P, 0); // [18] = 0x00 role (chain), [19..23) = u32be leaf 0
  buf[23] = i;
  buf.set(v.subarray(0, N), 25);
  for (let j = from; j < to; j++) {
    buf[24] = j + 1;
    buf.set(keccak_256(buf).subarray(0, N), 25);
  }
  return buf.slice(25);
}

export function leafHash(P: Uint8Array, ends: Uint8Array[]): Uint8Array {
  return keccak_256(cat(P, Uint8Array.of(1, 0, 0, 0, 0, 0), ...ends)).slice(0, N);
}

export function verify(pk: Uint8Array, digest: Uint8Array, sig: Uint8Array): boolean {
  if (pk.length !== PK_LEN || sig.length !== SIG_LEN || digest.length !== 32) return false;
  const P = pk.subarray(N);
  const x = encode(sig.subarray(0, SALT_LEN), P, digest);
  if (!x) return false;
  const ends = Array.from({ length: CHAINS }, (_, i) => walk(P, i, x[i]!, W_MAX, sig.subarray(SALT_LEN + i * N, SALT_LEN + (i + 1) * N)));
  return equalBytes(leafHash(P, ends), pk.subarray(0, N));
}

export interface EpochKey {
  vault: Uint8Array;
  epoch: bigint;
  /** HKDF PRK for this epoch; also seeds the deterministic salt */
  epochKey: Uint8Array;
  starts: Uint8Array;
  P: Uint8Array;
  /** leaf(23) ‖ P(18) */
  pk: Uint8Array;
}

export function deriveEpochKey(secret: Uint8Array, vault: Uint8Array, epoch: bigint): Uint8Array {
  if (secret.length !== 32) throw new Error("secret must be 32 bytes");
  if (vault.length !== 32) throw new Error("vault must be 32 bytes");
  return hkdf(sha256, secret, undefined, cat(INFO_EPOCH, vault, u64le(epoch)), 32);
}

export function deriveKey(secret: Uint8Array, vault: Uint8Array, epoch: bigint): EpochKey {
  const epochKey = deriveEpochKey(secret, vault, epoch);
  const okm = expand(sha256, epochKey, INFO_KEY, CHAINS * N + P_LEN);
  const starts = okm.slice(0, CHAINS * N);
  const P = okm.slice(CHAINS * N);
  const ends = Array.from({ length: CHAINS }, (_, i) => walk(P, i, 0, W_MAX, starts.subarray(i * N, (i + 1) * N)));
  return { vault, epoch, epochKey, starts, P, pk: cat(leafHash(P, ends), P) };
}

/** Public key only (for `next_pq_pubkey`). */
export const publicKey = (secret: Uint8Array, vault: Uint8Array, epoch: bigint) => deriveKey(secret, vault, epoch).pk;

/** Deterministic salt search: the same digest always gives the same signature. */
export function findSalt(key: EpochKey, digest: Uint8Array): { salt: Uint8Array; x: Uint8Array; counter: number } {
  for (let c = 0; c < MAX_TRIALS; c++) {
    const salt = expand(sha256, key.epochKey, cat(INFO_SALT, digest, u32le(c)), SALT_LEN);
    const x = encode(salt, key.P, digest);
    if (x) return { salt, x, counter: c };
  }
  throw new Error("salt search exhausted");
}

export function sign(key: EpochKey, digest: Uint8Array): Uint8Array {
  if (digest.length !== 32) throw new Error("digest must be 32 bytes");
  const { salt, x } = findSalt(key, digest);
  return cat(salt, ...Array.from({ length: CHAINS }, (_, i) => walk(key.P, i, 0, x[i]!, key.starts.subarray(i * N, (i + 1) * N))));
}
