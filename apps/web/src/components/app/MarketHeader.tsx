"use client";

import { formatPct, formatSolCompact, formatUsdCompact, lamportsToSol, shortAddress, type MarketDetail } from "@thyris/core";
import { useState } from "react";
import { fmtTokenPrice } from "@/lib/fmt";
import { LevBadge } from "../ui/LevBadge";
import { TokenIcon } from "../ui/TokenIcon";
import { useSession } from "./AppProvider";
import { StatusTag } from "./MarketsPanel";

function CopyMint({ mint }: { mint: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(mint).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        })
      }
      aria-label={done ? "Mint address copied" : "Copy mint address"}
      title={mint}
      className="flex items-center gap-1.5 font-mono text-[12px] text-text-3 hover:text-text-2"
    >
      {shortAddress(mint)}
      {done ? (
        <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : (
        <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="5" y="5" width="9" height="9" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path d="M11 3.5V3a1 1 0 00-1-1H3a1 1 0 00-1 1v7a1 1 0 001 1h.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
        </svg>
      )}
    </button>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-[96px] rounded-[6px] bg-panel-2/70 px-3 py-1.5">
      <div className="text-[11.5px] text-text-3">{label}</div>
      <div className="num font-mono text-[13.5px] text-text">{value}</div>
      {sub && <div className="num font-mono text-[11px] text-text-3">{sub}</div>}
    </div>
  );
}

export function MarketHeaderSkeleton() {
  return (
    <div className="flex items-center gap-3 px-1 py-1" aria-hidden="true">
      <span className="skeleton h-10 w-10 rounded-full" />
      <span>
        <span className="skeleton mb-2 block h-4 w-28" />
        <span className="skeleton block h-3 w-40" />
      </span>
    </div>
  );
}

/** Token header (§8.1): symbol, name, mint with copy, price, 24h, market cap, volume, pool depth. */
export function MarketHeader({ m }: { m: MarketDetail }) {
  const { unit, solUsd } = useSession();
  const depthSol = m.oracle ? lamportsToSol(BigInt(m.oracle.depthSafe)) : m.liquiditySol;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
      <div className="flex min-w-0 items-center gap-3">
        <TokenIcon src={m.image} symbol={m.symbol} size={40} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-[17px] text-text">{m.symbol}</h1>
            <LevBadge lMax={m.lMax} />
            <StatusTag status={m.status} />
          </div>
          <div className="flex items-center gap-2 text-[12.5px] text-text-3">
            <span className="max-w-[160px] truncate">{m.name}</span>
            <span className="h-3 w-px bg-line-strong" aria-hidden="true" />
            <CopyMint mint={m.mint} />
          </div>
        </div>
      </div>
      <div className="flex flex-col">
        <span className={`num font-mono text-[12px] ${m.change24h >= 0 ? "text-long" : "text-short"}`}>{formatPct(m.change24h)} 24h</span>
        <span className="num font-mono text-[22px] leading-tight text-text" aria-live="off">
          {fmtTokenPrice(m.priceSol, unit, solUsd)}
        </span>
      </div>
      <div className="flex flex-wrap gap-2 lg:ml-auto">
        <Stat label="Market cap" value={formatUsdCompact(m.marketCapUsd)} />
        <Stat label="24h volume" value={formatUsdCompact(m.volume24hUsd)} />
        <Stat label="Pool depth" value={`${formatSolCompact(depthSol)} SOL`} />
      </div>
    </div>
  );
}
