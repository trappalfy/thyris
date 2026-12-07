"use client";

import { SLOT_SECONDS_EST, type MarketSummary, type ProtocolParams } from "@thyris/core";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { pct, priceText, toneOf } from "@/lib/numbers";
import { useStream } from "@/lib/stream";
import { Reveal } from "@/ui/Reveal";
import { TokenIcon } from "@/ui/TokenIcon";
import { slotsAsTime } from "./copy";
import { activeMarkets, byTab } from "./stats";
import { useHomeMarkets, useSparks } from "./useHomeMarkets";

const POINT_X = 0.68; // where the line ends, as in the reference (980 of 1440)

/** "Prices from the pool itself." (§3.5): one live price line that ends in a point with two leaders. */
export function Prices({ sparks: initialSparks, params }: { sparks: Record<string, number[]>; params: ProtocolParams }) {
  const { items } = useHomeMarkets();
  const market = useMemo(() => (items ? byTab(activeMarkets(items), "trending")[0] : undefined), [items]);
  const sparks = useSparks(market ? [market.mint] : [], initialSparks);
  const [live, setLive] = useState<{ mint: string; priceSol: number; priceUsd: number } | null>(null);
  useStream(market ? [`price:${market.mint}`] : [], (m) => {
    if (m.type === "price" && m.mint === market?.mint) setLive({ mint: m.mint, priceSol: m.priceSol, priceUsd: m.priceUsd });
  });
  const cur = live && live.mint === market?.mint ? live : market ? { priceSol: market.priceSol, priceUsd: market.priceUsd } : null;
  const series = market && sparks[market.mint] && cur ? [...sparks[market.mint]!.slice(0, -1), cur.priceSol] : null;

  const devPct = Number(params.maxDevE9) / 1e7; // E9 -> percent
  const window = Number(params.twapWindowSlots);
  const delay = Number(params.minDelaySlots);

  return (
    <section className="sec px-sec" aria-labelledby="prices-title">
      <Reveal className="sec-in">
        <h2 id="prices-title" className="h2 display">
          Prices from the pool itself.
        </h2>
      </Reveal>
      {series && series.length > 1 && market && cur ? (
        <PriceLine series={series} market={market} cur={cur} devPct={devPct} />
      ) : (
        <div className="px-empty" />
      )}
      <Reveal className="sec-in px-low">
        <p>
          Every market reads its price from the token&apos;s own PumpSwap pool and averages it over the last {window} Solana slots,{" "}
          {slotsAsTime(window, SLOT_SECONDS_EST)}. You request an order, and a keeper fills it a couple of slots later at the worse of the live
          price and that average, only while the two are within {devPct}% of each other. One big swap can&apos;t push your fill.
        </p>
        <ul className="px-facts label">
          <li>{window}-SLOT AVERAGE</li>
          <li>FILL {delay}+ SLOTS LATER</li>
          <li>{devPct}% MAX GAP</li>
        </ul>
      </Reveal>
    </section>
  );
}

function PriceLine({ series, market, cur, devPct }: { series: number[]; market: MarketSummary; cur: { priceSol: number; priceUsd: number }; devPct: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 1440, h: 520 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setBox({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { w, h } = box;
  const last = series[series.length - 1]!;
  const lo = Math.min(...series, last * (1 - devPct / 100));
  const hi = Math.max(...series, last * (1 + devPct / 100));
  // the point stays at the same height whatever the market did, so "long" and "short" always have
  // room; the line is scaled to fit above and below it
  const py = h * 0.5;
  const room = Math.min(hi > last ? (py - h * 0.06) / (hi - last) : Infinity, lo < last ? (h * 0.97 - py) / (last - lo) : Infinity);
  const scale = Number.isFinite(room) ? room : 1;
  const y = (v: number) => py - (v - last) * scale;
  const narrow = w < 768;
  const px = w * (narrow ? 0.55 : POINT_X);
  const xs = (i: number) => (i / (series.length - 1)) * px;
  const d = series.map((v, i) => `${i ? "L" : "M"}${xs(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const bandTop = y(last * (1 + devPct / 100));
  const bandBot = y(last * (1 - devPct / 100));
  const usd = cur.priceUsd;
  const lx = px + (narrow ? 18 : 0.035 * w); // where the words start

  return (
    <div ref={ref} className="px-line" style={{ ["--py" as string]: `${py}px`, ["--px" as string]: `${px}px`, ["--lx" as string]: `${lx}px` }}>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        <defs>
          <linearGradient id="px-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#C4E4E1" stopOpacity=".09" />
            <stop offset=".55" stopColor="#C4E4E1" stopOpacity="0" />
          </linearGradient>
        </defs>
        <rect x="0" y={bandTop} width={w} height={Math.max(1, bandBot - bandTop)} fill="#C4E4E1" opacity=".045" />
        <line x1="0" y1={py} x2={w} y2={py} stroke="#C4E4E1" strokeOpacity=".38" strokeDasharray="2 5" />
        <path d={`${d}L${px},${h}L0,${h}Z`} fill="url(#px-fill)" />
        <path d={d} fill="none" stroke="#C4E4E1" strokeWidth="1.6" strokeLinejoin="round" />
        <circle cx={px} cy={py} r="4" fill="#C4E4E1" />
        <circle cx={px} cy={py} r="11" fill="none" stroke="#C4E4E1" strokeOpacity=".35" />
        <path d={`M${px + 8} ${py - 8} L${lx - 10} ${py - 0.25 * h}`} stroke="#263935" />
        <path d={`M${px + 8} ${py + 8} L${lx - 10} ${py + 0.25 * h}`} stroke="#263935" />
      </svg>
      <span className="px-band label" style={{ top: narrow ? bandBot + 8 : bandTop - 22 }}>
        FILLS ONLY INSIDE THIS BAND
      </span>
      <Link href={`/app/${market.mint}`} className="px-coin">
        <span className="n">
          <TokenIcon mint={market.mint} image={market.image} size={22} />
          {market.symbol}
        </span>
        <span className="p num">
          {priceText(usd, "$")} · <b className={toneOf(market.change24h) || "up"}>{pct(market.change24h)}</b> 24h
        </span>
      </Link>
      <span className="px-tag num">{priceText(usd, "$")}</span>
      <div className="px-side px-long">
        <span className="w display">long</span>
        <span className="c">
          <kbd>L</kbd>if you think it keeps going
        </span>
      </div>
      <div className="px-side px-short">
        <span className="w display">short</span>
        <span className="c">
          <kbd>S</kbd>if you think it turns
        </span>
      </div>
    </div>
  );
}
