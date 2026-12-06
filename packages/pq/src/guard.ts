/**
 * One key, one message (docs/phase0/winternitz.md §7.2 #6). Before a signature for epoch e leaves this
 * module, the digest is recorded. A different digest for the same epoch is refused until the chain shows
 * the vault moved past e. Re-signing the same digest is fine: the salt is deterministic, so the bytes match.
 *
 * The record also keeps the signed request and its signature (public once sent). If the transaction never
 * lands (wallet closed, network timeout), the app sends that same request again. thyris-vault rotates the
 * key on any valid signature, even an expired one (no SOL moves then), so the vault can never get stuck on
 * a key that already signed.
 */
import { equalBytes, fromHex, hex } from "./bytes";
import { deriveKey, sign } from "./wots";

/** What was signed, enough to rebuild the instruction. Integers as decimal strings, addresses base58, nextPk and signature hex. */
export type SignedRequest =
  | { kind: "withdraw"; amount: string; destination: string; nextPk: string; expirySlot: string; signature: string }
  | { kind: "close"; destination: string; nextPk: string; expirySlot: string; signature: string }
  | { kind: "recoveryCancel"; nextPk: string; expirySlot: string; signature: string };

export interface SignedRecord {
  vault: string;
  epoch: string;
  digest: string;
  at: number;
  /** absent in records written before requests were kept */
  request?: SignedRequest;
}

export interface SignLog {
  get(vault: string, epoch: bigint): Promise<SignedRecord | undefined>;
  put(rec: SignedRecord): Promise<void>;
}

export class KeyAlreadyUsed extends Error {
  constructor(public record: SignedRecord) {
    super("This vault key already signed a different request. Send that one, or wait until it expires and the vault moves to a fresh key.");
  }
}

export class MemorySignLog implements SignLog {
  private m = new Map<string, SignedRecord>();
  async get(vault: string, epoch: bigint) {
    return this.m.get(`${vault}:${epoch}`);
  }
  async put(rec: SignedRecord) {
    this.m.set(`${rec.vault}:${rec.epoch}`, rec);
  }
}

/**
 * Sign `digest` with the key of `epoch`, refusing a second, different message under that key.
 * `vaultId` is the base58 vault address used as the log key; `vaultBytes` its 32 raw bytes.
 */
export async function signOnce(
  log: SignLog,
  secret: Uint8Array,
  vaultId: string,
  vaultBytes: Uint8Array,
  epoch: bigint,
  digest: Uint8Array,
  request?: DistributiveOmit<SignedRequest, "signature">,
): Promise<Uint8Array> {
  const prev = await log.get(vaultId, epoch);
  if (prev && !equalBytes(fromHex(prev.digest), digest)) throw new KeyAlreadyUsed(prev);
  const sig = sign(deriveKey(secret, vaultBytes, epoch), digest);
  // recorded before the signature is returned, so nothing signed can leave without its record
  if (!prev || (!prev.request && request)) {
    await log.put({
      vault: vaultId,
      epoch: epoch.toString(),
      digest: hex(digest),
      at: prev?.at ?? Date.now(),
      ...(request ? { request: { ...request, signature: hex(sig) } as SignedRequest } : {}),
    });
  }
  return sig;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
