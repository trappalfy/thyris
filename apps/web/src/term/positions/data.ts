"use client";

import { formatUsd, type CloseReasonLabel, type PaperTrade } from "@thyris/core";
import { useMemo } from "react";
import { ApiError } from "@/lib/api";
import { sol } from "@/lib/numbers";
import { accountTotals, viewPosition, type PositionView } from "@/lib/positions";
import { useSession } from "@/lib/session";
import { TxError } from "@/lib/tx";
import { useMarketDetails } from "@/lib/useMarket";

// ---------------------------------------------------------------- hooks

/** Positions of the current mode (Test funds or the vault on chain) with live marks, PnL and liquidation prices. */
export function usePositionViews(): PositionView[] {
  const { account, accountPool, params } = useSession();
  const positions = useMemo(() => account?.positions ?? [], [account]);
  const mints = useMemo(() => positions.map((p) => p.mint), [positions]);
  const details = useMarketDetails(mints);
  const index = accountPool && accountPool.borrowIndexX18 > 0n ? accountPool.borrowIndexX18 : null;
  return useMemo(
    () => positions.map((p) => viewPosition(p, details.get(p.mint)?.detail, index, params)),
    [positions, details, index, params],
  );
}

/** True while a close or reduce order for the position is waiting to fill. */
export function useClosing(): (positionId: string) => boolean {
  const { account } = useSession();
  return (positionId: string) =>
    Boolean(account?.orders.some((o) => o.positionId === positionId && o.state === "pending" && (o.kind === "close" || o.kind === "decrease")));
}

const NONE: string[] = [];

/** Coin image for a mint: the trending list first, then any market detail already being polled. */
export function useImageOf(): (mint: string) => string | null {
  const { known } = useSession();
  const details = useMarketDetails(NONE);
  return (mint: string) => known.get(mint)?.image ?? details.get(mint)?.detail?.image ?? null;
}

export interface Figures {
  /** lamports */
  equity: bigint;
  available: bigint;
  marginUsed: bigint;
  /** SOL; null when a position has no mark yet */
  unrealisedSol: number | null;
}

/** Equity, available, margin used and unrealised PnL of the current mode. null until the account loads. */
export function useAccountFigures(views: PositionView[]): Figures | null {
  const { mode, account, vault } = useSession();
  return useMemo(() => {
    if (!account) return null;
    if (mode === "real" && !vault) return { equity: 0n, available: 0n, marginUsed: 0n, unrealisedSol: 0 };
    const t = accountTotals(BigInt(account.balance), views);
    const unrealisedSol = views.some((v) => v.pnlSol === null) ? null : views.reduce((s, v) => s + (v.pnlSol ?? 0), 0);
    return { ...t, unrealisedSol };
  }, [account, mode, vault, views]);
}

// ---------------------------------------------------------------- labels

const REASON_TEXT: Record<CloseReasonLabel, string> = {
  You: "Closed by you",
  TP: "Take profit",
  SL: "Stop loss",
  Liquidated: "Liquidated",
  Settled: "Settled",
  "Profit cap": "Profit cap",
};

export function tradeLabel(t: PaperTrade): string {
  if (t.action === "open") return "Opened";
  if (t.action === "increase") return "Increased";
  if (t.action === "liquidation") return "Liquidated";
  if (t.action === "decrease") return t.reason && t.reason !== "You" ? REASON_TEXT[t.reason] : "Reduced";
  return t.reason ? REASON_TEXT[t.reason] : "Closed";
}

export const failText = (e: unknown, fallback: string) => (e instanceof ApiError || e instanceof TxError ? e.message : fallback);

// ---------------------------------------------------------------- numbers

/** "Dec 7, 14:03" */
export const when = (unix: number) =>
  new Date(unix * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

export const solText = (v: number | null | undefined, digits = 4) => sol(v, digits);

export function signedSol(v: number | null | undefined, digits = 4): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  return `${v > 0 ? "+" : ""}${sol(v, digits)}`;
}

/** USD value of a SOL amount at the live SOL price, or null when the price is not known. */
export function usdText(solAmount: number | null | undefined, solUsd: number, signed = false): string | null {
  if (solAmount === null || solAmount === undefined || !Number.isFinite(solAmount) || !solUsd) return null;
  const u = solAmount * solUsd;
  const sign = u < 0 ? "-" : signed && u > 0 ? "+" : "";
  return `${sign}${formatUsd(Math.abs(u))}`;
}

/** Token counts: 4.52m, 812k, 96.4 */
export function tokensText(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}b`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(2)}m`;
  if (a >= 1e4) return `${(n / 1e3).toFixed(1)}k`;
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** A typed-in price without exponent notation, six significant digits, trailing zeros trimmed. */
export function plainNumber(x: number): string {
  if (!Number.isFinite(x) || x <= 0) return "";
  const lead = Math.max(0, -Math.floor(Math.log10(x)));
  const s = x.toFixed(Math.min(20, lead + 5));
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
