"use client";

import { formatPct, formatPrice, formatSolCompact, formatUsdCompact, type MarketTab } from "@thyris/core";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMarkets } from "@/lib/useLiveMarkets";
import { LevBadge } from "../ui/LevBadge";
import { TokenIcon } from "../ui/TokenIcon";
import { useSession } from "./AppProvider";
import { StatusTag, TABS } from "./MarketsPanel";

const pct = (v: number) => <span className={v >= 0 ? "text-long" : "text-short"}>{formatPct(v)}</span>;

/** All markets (Markets tab). Rows open the market. */
export function MarketsTable() {
  const [tab, setTab] = useState<MarketTab>("trending");
  const res = useMarkets(tab, 200);
  const { unit } = useSession();
  const router = useRouter();
  const TH = "px-3 py-2.5 text-left text-[12px] font-normal text-text-3 whitespace-nowrap";
  return (
    <div className="mx-auto flex w-full max-w-[1400px] min-h-0 flex-1 flex-col p-2">
      <section className="flex min-h-0 flex-1 flex-col rounded-[6px] border border-line bg-panel">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pb-3 pt-4">
          <div>
            <h1 className="text-[17px] text-text">Markets</h1>
            <p className="mt-0.5 text-[13px] text-text-3">Tokens on PumpSwap with enough liquidity. Leverage follows the depth of each pool.</p>
          </div>
          <div role="tablist" aria-label="Sort markets" className="flex gap-1">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`rounded-[4px] border px-2.5 py-1 text-[13px] ${tab === t.id ? "border-line-strong bg-panel-2 text-text" : "border-transparent text-text-3 hover:text-text-2"}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-auto">
          {res.state === "loading" && <div className="skeleton mx-4 mb-4 h-64 opacity-40" aria-hidden="true" />}
          {res.state === "error" && <p className="px-4 py-8 text-[13.5px] text-text-3">Markets are loading slowly. They will appear here as soon as the feed answers.</p>}
          {res.state === "ready" && (
            <table className="w-full text-[13px]">
              <thead className="sticky top-0 border-b border-line bg-panel">
                <tr>
                  <th className={TH}>Market</th>
                  <th className={`${TH} text-right`}>Price</th>
                  <th className={`${TH} hidden text-right sm:table-cell`}>1h</th>
                  <th className={`${TH} text-right`}>24h</th>
                  <th className={`${TH} hidden text-right md:table-cell`}>24h volume</th>
                  <th className={`${TH} hidden text-right md:table-cell`}>Market cap</th>
                  <th className={`${TH} hidden text-right lg:table-cell`}>Liquidity</th>
                </tr>
              </thead>
              <tbody className="num font-mono">
                {res.data.items.map((m) => (
                  <tr
                    key={m.mint}
                    onClick={() => router.push(`/app/${m.mint}`)}
                    className="cursor-pointer border-b border-line/60 last:border-0 hover:bg-panel-2/60"
                  >
                    <td className="px-3 py-2.5">
                      <a href={`/app/${m.mint}`} onClick={(e) => e.preventDefault()} className="flex items-center gap-3 font-sans">
                        <TokenIcon src={m.image} symbol={m.symbol} size={28} />
                        <span className="min-w-0">
                          <span className="flex items-center gap-1.5">
                            <span className="text-[14px] text-text">{m.symbol}</span>
                            <LevBadge lMax={m.lMax} />
                            <StatusTag status={m.status} />
                          </span>
                          <span className="block max-w-[180px] truncate text-[12px] text-text-3">{m.name}</span>
                        </span>
                      </a>
                    </td>
                    <td className="px-3 py-2.5 text-right text-text">
                      {unit === "usd" ? "$" : ""}
                      {formatPrice(unit === "usd" ? m.priceUsd : m.priceSol)}
                    </td>
                    <td className="hidden px-3 py-2.5 text-right sm:table-cell">{pct(m.change1h)}</td>
                    <td className="px-3 py-2.5 text-right">{pct(m.change24h)}</td>
                    <td className="hidden px-3 py-2.5 text-right text-text-2 md:table-cell">{formatUsdCompact(m.volume24hUsd)}</td>
                    <td className="hidden px-3 py-2.5 text-right text-text-2 md:table-cell">{formatUsdCompact(m.marketCapUsd)}</td>
                    <td className="hidden px-3 py-2.5 text-right text-text-2 lg:table-cell">{formatSolCompact(m.liquiditySol)} SOL</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {res.state === "ready" && res.data.items.length === 0 && <p className="px-4 py-8 text-[13.5px] text-text-3">No markets pass the listing rules right now.</p>}
        </div>
      </section>
    </div>
  );
}
