import { formatPct, formatPrice, formatSol, formatUsd } from "@thyris/core";

export type Unit = "usd" | "sol";

/** Token price in the chosen unit. Prices are SOL per token at the source; USD is SOL × live SOL/USD. */
export function fmtTokenPrice(sol: number | null | undefined, unit: Unit, solUsd: number, withUnit = true): string {
  if (sol === null || sol === undefined || !Number.isFinite(sol)) return "-";
  if (unit === "usd") {
    if (!solUsd) return "-";
    return `${withUnit ? "$" : ""}${formatPrice(sol * solUsd)}`;
  }
  return `${formatPrice(sol)}${withUnit ? " SOL" : ""}`;
}

/** Convert a price typed in the display unit to SOL per token. */
export function toSolPerToken(v: number, unit: Unit, solUsd: number): number | null {
  if (!Number.isFinite(v) || v <= 0) return null;
  if (unit === "usd") return solUsd > 0 ? v / solUsd : null;
  return v;
}

export function fmtSolAmount(sol: number | null | undefined, digits = 4): string {
  if (sol === null || sol === undefined || !Number.isFinite(sol)) return "-";
  return `${formatSol(sol, digits)} SOL`;
}

export function fmtSigned(sol: number | null | undefined, digits = 4): string {
  if (sol === null || sol === undefined || !Number.isFinite(sol)) return "-";
  const s = formatSol(Math.abs(sol), digits);
  return `${sol > 0 ? "+" : sol < 0 ? "-" : ""}${s}`;
}

export function usdOf(sol: number | null | undefined, solUsd: number): string {
  if (sol === null || sol === undefined || !solUsd) return "-";
  return formatUsd(sol * solUsd);
}

export function tone(v: number | null | undefined): string {
  if (!v) return "text-text-2";
  return v > 0 ? "text-long" : "text-short";
}

export { formatPct };
