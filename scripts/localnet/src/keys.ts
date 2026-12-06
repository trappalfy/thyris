import { generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createKeyPairSignerFromBytes, getAddressDecoder, getBase58Decoder, type Address, type KeyPairSigner } from "@solana/kit";
import { KEYS_DIR } from "./env";

/**
 * Throwaway localnet keypairs under .localnet/keys (gitignored, mode 600). Only public keys are ever
 * printed. The keeper's secret is handed to the keeper process through its environment, never logged.
 */

export const ROLES = ["authority", "treasury", "lp", "trader", "keeper", "whale"] as const;
export type Role = (typeof ROLES)[number];

export const keyPath = (role: Role) => path.join(KEYS_DIR, `${role}.json`);

/** Solana CLI keypair file format: JSON array of 64 bytes (32-byte seed + 32-byte public key). */
function newKeypairBytes(): Uint8Array {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const out = new Uint8Array(64);
  out.set(seed, 0);
  out.set(pub, 32);
  return out;
}

export function ensureKeys(): void {
  mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
  for (const role of ROLES) {
    const p = keyPath(role);
    if (existsSync(p)) continue;
    writeFileSync(p, JSON.stringify([...newKeypairBytes()]), { mode: 0o600 });
    chmodSync(p, 0o600);
  }
}

function readBytes(role: Role): Uint8Array {
  return new Uint8Array(JSON.parse(readFileSync(keyPath(role), "utf8")) as number[]);
}

export function pubkeyOf(role: Role): Address {
  return getAddressDecoder().decode(readBytes(role).subarray(32)) as Address;
}

export async function signerOf(role: Role): Promise<KeyPairSigner> {
  return createKeyPairSignerFromBytes(readBytes(role));
}

/** base58 64-byte secret, the format KEEPER_KEYPAIR expects. For the child process env only. */
export function keeperSecretBase58(): string {
  return getBase58Decoder().decode(readBytes("keeper"));
}
