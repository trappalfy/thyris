import { readFileSync } from "node:fs";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { describe, expect, it } from "vitest";
import {
  KeyAlreadyUsed,
  MemorySignLog,
  SIG_LEN,
  WrongPassword,
  closeDigest,
  decryptSecret,
  deriveEpochKey,
  deriveKey,
  encode,
  encryptSecret,
  findSalt,
  fromHex,
  hex,
  isValidWords,
  newSecret,
  pickCheckPositions,
  publicKey,
  recoveryCancelDigest,
  secretToWords,
  sign,
  signOnce,
  verify,
  withdrawDigest,
  withdrawPreimage,
  wordsToSecret,
} from "../src";

const V = JSON.parse(readFileSync(new URL("../../../docs/phase0/winternitz-vector.json", import.meta.url), "utf8"));
const I = V.inputs;
const E = V.expected;

describe("vector parity with solana-winternitz 0.3.0 (docs/phase0/winternitz-vector.json)", () => {
  const secret = fromHex(I.secret);
  const vault = fromHex(I.vault);
  const epoch = BigInt(I.epoch);
  const key = deriveKey(secret, vault, epoch);
  const next = publicKey(secret, vault, epoch + 1n);
  const b = {
    programId: fromHex(I.program_id),
    clusterId: fromHex(I.cluster_id),
    vault,
    epoch,
    amount: BigInt(I.amount),
    destination: fromHex(I.destination),
    nextPk: next,
    expirySlot: BigInt(I.expiry_slot),
  };

  it("derives the epoch key, chain starts, parameter and public keys", () => {
    expect(hex(deriveEpochKey(secret, vault, epoch))).toBe(E.epoch_key);
    expect(hex(key.starts)).toBe(E.chain_starts);
    expect(hex(key.P)).toBe(E.parameter);
    expect(hex(key.pk)).toBe(E.public_key);
    expect(hex(next)).toBe(E.next_public_key_epoch_plus_1);
  });

  it("builds the 216-byte withdraw preimage and digest", () => {
    const pre = withdrawPreimage(b);
    expect(pre.length).toBe(216);
    expect(hex(pre)).toBe(E.withdraw_preimage);
    expect(hex(withdrawDigest(b))).toBe(E.digest);
  });

  it("finds the same salt and encoding, and the same 849-byte signature", () => {
    const digest = fromHex(E.digest);
    const s = findSalt(key, digest);
    expect(s.counter).toBe(E.salt_counter);
    expect(hex(s.salt)).toBe(E.salt);
    expect([...s.x]).toEqual(E.encoding_x);
    const sig = sign(key, digest);
    expect(sig.length).toBe(SIG_LEN);
    expect(hex(sig)).toBe(E.signature);
    expect(verify(key.pk, digest, sig)).toBe(true);
  });

  for (const c of V.negative_cases as { name: string; public_key: string; digest: string; signature: string; valid: boolean | string }[]) {
    it(`rejects: ${c.name}`, () => {
      expect(verify(fromHex(c.public_key), fromHex(c.digest), fromHex(c.signature))).toBe(false);
    });
  }
});

describe("sign / verify", () => {
  it("round-trips random keys and digests, and is deterministic", () => {
    for (let n = 0; n < 12; n++) {
      const secret = newSecret();
      const vault = crypto.getRandomValues(new Uint8Array(32));
      const epoch = BigInt(n * 7);
      const digest = crypto.getRandomValues(new Uint8Array(32));
      const key = deriveKey(secret, vault, epoch);
      const sig = sign(key, digest);
      expect(verify(key.pk, digest, sig)).toBe(true);
      expect(hex(sign(key, digest))).toBe(hex(sig));
      // another digest, another key, a corrupted byte: all rejected
      const other = crypto.getRandomValues(new Uint8Array(32));
      expect(verify(key.pk, other, sig)).toBe(false);
      expect(verify(deriveKey(secret, vault, epoch + 1n).pk, digest, sig)).toBe(false);
      const bad = sig.slice();
      bad[100] = bad[100]! ^ 1;
      expect(verify(key.pk, digest, bad)).toBe(false);
    }
  });

  it("rejects wrong lengths", () => {
    const key = deriveKey(newSecret(), new Uint8Array(32), 0n);
    const d = new Uint8Array(32);
    const sig = sign(key, d);
    expect(verify(key.pk.subarray(0, 40), d, sig)).toBe(false);
    expect(verify(key.pk, d, sig.subarray(0, 848))).toBe(false);
    expect(verify(key.pk, d.subarray(0, 31), sig)).toBe(false);
  });

  it("encode only accepts digit vectors that sum to 297", () => {
    let hits = 0;
    const P = new Uint8Array(18);
    for (let i = 0; i < 2000; i++) {
      const salt = crypto.getRandomValues(new Uint8Array(21));
      const x = encode(salt, P, new Uint8Array(32));
      if (x) {
        hits++;
        expect(x.reduce((a, b) => a + b, 0)).toBe(297);
      }
    }
    // P(hit) ≈ 1/111; 2000 draws → ~18, never 0 in practice
    expect(hits).toBeGreaterThan(3);
    expect(hits).toBeLessThan(60);
  });
});

describe("action digests are domain separated", () => {
  const base = { programId: new Uint8Array(32).fill(1), clusterId: new Uint8Array(32).fill(2), vault: new Uint8Array(32).fill(3), epoch: 5n };
  const nextPk = new Uint8Array(41).fill(4);
  const destination = new Uint8Array(32).fill(5);
  it("withdraw, close and recovery cancel never collide, and every field matters", () => {
    const w = hex(withdrawDigest({ ...base, amount: 1n, destination, nextPk, expirySlot: 9n }));
    const c = hex(closeDigest({ ...base, destination, nextPk, expirySlot: 9n }));
    const r = hex(recoveryCancelDigest({ ...base, nextPk, expirySlot: 9n }));
    expect(new Set([w, c, r]).size).toBe(3);
    expect(hex(withdrawDigest({ ...base, epoch: 6n, amount: 1n, destination, nextPk, expirySlot: 9n }))).not.toBe(w);
    expect(hex(withdrawDigest({ ...base, clusterId: new Uint8Array(32), amount: 1n, destination, nextPk, expirySlot: 9n }))).not.toBe(w);
    expect(hex(withdrawDigest({ ...base, amount: 2n, destination, nextPk, expirySlot: 9n }))).not.toBe(w);
  });
  it("checks field lengths", () => {
    expect(() => withdrawDigest({ ...base, amount: 1n, destination, nextPk: new Uint8Array(32), expirySlot: 1n })).toThrow();
    expect(() => closeDigest({ ...base, vault: new Uint8Array(31), destination, nextPk, expirySlot: 1n })).toThrow();
  });
  it("keccak matches the original Keccak padding, not SHA3", () => {
    expect(hex(keccak_256(new Uint8Array()))).toBe("c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
  });
});

describe("24-word backup", () => {
  it("round-trips the secret through the words", () => {
    const s = newSecret();
    const words = secretToWords(s);
    expect(words).toHaveLength(24);
    expect(isValidWords(words)).toBe(true);
    expect(hex(wordsToSecret(words.join("  ").toUpperCase()))).toBe(hex(s));
  });
  it("rejects a changed word and short phrases", () => {
    const words = secretToWords(newSecret());
    const swapped = [...words];
    swapped[3] = swapped[3] === "abandon" ? "ability" : "abandon";
    expect(isValidWords(swapped) && wordsToSecret(swapped).length === 32 && hex(wordsToSecret(swapped)) === hex(wordsToSecret(words))).toBe(false);
    expect(isValidWords(words.slice(0, 12))).toBe(false);
    expect(() => wordsToSecret(words.slice(0, 12))).toThrow();
  });
  it("picks three distinct positions for the backup check", () => {
    for (let i = 0; i < 50; i++) {
      const p = pickCheckPositions();
      expect(new Set(p).size).toBe(3);
      expect(p.every((x) => x >= 1 && x <= 24)).toBe(true);
      expect([...p].sort((a, b) => a - b)).toEqual(p);
    }
  });
});

describe("keystore", () => {
  const ctx = { wallet: "Wallet111111111111111111111111111111111111", vault: "Vault1111111111111111111111111111111111111" };
  it("encrypts with PBKDF2 ≥ 600k + AES-GCM and opens with the right password only", async () => {
    const s = newSecret();
    const blob = await encryptSecret(s, "correct horse battery", ctx);
    expect(blob.iterations).toBeGreaterThanOrEqual(600_000);
    expect(blob.ct).not.toContain(hex(s));
    expect(hex(await decryptSecret(blob, "correct horse battery"))).toBe(hex(s));
    await expect(decryptSecret(blob, "wrong password!")).rejects.toBeInstanceOf(WrongPassword);
    // moved to another wallet slot: the bound context no longer matches
    await expect(decryptSecret({ ...blob, wallet: "Other111111111111111111111111111111111111" }, "correct horse battery")).rejects.toBeInstanceOf(WrongPassword);
  }, 30_000);
  it("refuses weak settings", async () => {
    await expect(encryptSecret(newSecret(), "short", ctx)).rejects.toThrow();
    await expect(encryptSecret(newSecret(), "long enough", ctx, 1000)).rejects.toThrow();
  });
});

describe("one key, one message", () => {
  it("re-signs the same digest identically and refuses a different one under the same epoch", async () => {
    const log = new MemorySignLog();
    const secret = newSecret();
    const vault = crypto.getRandomValues(new Uint8Array(32));
    const d1 = crypto.getRandomValues(new Uint8Array(32));
    const d2 = crypto.getRandomValues(new Uint8Array(32));
    const a = await signOnce(log, secret, "V", vault, 3n, d1);
    const b = await signOnce(log, secret, "V", vault, 3n, d1);
    expect(hex(a)).toBe(hex(b));
    await expect(signOnce(log, secret, "V", vault, 3n, d2)).rejects.toBeInstanceOf(KeyAlreadyUsed);
    // next epoch is a fresh key
    const c = await signOnce(log, secret, "V", vault, 4n, d2);
    expect(verify(deriveKey(secret, vault, 4n).pk, d2, c)).toBe(true);
  });

  it("keeps the signed request so an unsent signature can be sent again", async () => {
    const log = new MemorySignLog();
    const secret = new Uint8Array(32).fill(7);
    const vault = new Uint8Array(32).fill(9);
    const d = crypto.getRandomValues(new Uint8Array(32));
    const req = { kind: "withdraw" as const, amount: "5", destination: "ab", nextPk: "cd", expirySlot: "100" };
    const sig = await signOnce(log, secret, "V", vault, 5n, d, req);
    const rec = await log.get("V", 5n);
    expect(rec?.request).toEqual({ ...req, signature: hex(sig) });
    expect(verify(deriveKey(secret, vault, 5n).pk, d, fromHex(rec!.request!.signature))).toBe(true);
    // a second, different request under the same key is still refused, and the record is unchanged
    await expect(signOnce(log, secret, "V", vault, 5n, crypto.getRandomValues(new Uint8Array(32)), { ...req, amount: "6" })).rejects.toBeInstanceOf(KeyAlreadyUsed);
    expect((await log.get("V", 5n))?.request?.kind === "withdraw" && (await log.get("V", 5n))?.request).toMatchObject({ amount: "5" });
  });
});
