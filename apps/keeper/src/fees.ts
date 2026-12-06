import { address, type Address, type Instruction } from "@solana/kit";

export const COMPUTE_BUDGET_PROGRAM = address("ComputeBudget111111111111111111111111111111");

/** ComputeBudget SetComputeUnitLimit (discriminator 2, u32 LE). */
export function setComputeUnitLimitIx(units: number): Instruction {
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, units, true);
  return { programAddress: COMPUTE_BUDGET_PROGRAM, data };
}

/** ComputeBudget SetComputeUnitPrice (discriminator 3, u64 LE micro-lamports per CU). */
export function setComputeUnitPriceIx(microLamports: bigint): Instruction {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, microLamports, true);
  return { programAddress: COMPUTE_BUDGET_PROGRAM, data };
}

/** Percentile of a list of fees (nearest rank), 0 for an empty list. */
export function percentile(values: bigint[], pct: number): bigint {
  if (values.length === 0) return 0n;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return sorted[rank]!;
}

/**
 * Priority fee from the recent fee market on the accounts this transaction writes (§6.1).
 * p75 of the last ~150 slots, at least `floor`, at most `cap`. A fixed setting skips the RPC call.
 */
export function pickPriorityFee(recent: bigint[], opts: { floor: bigint; cap: bigint; pct?: number }): bigint {
  const p = percentile(recent, opts.pct ?? 75);
  const v = p < opts.floor ? opts.floor : p;
  return v > opts.cap ? opts.cap : v;
}

/** Network fee of a transaction, lamports: 5000 per signature + CU limit x price / 1e6 (rounded up). */
export function txFeeLamports(signatures: number, cuLimit: number, microLamportsPerCu: bigint): bigint {
  const prio = (BigInt(cuLimit) * microLamportsPerCu + 999_999n) / 1_000_000n;
  return 5000n * BigInt(signatures) + prio;
}

interface FeeRpc {
  getRecentPrioritizationFees(accounts?: readonly Address[]): { send(): Promise<readonly { prioritizationFee: bigint | number }[]> };
}

/** Cached fee oracle: one RPC call per account set every `ttlMs`. */
export class PriorityFees {
  private cache = new Map<string, { at: number; fee: bigint }>();

  constructor(
    private readonly rpc: FeeRpc,
    private readonly setting: "auto" | bigint,
    private readonly cap: bigint,
    private readonly floor = 1_000n,
    private readonly ttlMs = 10_000,
  ) {}

  async get(writable: readonly Address[]): Promise<bigint> {
    if (this.setting !== "auto") return this.setting > this.cap ? this.cap : this.setting;
    const keyAccounts = [...new Set(writable)].sort().slice(0, 128);
    const key = keyAccounts.join(",");
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.fee;
    try {
      const res = await this.rpc.getRecentPrioritizationFees(keyAccounts).send();
      const fee = pickPriorityFee(
        res.map((r) => BigInt(r.prioritizationFee)),
        { floor: this.floor, cap: this.cap },
      );
      this.cache.set(key, { at: Date.now(), fee });
      if (this.cache.size > 500) this.cache.clear();
      return fee;
    } catch {
      return hit?.fee ?? this.floor;
    }
  }
}
