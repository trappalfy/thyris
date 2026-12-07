"use client";

import type { MarketSummary } from "@thyris/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { pct, toneOf, usdCompact } from "@/lib/numbers";
import { ButtonLink } from "@/ui/Button";
import { Price } from "@/ui/Num";
import { Reveal } from "@/ui/Reveal";
import { Sparkline } from "@/ui/Sparkline";
import { TokenIcon } from "@/ui/TokenIcon";
import { activeMarkets, byTab, type HomeTab } from "./stats";
import { useHomeMarkets, useSparks } from "./useHomeMarkets";

const TABS: { id: HomeTab; label: string }[] = [
  { id: "trending", label: "Trending" },
  { id: "gainers", label: "Gainers" },
  { id: "new", label: "New" },
];
const ROWS = 8;

function useAgo(at: number) {
  const [now, setNow] = useState(at);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 60 ? `${s}S` : s < 3600 ? `${Math.floor(s / 60)}M` : `${Math.floor(s / 3600)}H`;
}

/** "Open now." (§3.3): the live market table, Trending · Gainers · New. */
export function Markets({ sparks: initialSparks }: { sparks: Record<string, number[]> }) {
  const { items, at } = useHomeMarkets();
  const [tab, setTab] = useState<HomeTab>("trending");
  const active = useMemo(() => (items ? activeMarkets(items) : []), [items]);
  const rows = useMemo(() => byTab(active, tab).slice(0, ROWS), [active, tab]);
  const sparks = useSparks(
    rows.map((r) => r.mint),
    initialSparks,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const sel = selected && rows.some((r) => r.mint === selected) ? selected : rows[0]?.mint;
  const ago = useAgo(at);

  return (
    <section id="markets" className="sec" aria-labelledby="markets-title">
      <Reveal className="sec-in">
        <div className="mk-head">
          <h2 id="markets-title" className="h2 display">
            Open now.
          </h2>
          {items && (
            <p className="mk-meta label" aria-live="off">
              {active.length} MARKETS · UPDATED {ago} AGO
            </p>
          )}
        </div>
        <div className="mk-tabs" role="tablist" aria-label="Sort markets">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className="mk-tab">
              {t.label}
            </button>
          ))}
        </div>

        {rows.length === 0 ? (
          <p className="mk-empty">Nothing is moving enough right now. A market opens when a token&apos;s pool is deep enough.</p>
        ) : (
          <div className="mk-table" role="table" aria-label="Open markets">
            <div className="mk-cols" role="row">
              <span role="columnheader">#</span>
              <span role="columnheader">TOKEN</span>
              <span role="columnheader">PRICE</span>
              <span role="columnheader">24H</span>
              <span role="columnheader">VOLUME 24H</span>
              <span role="columnheader">LAST 24H</span>
              <span role="columnheader" className="sr-only">
                Trade
              </span>
            </div>
            {rows.map((m, i) => (
              <Row key={m.mint} m={m} i={i} on={m.mint === sel} spark={sparks[m.mint]} onHover={() => setSelected(m.mint)} />
            ))}
          </div>
        )}
        <div className="mk-foot">
          <ButtonLink variant="quiet" href="/app/markets">
            See all markets
          </ButtonLink>
        </div>
      </Reveal>
    </section>
  );
}

function Row({ m, i, on, spark, onHover }: { m: MarketSummary; i: number; on: boolean; spark: number[] | undefined; onHover: () => void }) {
  const router = useRouter();
  const href = `/app/${m.mint}`;
  const tone = toneOf(m.change24h);
  // the line ends on the live price
  const points = spark && spark.length ? [...spark.slice(0, -1), m.priceSol] : undefined;
  return (
    <div
      role="row"
      className="mk-row"
      data-on={on ? "" : undefined}
      onMouseEnter={onHover}
      onFocus={onHover}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a")) return;
        router.push(href);
      }}
    >
      <span role="cell" className="mk-i num">
        {String(i + 1).padStart(2, "0")}
      </span>
      <span role="cell" className="mk-t">
        <TokenIcon mint={m.mint} image={m.image} size={38} />
        <span className="min-w-0">
          <Link href={href} className="mk-name">
            {m.symbol}
          </Link>
          <small>PUMPSWAP · UP TO {m.lMax}X</small>
        </span>
      </span>
      <span role="cell" className="mk-pr">
        <Price value={m.priceUsd} prefix="$" />
      </span>
      <span role="cell" className={`mk-ch num ${tone}`}>
        {pct(m.change24h)}
      </span>
      <span role="cell" className="mk-vo num">
        {usdCompact(m.volume24hUsd)}
      </span>
      <span role="cell" className="mk-sp">
        <Sparkline points={points} />
      </span>
      <span role="cell" className="mk-ac">
        <span className="mk-lev num">{m.lMax}x</span>
        <span className="mk-btns">
          <ButtonLink variant="long" size="sm" href={`${href}?side=long`} aria-label={`Long ${m.symbol}`}>
            Long
          </ButtonLink>
          <ButtonLink variant="short" size="sm" href={`${href}?side=short`} aria-label={`Short ${m.symbol}`}>
            Short
          </ButtonLink>
        </span>
      </span>
    </div>
  );
}
