"use client";

import { formatPct, formatPrice, formatUsdCompact, type MarketSummary, type MarketTab } from "@thyris/core";
import Link from "next/link";
import { useState } from "react";
import { useMarkets } from "@/lib/useLiveMarkets";
import { LevBadge } from "../ui/LevBadge";
import { TokenIcon } from "../ui/TokenIcon";
import { useSession } from "./AppProvider";

export const TABS: { id: MarketTab; label: string }[] = [
  { id: "trending", label: "Trending" },
  { id: "gainers", label: "Gainers" },
  { id: "volume", label: "Volume" },
  { id: "new", label: "New" },
];

export function StatusTag({ status }: { status: MarketSummary["status"] }) {
  if (status === "active") return null;
  const label = status === "reduceOnly" ? "Reduce only" : status === "settling" ? "Settling" : "Closed";
  return <span className="rounded-[3px] border border-warn/40 px-1.5 text-[10.5px] leading-[16px] text-warn">{label}</span>;
}

function Row({ m, selected }: { m: MarketSummary; selected: boolean }) {
  const { unit } = useSession();
  const price = unit === "usd" ? m.priceUsd : m.priceSol;
  return (
    <li>
      <Link
        href={`/app/${m.mint}`}
        prefetch={false}
        aria-current={selected ? "page" : undefined}
        className={`flex items-center gap-3 rounded-[6px] border px-2.5 py-2 transition-colors ${
          selected ? "border-line-strong bg-panel-2" : "border-transparent hover:bg-panel-2/60"
        }`}
      >
        <TokenIcon src={m.image} symbol={m.symbol} size={34} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-[14px] text-text">{m.symbol}</span>
            <LevBadge lMax={m.lMax} />
            <StatusTag status={m.status} />
          </span>
          <span className="num block font-mono text-[11.5px] text-text-3">{formatUsdCompact(m.marketCapUsd)} MC</span>
        </span>
        <span className="text-right">
          <span className="num block font-mono text-[13px] text-text">
            {unit === "usd" ? "$" : ""}
            {formatPrice(price)}
          </span>
          <span className={`num block font-mono text-[11.5px] ${m.change24h >= 0 ? "text-long" : "text-short"}`}>{formatPct(m.change24h)}</span>
        </span>
      </Link>
    </li>
  );
}

function SkeletonRows({ n = 10 }: { n?: number }) {
  return (
    <ul className="flex flex-col gap-1 px-2" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <li key={i} className="flex items-center gap-3 px-2.5 py-2">
          <span className="skeleton h-[34px] w-[34px] rounded-full" />
          <span className="flex-1">
            <span className="skeleton mb-1.5 block h-3 w-20" />
            <span className="skeleton block h-2.5 w-14" />
          </span>
          <span>
            <span className="skeleton mb-1.5 block h-3 w-16" />
            <span className="skeleton ml-auto block h-2.5 w-10" />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Left column of the terminal (§8.1): markets with tabs and leverage badges. */
export function MarketsPanel({ selected, className = "" }: { selected: string | null; className?: string }) {
  const [tab, setTab] = useState<MarketTab>("trending");
  const { trending } = useSession();
  const fromSession = tab === "trending" && trending.length > 0;
  const own = useMarkets(tab, 60, !fromSession);
  const res: typeof own = fromSession ? { state: "ready", data: { items: trending.slice(0, 60), solUsd: 0 } } : own;
  return (
    <section aria-label="Markets" className={`flex min-h-0 flex-col rounded-[6px] border border-line bg-panel ${className}`}>
      <div className="flex items-center justify-between px-4 pb-2 pt-3.5">
        <h2 className="text-[15px] text-text">Markets</h2>
        <Link href="/app/markets" className="text-[12.5px] text-text-3 hover:text-text-2">
          See all
        </Link>
      </div>
      <div role="tablist" aria-label="Sort markets" className="flex gap-1 px-3 pb-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`rounded-[4px] border px-2.5 py-1 text-[13px] transition-colors ${
              tab === t.id ? "border-line-strong bg-panel-2 text-text" : "border-transparent text-text-3 hover:text-text-2"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto pb-2">
        {res.state === "loading" && <SkeletonRows />}
        {res.state === "error" && (
          <p className="px-4 py-6 text-[13.5px] text-text-3">Markets are loading slowly. They will appear here as soon as the feed answers.</p>
        )}
        {res.state === "ready" && res.data.items.length === 0 && (
          <p className="px-4 py-6 text-[13.5px] text-text-3">No markets pass the listing rules right now.</p>
        )}
        {res.state === "ready" && res.data.items.length > 0 && (
          <ul className="flex flex-col gap-0.5 px-2">
            {res.data.items.map((m) => (
              <Row key={m.mint} m={m} selected={m.mint === selected} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
