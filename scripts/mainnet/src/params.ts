import { DEFAULT_PARAMS, SLOT_SECONDS_EST, e9, paramsProblems, solToLamports, type ProtocolParams } from "@thyris/core";

/** Launch parameters (brief §14): the defaults with margin per position capped at 0.5 SOL. */
export const LAUNCH_PARAMS: ProtocolParams = { ...DEFAULT_PARAMS, maxCollateralLamports: solToLamports("0.5") };

export type ParamKey = keyof ProtocolParams;
export const PARAM_KEYS = Object.keys(DEFAULT_PARAMS) as ParamKey[];

/**
 * Parse `key=value` overrides. Values are raw integers in the field's own unit, except:
 * - keys ending in `E9` accept a decimal fraction (`maxDevE9=0.03`);
 * - keys ending in `Lamports` accept SOL with a `sol` suffix (`maxCollateralLamports=0.5sol`).
 */
export function applySets(base: ProtocolParams, sets: readonly string[]): ProtocolParams {
  const out: ProtocolParams = { ...base };
  for (const raw of sets) {
    const eq = raw.indexOf("=");
    if (eq < 1) throw new Error(`"${raw}": expected key=value`);
    const key = raw.slice(0, eq).trim() as ParamKey;
    const val = raw.slice(eq + 1).trim().toLowerCase();
    if (!PARAM_KEYS.includes(key)) throw new Error(`unknown parameter "${key}". Known: ${PARAM_KEYS.join(", ")}`);
    out[key] = parseValue(key, val);
  }
  return out;
}

function parseValue(key: ParamKey, val: string): bigint {
  if (key.endsWith("Lamports") && val.endsWith("sol")) return solToLamports(val.slice(0, -3));
  if (key.endsWith("E9") && val.includes(".")) return e9(val);
  if (!/^\d+$/.test(val)) throw new Error(`"${key}=${val}": expected a non-negative integer${key.endsWith("E9") ? " or a decimal like 0.03" : key.endsWith("Lamports") ? " or SOL like 0.5sol" : ""}`);
  return BigInt(val);
}

/** Refuse a set the program would refuse (Params::validate), before anything is signed. */
export function assertValidParams(p: ProtocolParams): void {
  const problems = paramsProblems(p);
  if (problems.length) throw new Error(`parameters the program refuses:\n  ${problems.join("\n  ")}`);
}

export function diffParams(from: ProtocolParams, to: ProtocolParams): { key: ParamKey; from: bigint; to: bigint }[] {
  return PARAM_KEYS.filter((k) => from[k] !== to[k]).map((key) => ({ key, from: from[key], to: to[key] }));
}

/** Human form next to the raw integer, for review before signing. */
export function describe(key: ParamKey, v: bigint): string {
  if (key.endsWith("Lamports")) return `${v} (${Number(v) / 1e9} SOL)`;
  if (key.endsWith("E9")) return `${v} (${(Number(v) / 1e7).toFixed(4).replace(/\.?0+$/, "")}%)`;
  if (key.endsWith("Slots")) return `${v} slots (~${Math.round(Number(v) * SLOT_SECONDS_EST)} s)`;
  if (key === "feeBpsX10") return `${v} (${Number(v) / 1000}%)`;
  return v.toString();
}
