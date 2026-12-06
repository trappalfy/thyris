/**
 * Encrypted vault secret for this browser (§4.3): AES-256-GCM under a key from
 * PBKDF2-SHA256(password, random salt, ≥600,000 iterations). The ciphertext is bound to the
 * wallet address and vault, so a blob copied into another slot won't open. WebCrypto only.
 */
import { b64, fromB64, te } from "./bytes";

export const MIN_ITERATIONS = 600_000;

export interface EncryptedSecret {
  v: 1;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  salt: string;
  iv: string;
  ct: string;
  /** base58 wallet that owns the vault */
  wallet: string;
  /** base58 vault address */
  vault: string;
  createdAt: number;
}

export class WrongPassword extends Error {
  constructor() {
    super("That password doesn't open this vault key.");
  }
}

const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("WebCrypto is not available here");
  return s;
};

const aad = (wallet: string, vault: string) => te.encode(`thyris/keystore/v1|${wallet}|${vault}`);

async function deriveAesKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await subtle().importKey("raw", te.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptSecret(
  secret: Uint8Array,
  password: string,
  ctx: { wallet: string; vault: string },
  iterations = MIN_ITERATIONS,
): Promise<EncryptedSecret> {
  if (iterations < MIN_ITERATIONS) throw new Error(`PBKDF2 needs at least ${MIN_ITERATIONS} iterations`);
  if (password.length < 8) throw new Error("Use a password of at least 8 characters.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(password, salt, iterations);
  const ct = new Uint8Array(
    await subtle().encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: aad(ctx.wallet, ctx.vault) as BufferSource }, key, secret as BufferSource),
  );
  return { v: 1, kdf: "PBKDF2-SHA256", iterations, salt: b64(salt), iv: b64(iv), ct: b64(ct), wallet: ctx.wallet, vault: ctx.vault, createdAt: Date.now() };
}

export async function decryptSecret(blob: EncryptedSecret, password: string): Promise<Uint8Array> {
  if (blob.v !== 1 || blob.kdf !== "PBKDF2-SHA256" || blob.iterations < MIN_ITERATIONS) throw new Error("Unknown key format");
  const key = await deriveAesKey(password, fromB64(blob.salt), blob.iterations);
  try {
    const pt = await subtle().decrypt(
      { name: "AES-GCM", iv: fromB64(blob.iv) as BufferSource, additionalData: aad(blob.wallet, blob.vault) as BufferSource },
      key,
      fromB64(blob.ct) as BufferSource,
    );
    const out = new Uint8Array(pt);
    if (out.length !== 32) throw new WrongPassword();
    return out;
  } catch {
    throw new WrongPassword();
  }
}
