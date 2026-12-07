"use client";

import type { MarketSummary } from "@thyris/core";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { priceText, pct, toneOf } from "@/lib/numbers";
import { TokenIcon } from "@/ui/TokenIcon";
import { activeMarkets, CONFIG_MAX_LEVERAGE, maxLeverage, topByVolume } from "./stats";
import { useHomeMarkets } from "./useHomeMarkets";

/**
 * The four corner figures and the live price line (§3.2). Server-rendered from the ISR snapshot,
 * then kept current by the `markets` stream. No skeletons: without data the price line is simply absent.
 */
export function HeroLive({ fee }: { fee: string }) {
  const { items } = useHomeMarkets();
  const open = items ? activeMarkets(items).length : null;
  const lev = maxLeverage(items) ?? CONFIG_MAX_LEVERAGE;
  const top = useMemo(() => (items ? topByVolume(items, 5) : []), [items]);

  return (
    <>
      <div className="hero-stats">
        {open !== null && (
          <div className="hero-stat s1">
            <div className="v num">{open}</div>
            <div className="k">markets open</div>
          </div>
        )}
        <div className="hero-stat s2">
          <div className="v num">{lev}x</div>
          <div className="k">max leverage</div>
        </div>
        <div className="hero-stat s3">
          <div className="v num">{fee}</div>
          <div className="k">fee per trade</div>
        </div>
        <div className="hero-stat s4">
          <div className="v num">SOL</div>
          <div className="k">margin and payouts</div>
        </div>
      </div>
      {top.length > 0 && <Ticker markets={top} />}
    </>
  );
}

const ROTATE_MS = 4000;
const FADE_MS = 400;

function Ticker({ markets }: { markets: MarketSummary[] }) {
  const [mint, setMint] = useState(markets[0]!.mint);
  const [fading, setFading] = useState(false);
  // keep following the same coin when the list re-orders; fall back to the first
  const cur = markets.find((m) => m.mint === mint) ?? markets[0]!;

  useEffect(() => {
    if (markets.length < 2) return;
    let swap: ReturnType<typeof setTimeout>;
    const t = setInterval(() => {
      setFading(true);
      swap = setTimeout(() => {
        setMint((prev) => {
          const i = markets.findIndex((m) => m.mint === prev);
          return markets[(i + 1) % markets.length]!.mint;
        });
        setFading(false);
      }, FADE_MS / 2);
    }, ROTATE_MS);
    return () => {
      clearInterval(t);
      clearTimeout(swap);
    };
  }, [markets]);

  const tone = toneOf(cur.change24h);
  return (
    <Link href={`/app/${cur.mint}`} className="hero-tick" aria-label={`${cur.symbol}, ${priceText(cur.priceUsd, "$")}, ${pct(cur.change24h)} in 24 hours. Open in the app`}>
      <i aria-hidden="true" />
      <span className="hero-tick-body" data-fading={fading ? "" : undefined} key={cur.mint}>
        <TokenIcon mint={cur.mint} image={cur.image} size={20} />
        <span className="hero-tick-name">{cur.symbol}</span>
        <span className="m num">
          {priceText(cur.priceUsd, "$")} <b className={tone === "down" ? "down" : "up"}>{pct(cur.change24h)}</b>
        </span>
      </span>
    </Link>
  );
}
