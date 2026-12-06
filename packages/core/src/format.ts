/** Display formatting shared by the site and the app. Numbers are rendered with tabular figures in CSS. */

const SUBSCRIPT = ["₀", "₁", "₂", "₃", "₄", "₅", "₆", "₇", "₈", "₉"];
const toSubscript = (n: number) => String(n).split("").map((d) => SUBSCRIPT[Number(d)]).join("");

/**
 * Price with a fixed number of significant digits. Very small values compress leading zeros:
 * 0.00008553 -> "0.0₄8553". Values >= 1 get up to 4 decimals.
 */
export function formatPrice(v: number | undefined | null, sig = 5): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return "-";
  if (v === 0) return "0";
  const neg = v < 0;
  const a = Math.abs(v);
  let out: string;
  if (a >= 1000) out = a.toLocaleString("en-US", { maximumFractionDigits: 2 });
  else if (a >= 1) out = a.toLocaleString("en-US", { maximumFractionDigits: 4, minimumFractionDigits: 2 });
  else {
    // number of zeros right after the decimal point
    const lead = Math.max(0, -Math.floor(Math.log10(a)) - 1);
    const digits = (a.toFixed(Math.min(lead + sig, 100)).split(".")[1] ?? "").slice(lead).replace(/0+$/, "");
    out = lead >= 3 ? `0.0${toSubscript(lead)}${digits || "0"}` : `0.${"0".repeat(lead)}${digits || "0"}`;
  }
  return neg ? `-${out}` : out;
}

/** Compact USD: $41.6M, $855.3K, $1.7B, $12.40 */
export function formatUsdCompact(v: number | undefined | null): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return "-";
  const a = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(1)}K`;
  return `${sign}$${a.toFixed(2)}`;
}

export function formatUsd(v: number | undefined | null, digits = 2): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return "-";
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${v < 0 ? "-" : ""}$${s}`;
}

/** SOL amount with trimmed decimals: 1.98135, 0.05, 12.3 */
export function formatSol(v: number | undefined | null, maxDigits = 4): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return "-";
  const a = Math.abs(v);
  const digits = a !== 0 && a < 0.001 ? 6 : maxDigits;
  const s = a.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: digits });
  return `${v < 0 ? "-" : ""}${s}`;
}

export function formatSolCompact(v: number | undefined | null): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return "-";
  const a = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${sign}${(a / 1e3).toFixed(1)}K`;
  return `${sign}${a.toFixed(a >= 100 ? 0 : 1)}`;
}

/** +36.48% / -4.10%. Input is a fraction (0.3648). */
export function formatPct(fraction: number | undefined | null, digits = 2, signed = true): string {
  if (fraction === undefined || fraction === null || !Number.isFinite(fraction)) return "-";
  const p = fraction * 100;
  const s = Math.abs(p).toFixed(digits);
  if (!signed) return `${p < 0 ? "-" : ""}${s}%`;
  return `${p > 0 ? "+" : p < 0 ? "-" : ""}${s}%`;
}

/** Short address: DKu9...pump */
export function shortAddress(a: string, head = 4, tail = 4): string {
  if (a.length <= head + tail + 3) return a;
  return `${a.slice(0, head)}...${a.slice(-tail)}`;
}

/** Initials for a token without a safe image. */
export function initials(symbol: string): string {
  const clean = symbol.replace(/[^A-Za-z0-9]/g, "");
  return (clean.slice(0, 2) || "?").toUpperCase();
}
