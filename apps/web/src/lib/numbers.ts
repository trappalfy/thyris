/**
 * Number formatting for the redo (THYRIS-REDO §3.0). Pure functions, no React.
 * Small prices use a subscript count of zeros: 0.00005031 -> 0.0₄5031 (4 significant digits after the zeros).
 */

export interface PriceParts {
  sign: string;
  /** "0." or the integer part with its decimals, e.g. "62.12" */
  head: string;
  /** count of zeros after "0.0" when the subscript form is used, else null */
  zeros: number | null;
  /** significant digits after the zeros */
  tail: string;
}

const SUB = "₀₁₂₃₄₅₆₇₈₉";
const subDigits = (n: number) => String(n).replace(/\d/g, (d) => SUB[Number(d)]!);

/** Leading zeros at which the subscript form starts (0.000804 -> 0.0₃8040). */
export const SUBSCRIPT_FROM = 3;

export function priceParts(v: number | null | undefined, sig = 4): PriceParts | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const sign = v < 0 ? "-" : "";
  const a = Math.abs(v);
  if (a === 0) return { sign: "", head: "0", zeros: null, tail: "" };
  if (a >= 1000) return { sign, head: a.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 }), zeros: null, tail: "" };
  if (a >= 1) return { sign, head: a.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: Math.max(2, sig - Math.floor(Math.log10(a)) - 1) }), zeros: null, tail: "" };
  let lead = Math.max(0, -Math.floor(Math.log10(a)) - 1);
  let digits = Math.round(a * 10 ** (lead + sig));
  if (digits >= 10 ** sig) {
    // rounding carried into the next decade: 0.0099999 -> 0.01000
    lead -= 1;
    digits = Math.round(digits / 10);
  }
  if (lead < 0) return { sign, head: "1.00", zeros: null, tail: "" };
  const tail = String(digits).padStart(sig, "0");
  if (lead >= SUBSCRIPT_FROM) return { sign, head: "0.0", zeros: lead, tail };
  return { sign, head: `0.${"0".repeat(lead)}`, zeros: null, tail };
}

/** Plain-text form of a price (for titles, aria labels and tests). */
export function priceText(v: number | null | undefined, prefix = "", sig = 4): string {
  const p = priceParts(v, sig);
  if (!p) return "-";
  return `${p.sign}${prefix}${p.head}${p.zeros !== null ? subDigits(p.zeros) : ""}${p.tail}`;
}

/** Compact USD with three significant digits: $4.01m, $455k, $24.3k, $812 */
export function usdCompact(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  const a = Math.abs(v);
  const s = v < 0 ? "-" : "";
  const fmt = (x: number, unit: string) => `${s}$${x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2)}${unit}`;
  if (a >= 1e9) return fmt(a / 1e9, "b");
  if (a >= 1e6) return fmt(a / 1e6, "m");
  if (a >= 1e3) return fmt(a / 1e3, "k");
  return `${s}$${a.toFixed(a >= 100 ? 0 : 2)}`;
}

/** Signed percent from a fraction: 0.4428 -> +44.28% */
export function pct(fraction: number | null | undefined, digits = 2, signed = true): string {
  if (fraction === null || fraction === undefined || !Number.isFinite(fraction)) return "-";
  const v = fraction * 100;
  const body = Math.abs(v).toFixed(digits);
  if (!signed) return `${v < 0 ? "-" : ""}${body}%`;
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}${body}%`;
}

/** SOL amount: 1.00, 0.00225, 12.5 */
export function sol(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  const a = Math.abs(v);
  const d = a !== 0 && a < 0.01 ? 5 : digits;
  return `${v < 0 ? "-" : ""}${a.toLocaleString("en-US", { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d })}`;
}

/** Thousands with thin spaces, for slots: 401 228 913 */
export function grouped(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** "12 s", "3 min", "2 h" since a unix-seconds timestamp. */
export function ago(unixSecs: number, nowMs = Date.now()): string {
  const s = Math.max(0, Math.round(nowMs / 1000 - unixSecs));
  if (s < 60) return `${s}S`;
  if (s < 3600) return `${Math.round(s / 60)}M`;
  return `${Math.round(s / 3600)}H`;
}

export const toneOf = (v: number | null | undefined) => (!v ? "" : v > 0 ? "up" : "down");
