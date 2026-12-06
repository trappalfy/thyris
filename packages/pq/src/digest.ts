/**
 * Messages signed with the vault key (docs/phase0/winternitz.md §4.5). Each action has its own tag,
 * and every message binds the program, the cluster, the vault and its current epoch, so a signature
 * can't be replayed across actions, vaults, epochs or deployments. `thyris-vault` builds the same bytes.
 */
import { keccak_256 } from "@noble/hashes/sha3.js";
import { cat, te, u64le } from "./bytes";
import { PK_LEN } from "./wots";

export const TAG_WITHDRAW = "thyris/wots/v1/withdraw";
export const TAG_CLOSE = "thyris/wots/v1/close";
export const TAG_RECOVERY_CANCEL = "thyris/wots/v1/recovery_cancel";

/** Per-cluster constant baked into the program build: keccak("thyris/cluster/" ‖ name). */
export function clusterId(name: "mainnet-beta" | "localnet"): Uint8Array {
  return keccak_256(te.encode(`thyris/cluster/${name}`));
}

export interface Binding {
  programId: Uint8Array;
  clusterId: Uint8Array;
  vault: Uint8Array;
  /** vault.epoch as read on chain */
  epoch: bigint;
}

function check32(name: string, b: Uint8Array) {
  if (b.length !== 32) throw new Error(`${name} must be 32 bytes`);
}

function head(tag: string, b: Binding): Uint8Array {
  check32("programId", b.programId);
  check32("clusterId", b.clusterId);
  check32("vault", b.vault);
  return cat(te.encode(tag), b.programId, b.clusterId, b.vault, u64le(b.epoch));
}

function checkPk(pk: Uint8Array) {
  if (pk.length !== PK_LEN) throw new Error("next public key must be 41 bytes");
}

/** 216-byte preimage for a withdrawal. */
export function withdrawPreimage(b: Binding & { amount: bigint; destination: Uint8Array; nextPk: Uint8Array; expirySlot: bigint }): Uint8Array {
  check32("destination", b.destination);
  checkPk(b.nextPk);
  return cat(head(TAG_WITHDRAW, b), u64le(b.amount), b.destination, b.nextPk, u64le(b.expirySlot));
}

export const withdrawDigest = (b: Parameters<typeof withdrawPreimage>[0]) => keccak_256(withdrawPreimage(b));

/** Close the vault: everything goes to `destination`. Carries a next key so a failed close still rotates. */
export function closeDigest(b: Binding & { destination: Uint8Array; nextPk: Uint8Array; expirySlot: bigint }): Uint8Array {
  check32("destination", b.destination);
  checkPk(b.nextPk);
  return keccak_256(cat(head(TAG_CLOSE, b), b.destination, b.nextPk, u64le(b.expirySlot)));
}

/** Cancel a wallet-started recovery with the vault key, rotating to `nextPk`. */
export function recoveryCancelDigest(b: Binding & { nextPk: Uint8Array; expirySlot: bigint }): Uint8Array {
  checkPk(b.nextPk);
  return keccak_256(cat(head(TAG_RECOVERY_CANCEL, b), b.nextPk, u64le(b.expirySlot)));
}
