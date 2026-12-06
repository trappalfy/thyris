import { e9, solToLamports } from "./fixed";

/**
 * Measured mainnet slot time (docs/phase0/pumpswap.md §10): ~214 ms on 2026-12-06, not the ~400 ms
 * the brief assumed. Slot-based defaults below keep the brief's intent in seconds:
 * TWAP ~30 s = 140 slots, stale ~10 s = 47, request TTL ~30 s = 140, 5 min = 1400.
 */
export const SLOT_SECONDS_EST = 0.214;

/**
 * Protocol parameters in their on-chain integer form (mirrors `Config.params` in thyris-perps).
 * Fractions are E9-scaled, SOL amounts are lamports, durations are slots or seconds.
 */
export interface ProtocolParams {
  /** open/close fee in tenths of a basis point: 45 = 0.045% */
  feeBpsX10: bigint;
  impactKE9: bigint;
  impactMaxE9: bigint;
  borrowBaseHE9: bigint;
  borrowSlopeHE9: bigint;
  feeToPoolE9: bigint;
  twapWindowSlots: bigint;
  maxDevE9: bigint;
  staleSlots: bigint;
  minDelaySlots: bigint;
  requestTtlSlots: bigint;
  listMinQuoteLamports: bigint;
  tier5xQuoteLamports: bigint;
  tier10xQuoteLamports: bigint;
  reduceOnlyQuoteLamports: bigint;
  /** price drop that sends a market to Settling, e.g. 0.70 */
  settlePriceDropE9: bigint;
  /** liquidity drop that sends a market to Settling, e.g. 0.60 */
  settleLiqDropE9: bigint;
  /** lookback for the Settling checks (5 minutes ~ 1400 slots at 214 ms) */
  settleWindowSlots: bigint;
  /** a price older than this sends the market to ReduceOnly (5 minutes ~ 1400 slots) */
  reduceOnlyStaleSlots: bigint;
  oiDepthFracE9: bigint;
  oiPoolFracE9: bigint;
  maxNetExposureE9: bigint;
  maxProfitMult: bigint;
  liqRewardE9: bigint;
  minCollateralLamports: bigint;
  maxCollateralLamports: bigint;
  /** most markets that may carry open interest at once (bounded by MAX_ACTIVE_OI_MARKETS_LIMIT) */
  maxActiveOiMarkets: bigint;
}

export const DEFAULT_PARAMS: ProtocolParams = {
  feeBpsX10: 45n,
  impactKE9: e9("0.1"),
  impactMaxE9: e9("0.003"),
  borrowBaseHE9: e9("0.00002"),
  borrowSlopeHE9: e9("0.0002"),
  feeToPoolE9: e9("0.70"),
  twapWindowSlots: 140n,
  maxDevE9: e9("0.03"),
  staleSlots: 47n,
  minDelaySlots: 2n,
  requestTtlSlots: 140n,
  listMinQuoteLamports: solToLamports("120"),
  tier5xQuoteLamports: solToLamports("400"),
  tier10xQuoteLamports: solToLamports("1500"),
  reduceOnlyQuoteLamports: solToLamports("60"),
  settlePriceDropE9: e9("0.70"),
  settleLiqDropE9: e9("0.60"),
  settleWindowSlots: 1400n,
  reduceOnlyStaleSlots: 1400n,
  oiDepthFracE9: e9("0.03"),
  oiPoolFracE9: e9("0.05"),
  maxNetExposureE9: e9("0.30"),
  maxProfitMult: 9n,
  liqRewardE9: e9("0.005"),
  minCollateralLamports: solToLamports("0.05"),
  maxCollateralLamports: solToLamports("5"),
  maxActiveOiMarkets: 10n,
};

/**
 * lp_deposit / lp_withdraw carry a (market, price buffer) pair per market with open interest and must
 * fit one legacy transaction (1,232 B): 478 B + 66 B per market with the LP token account creation,
 * so at most 11 then and 12 without it. Arithmetic: `MAX_ACTIVE_OI_MARKETS_LIMIT` in crates/thyris-math.
 */
export const MAX_ACTIVE_OI_MARKETS_LIMIT = 12n;

const SOL = 1_000_000_000n;

/**
 * Accepted range per parameter, enforced by `init_config` / `update_params` (`Params::validate` in
 * crates/thyris-math). The ops tool checks the same table before it builds a transaction.
 */
export const PARAM_BOUNDS: Record<keyof ProtocolParams, { min: bigint; max: bigint }> = {
  feeBpsX10: { min: 0n, max: 1_000n },
  impactKE9: { min: 0n, max: 1_000_000_000n },
  impactMaxE9: { min: 0n, max: 50_000_000n },
  borrowBaseHE9: { min: 0n, max: 500_000n },
  borrowSlopeHE9: { min: 0n, max: 5_000_000n },
  feeToPoolE9: { min: 0n, max: 1_000_000_000n },
  twapWindowSlots: { min: 30n, max: 255n },
  maxDevE9: { min: 1_000_000n, max: 100_000_000n },
  staleSlots: { min: 1n, max: 300n },
  minDelaySlots: { min: 1n, max: 30n },
  requestTtlSlots: { min: 2n, max: 600n },
  listMinQuoteLamports: { min: 50n * SOL, max: 100_000n * SOL },
  tier5xQuoteLamports: { min: 50n * SOL, max: 1_000_000n * SOL },
  tier10xQuoteLamports: { min: 50n * SOL, max: 1_000_000n * SOL },
  reduceOnlyQuoteLamports: { min: 10n * SOL, max: 100_000n * SOL },
  settlePriceDropE9: { min: 500_000_000n, max: 1_000_000_000n },
  settleLiqDropE9: { min: 500_000_000n, max: 1_000_000_000n },
  settleWindowSlots: { min: 280n, max: 4_480n },
  reduceOnlyStaleSlots: { min: 300n, max: 14_000n },
  oiDepthFracE9: { min: 0n, max: 100_000_000n },
  oiPoolFracE9: { min: 0n, max: 300_000_000n },
  maxNetExposureE9: { min: 0n, max: 1_000_000_000n },
  maxProfitMult: { min: 5n, max: 20n },
  liqRewardE9: { min: 0n, max: 20_000_000n },
  minCollateralLamports: { min: SOL / 100n, max: 1_000n * SOL },
  maxCollateralLamports: { min: SOL / 100n, max: 1_000n * SOL },
  maxActiveOiMarkets: { min: 1n, max: MAX_ACTIVE_OI_MARKETS_LIMIT },
};

/** Why `params` would be refused on chain, or [] when valid. Mirrors `Params::validate`. */
export function paramsProblems(p: ProtocolParams): string[] {
  const out: string[] = [];
  for (const k of Object.keys(PARAM_BOUNDS) as (keyof ProtocolParams)[]) {
    const { min, max } = PARAM_BOUNDS[k];
    if (p[k] < min || p[k] > max) out.push(`${k} = ${p[k]} outside [${min}, ${max}]`);
  }
  const rule = (ok: boolean, msg: string) => ok || out.push(msg);
  rule(p.staleSlots < p.twapWindowSlots, "staleSlots must be below twapWindowSlots");
  rule(p.minDelaySlots < p.requestTtlSlots, "minDelaySlots must be below requestTtlSlots");
  rule(p.listMinQuoteLamports <= p.tier5xQuoteLamports, "listMinQuoteLamports must not exceed tier5xQuoteLamports");
  rule(p.tier5xQuoteLamports <= p.tier10xQuoteLamports, "tier5xQuoteLamports must not exceed tier10xQuoteLamports");
  rule(p.reduceOnlyQuoteLamports <= p.listMinQuoteLamports, "reduceOnlyQuoteLamports must not exceed listMinQuoteLamports");
  rule(p.staleSlots <= p.reduceOnlyStaleSlots, "staleSlots must not exceed reduceOnlyStaleSlots");
  rule(p.minCollateralLamports <= p.maxCollateralLamports, "minCollateralLamports must not exceed maxCollateralLamports");
  return out;
}

export function validateParams(p: ProtocolParams): boolean {
  return paramsProblems(p).length === 0;
}

/** Read params from env-style key/values (see .env.example). Unknown or empty keys fall back to defaults. */
export function paramsFromEnv(env: Record<string, string | undefined>): ProtocolParams {
  const p = { ...DEFAULT_PARAMS };
  const num = (k: string) => (env[k] !== undefined && env[k] !== "" ? env[k]!.trim() : undefined);
  const set = <K extends keyof ProtocolParams>(key: K, envKey: string, conv: (s: string) => bigint) => {
    const v = num(envKey);
    if (v !== undefined) p[key] = conv(v);
  };
  set("feeBpsX10", "FEE_BPS_X10", BigInt);
  set("impactKE9", "IMPACT_K", e9);
  set("impactMaxE9", "IMPACT_MAX", e9);
  set("borrowBaseHE9", "BORROW_BASE_H", e9);
  set("borrowSlopeHE9", "BORROW_SLOPE_H", e9);
  set("feeToPoolE9", "FEE_TO_POOL", e9);
  set("twapWindowSlots", "TWAP_WINDOW_SLOTS", BigInt);
  set("maxDevE9", "MAX_DEV", e9);
  set("staleSlots", "STALE_SLOTS", BigInt);
  set("minDelaySlots", "MIN_DELAY_SLOTS", BigInt);
  set("requestTtlSlots", "REQUEST_TTL_SLOTS", BigInt);
  set("listMinQuoteLamports", "LIST_MIN_QUOTE_SOL", solToLamports);
  set("tier5xQuoteLamports", "TIER_5X_QUOTE_SOL", solToLamports);
  set("tier10xQuoteLamports", "TIER_10X_QUOTE_SOL", solToLamports);
  set("reduceOnlyQuoteLamports", "REDUCE_ONLY_QUOTE_SOL", solToLamports);
  set("settlePriceDropE9", "SETTLE_PRICE_DROP", e9);
  set("settleLiqDropE9", "SETTLE_LIQ_DROP", e9);
  set("oiDepthFracE9", "OI_DEPTH_FRAC", e9);
  set("oiPoolFracE9", "OI_POOL_FRAC", e9);
  set("maxNetExposureE9", "MAX_NET_EXPOSURE", e9);
  set("maxProfitMult", "MAX_PROFIT_MULT", BigInt);
  set("liqRewardE9", "LIQ_REWARD", e9);
  set("minCollateralLamports", "MIN_COLLATERAL_SOL", solToLamports);
  set("maxCollateralLamports", "MAX_COLLATERAL_SOL", solToLamports);
  set("maxActiveOiMarkets", "MAX_ACTIVE_OI_MARKETS", BigInt);
  return p;
}

/** JSON-safe form (bigints as decimal strings), used by the indexer API and test vectors. */
export function paramsToJson(p: ProtocolParams): Record<string, string> {
  return Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.toString()]));
}

export function paramsFromJson(j: Record<string, string>): ProtocolParams {
  const p = { ...DEFAULT_PARAMS };
  for (const k of Object.keys(p) as (keyof ProtocolParams)[]) if (j[k] !== undefined) p[k] = BigInt(j[k]);
  return p;
}
