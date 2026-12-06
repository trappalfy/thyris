"use client";

import { address as toAddress, getBase58Decoder, getBase64Encoder, type Address } from "@solana/kit";
import { DEFAULT_PARAMS, PriceBuffer, SLOT_SECONDS_EST, fillPriceX18, readOracle, spotForFill, type MarketSummary, type PaperAccount, type PaperOrder, type PaperOrderKind, type PaperPosition, type ProtocolParams } from "@thyris/core";
import { bufferSamples, findConfig, findMarket, findPool, findPosition, findPrices, findRequest, perpsIx, sideName, toSide, vaultIx } from "@thyris/sdk";
import type { PositionLike } from "./positions";
import { rpc, sendWithWallet, walletSigner } from "./tx";
import { ids, pda as vaultPda, vaultChain, type VaultState } from "./vault";

/**
 * Real SOL trading against thyris-perps (§3.3, §4.3). Opens go wallet → thyris-vault.transfer_to_perps,
 * which CPIs the request into perps and escrows the margin; closes, TP/SL and limit cancels are signed by
 * the wallet directly. A keeper fills requests a few slots later. On-chain accounts are mapped to the same
 * shapes Test funds uses, so the tables and the ticket work the same in both modes.
 */

export interface RealPool {
  equity: bigint;
  locked: bigint;
  absNetExposure: bigint;
  borrowIndexX18: bigint;
  lastAccrualSecs: bigint;
}

export interface RealAccount {
  vault: VaultState | null;
  account: PaperAccount;
  pool: RealPool | null;
}

const b58 = (b: Uint8Array) => getBase58Decoder().decode(b);

/** All accounts of one type that belong to a vault (discriminator at 0, vault pubkey at 8). */
async function byVault(discriminator: Uint8Array, vault: Address) {
  const res = await rpc()
    .getProgramAccounts(ids.perps, {
      encoding: "base64",
      commitment: "confirmed",
      filters: [
        { memcmp: { offset: 0n, bytes: b58(discriminator) as never, encoding: "base58" } },
        { memcmp: { offset: 8n, bytes: vault as never, encoding: "base58" } },
      ],
    })
    .send();
  return res.map((r) => ({ address: r.pubkey as Address, data: new Uint8Array(getBase64Encoder().encode(r.account.data[0])) }));
}

/** The params the program actually enforces (`Config.params`), or null before `init_config`. */
export async function fetchChainParams(): Promise<ProtocolParams | null> {
  const cfg = await perpsIx.fetchMaybeConfig(rpc(), await findConfig(ids), { commitment: "confirmed" });
  return cfg.exists ? { ...DEFAULT_PARAMS, ...cfg.data.params } : null;
}

const ORDER_KIND: Record<number, PaperOrderKind> = { 0: "market", 1: "market", 2: "close", 3: "decrease", 4: "limit" };

export async function fetchRealAccount(owner: string, known: ReadonlyMap<string, MarketSummary>): Promise<RealAccount> {
  const vault = await vaultChain.fetch(owner);
  const [poolAcct] = await Promise.all([perpsIx.fetchMaybePool(rpc(), await findPool(ids), { commitment: "confirmed" })]);
  const pool: RealPool | null = poolAcct.exists
    ? {
        equity: poolAcct.data.balance,
        locked: poolAcct.data.lockedNotional,
        absNetExposure: poolAcct.data.absNetExposure,
        borrowIndexX18: poolAcct.data.borrowIndexX18,
        lastAccrualSecs: poolAcct.data.lastAccrualTs,
      }
    : null;
  const empty: PaperAccount = { owner, balance: "0", positions: [], orders: [], trades: [] };
  if (!vault) return { vault: null, account: empty, pool };

  const v = toAddress(vault.address);
  const [posRaw, reqRaw, slotNow] = await Promise.all([
    byVault(new Uint8Array(perpsIx.POSITION_DISCRIMINATOR), v),
    byVault(new Uint8Array(perpsIx.REQUEST_DISCRIMINATOR), v),
    rpc().getSlot({ commitment: "confirmed" }).send(),
  ]);
  // accounts keep slots, the tables show times: estimate from the slot distance
  const nowSecs = Date.now() / 1000;
  const timeOfSlot = (slot: bigint) => Math.round(nowSecs - Number(slotNow > slot ? slotNow - slot : 0n) * SLOT_SECONDS_EST);
  const positions = posRaw.map((r) => ({ address: r.address, d: perpsIx.getPositionDecoder().decode(r.data) }));
  const requests = reqRaw.map((r) => ({ address: r.address, d: perpsIx.getRequestDecoder().decode(r.data) }));

  // market account -> token mint and decimals
  const marketAddrs = [...new Set([...positions.map((p) => p.d.market), ...requests.map((r) => r.d.market)])];
  const markets = marketAddrs.length ? await perpsIx.fetchAllMaybeMarket(rpc(), marketAddrs, { commitment: "confirmed" }) : [];
  const mintOf = new Map<string, { mint: string; decimals: number }>();
  markets.forEach((m) => {
    if (m.exists) mintOf.set(m.address, { mint: m.data.tokenMint, decimals: m.data.decimals });
  });
  const sym = (mint: string) => known.get(mint)?.symbol ?? `${mint.slice(0, 4)}…`;

  const outPositions: PositionLike[] = positions
    .filter((p) => p.d.size > 0n && mintOf.has(p.d.market))
    .map((p) => {
      const m = mintOf.get(p.d.market)!;
      const lev = p.d.initialCollateral > 0n ? Number((p.d.entryNotional + p.d.initialCollateral / 2n) / p.d.initialCollateral) : 1;
      return {
        id: p.address,
        mint: m.mint,
        symbol: sym(m.mint),
        side: sideName(p.d.side),
        leverage: Math.max(1, lev),
        size: p.d.size.toString(),
        entryPriceX18: p.d.entryPriceX18.toString(),
        collateral: p.d.collateral.toString(),
        initialCollateral: p.d.initialCollateral.toString(),
        entryNotional: p.d.entryNotional.toString(),
        borrowIndexX18: p.d.borrowIndexX18.toString(),
        decimals: m.decimals,
        tp: p.d.tpX18 > 0n ? p.d.tpX18.toString() : null,
        sl: p.d.slX18 > 0n ? p.d.slX18.toString() : null,
        openedAt: timeOfSlot(p.d.openedSlot),
        lMax: p.d.lMax,
      };
    });

  const outOrders: PaperOrder[] = requests
    .filter((r) => mintOf.has(r.d.market))
    .map((r) => {
      const m = mintOf.get(r.d.market)!;
      const kind = ORDER_KIND[r.d.kind as number] ?? "market";
      return {
        id: r.address,
        mint: m.mint,
        symbol: sym(m.mint),
        kind,
        side: sideName(r.d.side),
        collateral: r.d.collateral.toString(),
        leverage: Number(r.d.leverage),
        priceX18: r.d.priceX18.toString(),
        tp: r.d.tpX18 > 0n ? r.d.tpX18.toString() : null,
        sl: r.d.slX18 > 0n ? r.d.slX18.toString() : null,
        reduceOnly: kind === "close" || kind === "decrease",
        createdSlot: r.d.createdSlot.toString(),
        createdAt: timeOfSlot(r.d.createdSlot),
        state: "pending",
        reason: null,
        positionId: kind === "close" || kind === "decrease" ? r.d.position : null,
        fractionE9: kind === "decrease" ? r.d.fractionE9.toString() : null,
      };
    });

  return { vault, account: { owner, balance: vault.balance.toString(), positions: outPositions, orders: outOrders, trades: [] }, pool };
}

/**
 * The expected fill from the market's on-chain price buffer: the worse for the trader of the newest spot
 * and the TWAP (the program reads the live pool at fill time, so this is the closest estimate).
 */
export async function chainFillX18(mint: string, side: "long" | "short", isOpen: boolean, params: ProtocolParams): Promise<bigint | null> {
  try {
    const prices = await findPrices(ids, await findMarket(ids, toAddress(mint)));
    const [acct, slot] = await Promise.all([
      perpsIx.fetchMaybePriceBuffer(rpc(), prices, { commitment: "confirmed" }),
      rpc().getSlot({ commitment: "confirmed" }).send(),
    ]);
    if (!acct.exists) return null;
    const o = readOracle(PriceBuffer.from(bufferSamples(acct.data)), slot, params);
    return o ? fillPriceX18(side, isOpen, spotForFill(o), o.twap.priceX18) : null;
  } catch {
    return null;
  }
}

/** thyris-perps errors (docs/programs.md §4) in the interface's words; codes shared with the vault CPI path noted. */
export function explainPerpsError(code: number): string | undefined {
  const m: Record<number, string> = {
    6003: "Recovery is running on this vault, so new positions are paused.",
    6004: "New positions are paused right now. Closing still works.",
    6005: "Trading is paused right now. Closing still works.",
    6006: "Not enough free margin in your vault.",
    6015: "This market only allows closing right now.",
    6017: "Price data is catching up. Try again in a few seconds.",
    6018: "Price data is catching up. Try again in a few seconds.",
    6020: "Recovery is running on this vault, so new positions are paused.",
    6022: "That margin is outside the allowed range.",
    6023: "That leverage is above this market's limit.",
    6024: "That size is above what the pool takes on this market right now.",
    6034: "There is nothing to close.",
    6036: "That price is not valid.",
    6037: "That size is too small.",
  };
  return m[code];
}

const send = (ixs: Parameters<typeof sendWithWallet>[0], computeUnits: number) => sendWithWallet(ixs, { computeUnits, explain: explainPerpsError });

/** Client-chosen request id: unique per vault while the request is alive. */
function newRequestId(): bigint {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return new DataView(b.buffer).getBigUint64(0, true) & ((1n << 63n) - 1n);
}

export interface RealOpen {
  owner: string;
  mint: string;
  side: "long" | "short";
  kind: "market" | "limit";
  collateral: bigint;
  leverage: number;
  /** acceptable price (market) or trigger level (limit), X18 */
  priceX18: bigint;
  tpX18: bigint | null;
  slX18: bigint | null;
}

export async function openReal(o: RealOpen): Promise<string> {
  const owner = toAddress(o.owner);
  const vault = await vaultPda(owner);
  const market = await findMarket(ids, toAddress(o.mint));
  const requestId = newRequestId();
  const ix = vaultIx.getTransferToPerpsInstruction(
    {
      ownerWallet: walletSigner(o.owner),
      vault,
      perpsConfig: await findConfig(ids),
      market,
      position: await findPosition(ids, vault, market, o.side),
      request: await findRequest(ids, vault, requestId),
      perpsProgram: ids.perps,
      action: o.kind === "limit" ? vaultIx.PerpsAction.LimitOpen : vaultIx.PerpsAction.Open,
      requestId,
      side: o.side === "long" ? vaultIx.PerpsSide.Long : vaultIx.PerpsSide.Short,
      collateral: o.collateral,
      leverage: BigInt(o.leverage),
      priceX18: o.priceX18,
      tpX18: o.tpX18 ?? 0n,
      slX18: o.slX18 ?? 0n,
    },
    { programAddress: ids.vault },
  );
  await send([ix], 40_000);
  return (await findRequest(ids, vault, requestId)) as string;
}

/** Close all (fractionE9 undefined) or part of a position; the keeper fills at the TWAP within `acceptableX18`. */
export async function closeReal(o: { owner: string; position: PaperPosition; fractionE9?: bigint; acceptableX18: bigint }): Promise<string> {
  const owner = toAddress(o.owner);
  const vault = await vaultPda(owner);
  const market = await findMarket(ids, toAddress(o.position.mint));
  const requestId = newRequestId();
  const request = await findRequest(ids, vault, requestId);
  const common = { ownerWallet: walletSigner(o.owner), vault, market, position: toAddress(o.position.id), request, requestId, acceptablePriceX18: o.acceptableX18 };
  const ix =
    o.fractionE9 !== undefined
      ? perpsIx.getRequestDecreaseInstruction({ ...common, fractionE9: o.fractionE9 }, { programAddress: ids.perps })
      : perpsIx.getRequestCloseInstruction(common, { programAddress: ids.perps });
  await send([ix], 30_000);
  return request;
}

export async function setTpSlReal(o: { owner: string; position: PaperPosition; tpX18: bigint | null; slX18: bigint | null }): Promise<void> {
  const vault = await vaultPda(o.owner);
  const ix = perpsIx.getSetTpSlInstruction(
    { ownerWallet: walletSigner(o.owner), vault, position: toAddress(o.position.id), tpX18: o.tpX18 ?? 0n, slX18: o.slX18 ?? 0n },
    { programAddress: ids.perps },
  );
  await send([ix], 10_000);
}

export async function cancelLimitReal(o: { owner: string; order: PaperOrder }): Promise<void> {
  const vault = await vaultPda(o.owner);
  const ix = perpsIx.getCancelTriggerInstruction({ ownerWallet: walletSigner(o.owner), vault, request: toAddress(o.order.id) }, { programAddress: ids.perps });
  await send([ix], 15_000);
}

export { toSide };
