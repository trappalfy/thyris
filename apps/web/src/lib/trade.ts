"use client";

import { acceptablePrice, type PaperOrder, type PaperPosition, type ProtocolParams, type Side } from "@thyris/core";
import { api } from "./api";
import { cancelLimitReal, chainFillX18, closeReal, openReal, setTpSlReal } from "./perps";
import { TxError } from "./tx";

/**
 * One trading interface for both modes. Test funds go to the indexer's paper engine; Real SOL builds
 * wallet transactions for thyris-vault / thyris-perps. Both return the id of the pending order
 * (paper order id or request account address) so the ticket can show "Waiting for fill".
 */
export interface OpenOrder {
  mint: string;
  side: Side;
  kind: "market" | "limit";
  collateral: bigint;
  leverage: number;
  /** slippage as an E9 fraction (market orders) */
  slippageE9: bigint;
  /** expected fill, X18 (market reference): the worse of spot and TWAP for this side */
  refX18: bigint;
  /** limit level, X18 */
  limitX18: bigint | null;
  tpX18: bigint | null;
  slX18: bigint | null;
}

export interface TradeApi {
  open(o: OpenOrder): Promise<string | null>;
  /** whole position when `fractionE9` is undefined */
  close(p: PaperPosition, o: { fractionE9?: bigint; refX18: bigint; slippageE9: bigint }): Promise<string | null>;
  cancel(order: PaperOrder): Promise<void>;
  setTpSl(p: PaperPosition, tpX18: bigint | null, slX18: bigint | null): Promise<void>;
}

export function paperTrade(owner: string): TradeApi {
  return {
    async open(o) {
      const r = await api.paperOpen({
        owner,
        mint: o.mint,
        side: o.side,
        kind: o.kind,
        collateral: o.collateral.toString(),
        leverage: o.leverage,
        ...(o.kind === "market" ? { slippageE9: o.slippageE9.toString() } : {}),
        ...(o.kind === "limit" && o.limitX18 ? { limitX18: o.limitX18.toString() } : {}),
        tpX18: o.tpX18?.toString() ?? null,
        slX18: o.slX18?.toString() ?? null,
      });
      return r.orderId;
    },
    async close(p, o) {
      const r = await api.paperClose({ owner, positionId: p.id, ...(o.fractionE9 !== undefined ? { fractionE9: o.fractionE9.toString() } : {}) });
      return r.orderId;
    },
    async cancel(order) {
      await api.paperCancel({ owner, orderId: order.id });
    },
    async setTpSl(p, tp, sl) {
      await api.paperTrigger({ owner, positionId: p.id, tpX18: tp?.toString() ?? null, slX18: sl?.toString() ?? null });
    },
  };
}

/** Slippage is measured from the expected on-chain fill; the indexer's figure is the fallback. */
async function reference(mint: string, side: Side, isOpen: boolean, fallback: bigint, params: ProtocolParams): Promise<bigint> {
  const ref = (await chainFillX18(mint, side, isOpen, params)) ?? fallback;
  if (ref <= 0n) throw new TxError("Price data is catching up. Try again in a few seconds.", "failed");
  return ref;
}

export function realTrade(owner: string, params: ProtocolParams): TradeApi {
  return {
    async open(o) {
      const priceX18 = o.kind === "limit" ? (o.limitX18 ?? 0n) : acceptablePrice(o.side, true, await reference(o.mint, o.side, true, o.refX18, params), o.slippageE9);
      return openReal({ owner, mint: o.mint, side: o.side, kind: o.kind, collateral: o.collateral, leverage: o.leverage, priceX18, tpX18: o.tpX18, slX18: o.slX18 });
    },
    async close(p, o) {
      const acceptableX18 = acceptablePrice(p.side, false, await reference(p.mint, p.side, false, o.refX18, params), o.slippageE9);
      return closeReal({ owner, position: p, ...(o.fractionE9 !== undefined ? { fractionE9: o.fractionE9 } : {}), acceptableX18 });
    },
    async cancel(order) {
      await cancelLimitReal({ owner, order });
    },
    async setTpSl(p, tp, sl) {
      await setTpSlReal({ owner, position: p, tpX18: tp, slX18: sl });
    },
  };
}

/** Slippage the trader set in the ticket (percent in localStorage), as an E9 fraction. Default 1%. */
export function storedSlippageE9(): bigint {
  const s = typeof window === "undefined" ? null : Number(localStorage.getItem("thyris:slippage"));
  const pct = s && s > 0 && s <= 5 ? s : 1;
  return BigInt(Math.round(pct * 1e7));
}
