import { solToLamports, type MarketsResponse } from "@thyris/core";
import type { Address } from "@solana/kit";
import type { Action, KCandidate, Snapshot } from "./model";
import type { BuiltTx } from "./sender";

/**
 * The keeper's view of thyris-perps. `ProgramChain` (decoding accounts and building instructions
 * with the generated SDK in packages/sdk) implements this once the programs exist; until
 * PERPS_PROGRAM_ID is set the keeper runs with `IdleChain` and only watches its own balance.
 */
export interface ChainAdapter {
  readonly name: string;
  /** false while the programs are not configured: nothing to crank or fill */
  readonly ready: boolean;
  snapshot(): Promise<Snapshot>;
  /** instructions for one action (a fulfill/trigger with `withCrank` gets crank_price first) */
  build(a: Action, feePayer: Address): Promise<BuiltTx>;
  /** several crank_price instructions in one transaction */
  buildCranks(markets: string[], feePayer: Address): Promise<BuiltTx>;
}

interface IdleRpc {
  getSlot(cfg?: { commitment?: "processed" | "confirmed" }): { send(): Promise<bigint> };
  getBalance(a: Address, cfg?: { commitment?: "confirmed" }): { send(): Promise<{ value: bigint }> };
}

export class IdleChain implements ChainAdapter {
  readonly name = "idle (programs not configured)";
  readonly ready = false;

  constructor(
    private readonly rpc: IdleRpc,
    private readonly feePayer: Address | undefined,
  ) {}

  async snapshot(): Promise<Snapshot> {
    const slot = await this.rpc.getSlot({ commitment: "processed" }).send();
    const keeperBalance = this.feePayer ? (await this.rpc.getBalance(this.feePayer, { commitment: "confirmed" }).send()).value : null;
    return {
      slot,
      nowSecs: BigInt(Math.floor(Date.now() / 1000)),
      pool: { equity: 0n, locked: 0n, borrowIndexX18: 0n, lastAccrualSecs: 0n, pauseOpens: true, pauseAll: false },
      markets: [],
      requests: [],
      triggers: [],
      positions: [],
      candidates: [],
      keeperBalance,
    };
  }

  build(): Promise<BuiltTx> {
    return Promise.reject(new Error("programs not configured"));
  }

  buildCranks(): Promise<BuiltTx> {
    return Promise.reject(new Error("programs not configured"));
  }
}

/**
 * Listing candidates from the indexer's trending tab (§3.8). Liquidity there is Q_eff, a little
 * above the conservative depth the program checks; the program re-checks on chain, so this is a
 * cheap pre-filter, not the rule.
 */
export async function fetchCandidates(indexerUrl: string, fetchFn: typeof fetch = fetch): Promise<KCandidate[]> {
  const res = await fetchFn(`${indexerUrl}/markets?tab=trending&limit=100`, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`indexer answered ${res.status}`);
  const body = (await res.json()) as MarketsResponse;
  return body.items
    .filter((m) => !m.listed && m.status !== "delisted")
    .map((m) => ({
      mint: m.mint,
      pool: m.pool,
      quoteIsWsol: true, // the indexer only tracks WSOL-quoted PumpSwap pools
      depth: solToLamports(m.liquiditySol.toFixed(9)),
      migratedAtSecs: m.migratedAt,
      volume1hLamports: solToLamports(Math.max(0, m.volume1hSol).toFixed(9)),
    }));
}
