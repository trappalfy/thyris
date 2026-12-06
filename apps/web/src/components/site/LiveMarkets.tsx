"use client";

import { formatPct, formatPrice, type MarketSummary } from "@thyris/core";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useMarkets, useTopMarketSeries } from "@/lib/useLiveMarkets";
import { env } from "@/lib/env";
import { LevBadge } from "../ui/LevBadge";
import { TokenIcon } from "../ui/TokenIcon";

/** S2 Live markets: 8 trending markets from the indexer, skeletons until data arrives. */
export function LiveMarkets() {
  const res = useMarkets("trending", 40);
  const items = res.state === "ready" ? res.data.items.filter((m) => m.lMax > 0).slice(0, 8) : [];
  return (
    <section id="markets" aria-labelledby="markets-title" className="relative scroll-mt-16 border-t border-line">
      <MarketsLine />
      <div className="mx-auto max-w-[1320px] px-5 pb-24 pt-20 sm:px-8 md:pt-28">
        <div className="grid gap-8 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] md:gap-16">
          <div>
            <h2 id="markets-title" className="text-[clamp(2rem,4vw,3.2rem)] font-light leading-[1.05] tracking-[-0.02em]">
              Live markets
            </h2>
            <p className="mt-5 max-w-[30rem] text-[16px] leading-[1.6] text-text-2">
              Any token that has moved to a PumpSwap pool and holds enough liquidity can be traded. Leverage follows the
              depth of its pool: 3x, 5x or 10x.
            </p>
            <Link href={env.appLive ? "/app" : "/app"} className="btn-quiet mt-8">
              See all markets
            </Link>
          </div>
          <div>
            <div className="grid grid-cols-[1fr_auto_auto] items-center gap-x-6 border-b border-line pb-2 text-[12px] text-text-3">
              <span>Market</span>
              <span className="text-right">Price, SOL</span>
              <span className="w-[4.5rem] text-right">24h</span>
            </div>
            <ul aria-busy={res.state === "loading"}>
              {res.state === "loading" && Array.from({ length: 8 }, (_, i) => <RowSkeleton key={i} />)}
              {res.state === "error" && <Empty text="Live prices are not reachable right now. They return as soon as the feed does." />}
              {res.state === "ready" && items.length === 0 && <Empty text="No market meets the liquidity bar at this moment." />}
              {items.map((m) => (
                <MarketRow key={m.mint} m={m} />
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

function MarketRow({ m }: { m: MarketSummary }) {
  return (
    <li>
      <Link
        href={`/app/${m.mint}`}
        className="grid grid-cols-[1fr_auto_auto] items-center gap-x-6 border-b border-line py-3.5 transition-colors hover:bg-panel/60"
      >
        <span className="flex min-w-0 items-center gap-3">
          <TokenIcon src={m.image} symbol={m.symbol} size={30} />
          <span className="min-w-0">
            <span className="flex items-center gap-2">
              <span className="truncate text-[15px] text-text">{m.symbol}</span>
              <LevBadge lMax={m.lMax} />
            </span>
            <span className="block truncate text-[12.5px] text-text-3">{m.name}</span>
          </span>
        </span>
        <span className="num text-right font-mono text-[14px] text-text">{formatPrice(m.priceSol)}</span>
        <span className={`num w-[4.5rem] text-right font-mono text-[13px] ${m.change24h >= 0 ? "text-long" : "text-short"}`}>
          {formatPct(m.change24h)}
        </span>
      </Link>
    </li>
  );
}

function RowSkeleton() {
  return (
    <li className="grid grid-cols-[1fr_auto_auto] items-center gap-x-6 border-b border-line py-3.5" aria-hidden="true">
      <span className="flex items-center gap-3">
        <span className="skeleton h-[30px] w-[30px] rounded-full" />
        <span>
          <span className="skeleton block h-3.5 w-20" />
          <span className="skeleton mt-1.5 block h-3 w-28" />
        </span>
      </span>
      <span className="skeleton h-3.5 w-16" />
      <span className="skeleton h-3.5 w-[4.5rem]" />
    </li>
  );
}

function Empty({ text }: { text: string }) {
  return <li className="py-10 text-[14px] text-text-3">{text}</li>;
}

/**
 * The price line from the hero window continues across the top of this section:
 * same market, same data, drawn once when the section comes into view.
 */
function MarketsLine() {
  const series = useTopMarketSeries(120);
  const ref = useRef<SVGPathElement>(null);
  const [shown, setShown] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && setShown(true), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const vals = series?.values ?? [];
  let d = "";
  if (vals.length > 1) {
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const span = hi - lo || 1;
    d = vals
      .map((v, i) => `${i ? "L" : "M"}${((i / (vals.length - 1)) * 1000).toFixed(1)} ${(52 - ((v - lo) / span) * 44).toFixed(1)}`)
      .join(" ");
  }
  return (
    <div ref={wrap} aria-hidden="true" className="pointer-events-none absolute inset-x-0 -top-px h-16 overflow-hidden">
      {d && (
        <svg viewBox="0 0 1000 60" preserveAspectRatio="none" className="h-full w-full">
          <path
            ref={ref}
            d={d}
            fill="none"
            stroke="#C4E4E1"
            strokeWidth="1.4"
            vectorEffect="non-scaling-stroke"
            pathLength={1}
            strokeDasharray="1"
            strokeDashoffset={shown ? 0 : 1}
            style={{ transition: "stroke-dashoffset 1.6s cubic-bezier(.33,0,.2,1)", opacity: 0.85 }}
          />
        </svg>
      )}
    </div>
  );
}
