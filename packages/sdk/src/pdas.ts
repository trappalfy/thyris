import { address, getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { THYRIS_PERPS_PROGRAM_ADDRESS } from "./generated/perps";
import { THYRIS_VAULT_PROGRAM_ADDRESS } from "./generated/vault";

/**
 * Program addresses. The generated defaults are the ids in the IDL (target/deploy keypairs);
 * apps pass the configured ids (NEXT_PUBLIC_*_PROGRAM_ID / PERPS_PROGRAM_ID) so a redeploy under the
 * owner's final keys needs no regeneration.
 */
export interface ProgramIds {
  vault: Address;
  perps: Address;
}

export const DEFAULT_PROGRAM_IDS: ProgramIds = { vault: THYRIS_VAULT_PROGRAM_ADDRESS, perps: THYRIS_PERPS_PROGRAM_ADDRESS };

export function programIds(vault?: string | null, perps?: string | null): ProgramIds {
  return { vault: vault ? address(vault) : DEFAULT_PROGRAM_IDS.vault, perps: perps ? address(perps) : DEFAULT_PROGRAM_IDS.perps };
}

const te = new TextEncoder();
const addr = (a: Address) => getAddressEncoder().encode(a);

export function u64le(v: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
}

export type SideSeed = "long" | "short";
export const sideSeed = (s: SideSeed) => (s === "long" ? 0 : 1);

async function pda(program: Address, seeds: (Uint8Array | ReturnType<typeof addr>)[]): Promise<Address> {
  const [a] = await getProgramDerivedAddress({ programAddress: program, seeds });
  return a;
}

/** thyris-vault: ["vault", owner_wallet, [index]] */
export const findVault = (ids: ProgramIds, owner: Address, index = 0) => pda(ids.vault, [te.encode("vault"), addr(owner), Uint8Array.of(index)]);
/** thyris-perps singletons */
export const findConfig = (ids: ProgramIds) => pda(ids.perps, [te.encode("config")]);
export const findPool = (ids: ProgramIds) => pda(ids.perps, [te.encode("pool")]);
export const findLpMint = (ids: ProgramIds) => pda(ids.perps, [te.encode("lp_mint")]);
/** ["market", token_mint] */
export const findMarket = (ids: ProgramIds, mint: Address) => pda(ids.perps, [te.encode("market"), addr(mint)]);
/** ["prices", market] */
export const findPrices = (ids: ProgramIds, market: Address) => pda(ids.perps, [te.encode("prices"), addr(market)]);
/** ["request", vault, u64le(request_id)] */
export const findRequest = (ids: ProgramIds, vault: Address, requestId: bigint) => pda(ids.perps, [te.encode("request"), addr(vault), u64le(requestId)]);
/** ["position", vault, market, [side]] — one position per vault, market and side */
export const findPosition = (ids: ProgramIds, vault: Address, market: Address, side: SideSeed) =>
  pda(ids.perps, [te.encode("position"), addr(vault), addr(market), Uint8Array.of(sideSeed(side))]);
