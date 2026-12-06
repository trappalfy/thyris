/**
 * The vault secret is 32 random bytes shown once as 24 BIP-39 words (the entropy itself, no
 * passphrase, no PBKDF2 seed stretching): the words *are* the secret. Never derived from the wallet.
 */
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

export function newSecret(): Uint8Array {
  const s = new Uint8Array(32);
  crypto.getRandomValues(s);
  return s;
}

export function secretToWords(secret: Uint8Array): string[] {
  if (secret.length !== 32) throw new Error("secret must be 32 bytes");
  return entropyToMnemonic(secret, wordlist).split(" ");
}

/** Normalise what a person typed: lower case, single spaces. */
export function normaliseWords(input: string | string[]): string {
  const s = Array.isArray(input) ? input.join(" ") : input;
  return s.normalize("NFKD").toLowerCase().trim().split(/\s+/).join(" ");
}

export function isValidWords(input: string | string[]): boolean {
  const m = normaliseWords(input);
  return m.split(" ").length === 24 && validateMnemonic(m, wordlist);
}

export function wordsToSecret(input: string | string[]): Uint8Array {
  const m = normaliseWords(input);
  if (m.split(" ").length !== 24 || !validateMnemonic(m, wordlist)) throw new Error("These words don't form a valid vault key.");
  return mnemonicToEntropy(m, wordlist);
}

/** Three distinct word positions (1-based, ascending) for the backup check. */
export function pickCheckPositions(): [number, number, number] {
  const picked = new Set<number>();
  const r = new Uint32Array(1);
  while (picked.size < 3) {
    crypto.getRandomValues(r);
    picked.add((r[0]! % 24) + 1);
  }
  return [...picked].sort((a, b) => a - b) as [number, number, number];
}

export function isWord(w: string): boolean {
  return wordlist.includes(w.trim().toLowerCase());
}

/** Prefix suggestions for word entry. */
export function suggestWords(prefix: string, limit = 6): string[] {
  const p = prefix.trim().toLowerCase();
  if (!p) return [];
  return wordlist.filter((w) => w.startsWith(p)).slice(0, limit);
}
