/**
 * Token text hygiene (§3.8, §10). Names and symbols are plain text only: control characters,
 * bidi overrides, zero-width characters and markup brackets are stripped and length is capped.
 * A small case-insensitive wordlist hides the image of tokens with offensive or NSFW names;
 * the (sanitized) text is still shown.
 */

// Substring terms: unambiguous slurs and explicit words that rarely occur inside harmless words.
const SUBSTRING_TERMS = [
  "nigger",
  "nigga",
  "faggot",
  "kike",
  "tranny",
  "retard",
  "porn",
  "hentai",
  "nsfw",
  "pedo",
  "rape",
  "cumshot",
  "blowjob",
  "pussy",
  "dildo",
  "xxx",
  "onlyfans",
  "hitler",
  "nazi",
  "isis",
];
// Whole-word terms: short words that appear inside harmless words ("sussex", "document", "cocktail").
const WORD_TERMS = ["sex", "cum", "cock", "dick", "tits", "boobs", "nude", "nudes", "naked", "fag", "chink", "spic", "loli", "kkk", "slut", "whore", "anal"];

const WORD_RE = new RegExp(`(^|[^a-z0-9])(${WORD_TERMS.join("|")})($|[^a-z0-9])`, "i");

/** Fold common look-alikes so "p0rn" and "n1gga" still match. */
function fold(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[0]/g, "o")
    .replace(/[1!|]/g, "i")
    .replace(/[3]/g, "e")
    .replace(/[4@]/g, "a")
    .replace(/[5$]/g, "s")
    .replace(/[7]/g, "t");
}

export function isOffensive(...texts: (string | null | undefined)[]): boolean {
  for (const t of texts) {
    if (!t) continue;
    const plain = t.normalize("NFKC").toLowerCase();
    const folded = fold(t);
    const squashed = folded.replace(/[^a-z]/g, "");
    if (SUBSTRING_TERMS.some((w) => squashed.includes(w))) return true;
    if (WORD_RE.test(plain) || WORD_RE.test(folded)) return true;
  }
  return false;
}

// C0/C1 controls, bidi embeddings/overrides/isolates, zero-width and BOM characters, markup brackets
// eslint-disable-next-line no-control-regex
const STRIP_RE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿<>]/g;

/** Plain-text token name/symbol: strip invisible and markup characters, collapse spaces, cap length. */
export function cleanText(s: string | null | undefined, maxLen: number): string {
  if (!s) return "";
  const out = s.normalize("NFC").replace(STRIP_RE, "").replace(/\s+/g, " ").trim();
  return [...out].slice(0, maxLen).join("");
}
