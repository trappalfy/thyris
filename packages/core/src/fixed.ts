/**
 * Fixed-point helpers. Every on-chain amount is an integer:
 *  - SOL amounts are lamports (u64 on chain)
 *  - token amounts are raw base units (u64)
 *  - prices are lamports per raw token unit scaled by X18 (u128)
 *  - rates and fractions are scaled by E9 (parts per billion)
 *
 * The Rust crate `crates/thyris-math` mirrors these functions one to one.
 * Rounding is always explicit, and always in favour of the pool.
 */

export const E9 = 1_000_000_000n;
export const X18 = 1_000_000_000_000_000_000n;
export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const U64_MAX = (1n << 64n) - 1n;
export const U128_MAX = (1n << 128n) - 1n;
export const SECONDS_PER_HOUR = 3600n;

export class MathError extends Error {
  constructor(public readonly code: "Overflow" | "DivByZero" | "Negative", detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

function checkU128(v: bigint, what: string): bigint {
  if (v < 0n) throw new MathError("Negative", what);
  if (v > U128_MAX) throw new MathError("Overflow", what);
  return v;
}

/** floor(a * b / d), all unsigned, intermediate checked against u128 like the Rust side */
export function mulDivFloor(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) throw new MathError("DivByZero", "mulDivFloor");
  checkU128(a, "a");
  checkU128(b, "b");
  return checkU128(a * b, "a*b") / d;
}

/** ceil(a * b / d), unsigned */
export function mulDivCeil(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) throw new MathError("DivByZero", "mulDivCeil");
  checkU128(a, "a");
  checkU128(b, "b");
  const p = checkU128(a * b, "a*b");
  return (p + d - 1n) / d;
}

/** floor division toward -infinity for signed numerator, positive denominator */
export function divFloorSigned(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new MathError("DivByZero", "divFloorSigned");
  const q = n / d;
  return n % d !== 0n && n < 0n ? q - 1n : q;
}

export const min = (a: bigint, b: bigint) => (a < b ? a : b);
export const max = (a: bigint, b: bigint) => (a > b ? a : b);
export const abs = (a: bigint) => (a < 0n ? -a : a);

/** Convert a decimal string or number like "0.003" to an integer scaled by `scale` (exact for strings). */
export function toScaled(value: string | number, scale: bigint): bigint {
  const s = typeof value === "number" ? numberToPlainString(value) : value.trim();
  const neg = s.startsWith("-");
  const body = neg ? s.slice(1) : s;
  const [intPart = "0", fracPart = ""] = body.split(".");
  const digits = scale.toString().length - 1; // scale is a power of ten
  if (10n ** BigInt(digits) !== scale) throw new Error("scale must be a power of ten");
  const frac = (fracPart + "0".repeat(digits)).slice(0, digits);
  const v = BigInt(intPart || "0") * scale + BigInt(frac || "0");
  return neg ? -v : v;
}

function numberToPlainString(n: number): string {
  if (!Number.isFinite(n)) throw new Error("non-finite number");
  // toFixed(20) avoids exponent notation for the small values used in params
  return n.toFixed(20).replace(/0+$/, "").replace(/\.$/, "");
}

export const solToLamports = (sol: string | number): bigint => toScaled(sol, LAMPORTS_PER_SOL);
export const lamportsToSol = (lamports: bigint): number => Number(lamports) / 1e9;
export const e9 = (v: string | number): bigint => toScaled(v, E9);
export const fromE9 = (v: bigint): number => Number(v) / 1e9;

/**
 * Price helpers. `priceX18` = lamports per raw token unit * 1e18.
 * For a token with `decimals` d, SOL per whole token = priceX18 * 10^d / 1e18 / 1e9.
 */
export function priceX18ToSolPerToken(priceX18: bigint, decimals: number): number {
  // split to keep float precision for very small prices
  const scaled = priceX18 * 10n ** BigInt(decimals); // lamports per whole token * 1e18
  const whole = scaled / X18;
  const frac = scaled % X18;
  return (Number(whole) + Number(frac) / 1e18) / 1e9;
}

export function solPerTokenToPriceX18(solPerToken: string | number, decimals: number): bigint {
  // lamports per whole token * 1e18 / 10^d
  const lamportsPerTokenX18 = toScaled(solPerToken, X18 * LAMPORTS_PER_SOL); // sol * 1e27
  return lamportsPerTokenX18 / 10n ** BigInt(decimals);
}
