"use client";

import type { MarketSummary, MarketTab } from "@thyris/core";
import Link from "next/link";
import { useState } from "react";
import { pct, toneOf, usdCompact } from "@/lib/numbers";
import { useSession } from "@/lib/session";
import { useMarkets } from "@/lib/useLiveMarkets";
import { Button } from "@/ui/Button";
import { Price } from "@/ui/Num";
import { Sparkline } from "@/ui/Sparkline";
import { TokenIcon } from "@/ui/TokenIcon";
import { LevTag, StatusTag, TABS, useLate, useSpark } from "./bits";

function Row({ m, selected }: { m: MarketSummary; selected: boolean }) {
  const { unit } = useSession();
  const [ref, pts] = useSpark(m.mint);
  return (
    <li ref={ref}>
      <Link href={`/app/${m.mint}`} prefetch={false} aria-current={selected ? "page" : undefined} className="t-mrow">
        <TokenIcon mint={m.mint} image={m.image} size={30} />
        <span className="nm">
          <b className="sym">{m.symbol}</b>
          <span className="meta">
            <LevTag lMax={m.lMax} />
            {m.status === "active" ? <small className="num">{usdCompact(m.marketCapUsd)} MC</small> : <StatusTag status={m.status} />}
          </span>
        </span>
        <Sparkline points={pts} width={48} height={22} className="sp" />
        <span className="px">
          <Price value={unit === "usd" ? m.priceUsd : m.priceSol} prefix={unit === "usd" ? "$" : ""} className="num" />
          <small className={`num ${toneOf(m.change24h)}`}>{pct(m.change24h)}</small>
        </span>
      </Link>
    </li>
  );
}

function SkeletonRows() {
  return (
    <ul className="t-mskel" aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <li key={i}>
          <span className="skel c" />
          <span className="skel a" />
          <span className="skel b" />
        </li>
      ))}
    </ul>
  );
}

function ListBody({ tab, selected, onRetry }: { tab: MarketTab; selected: string | null; onRetry: () => void }) {
  const { trending } = useSession();
  const fromSession = tab === "trending" && trending.length > 0;
  const own = useMarkets(tab, 60, !fromSession);
  const res: typeof own = fromSession ? { state: "ready", data: { items: trending.slice(0, 60), solUsd: 0 } } : own;
  const late = useLate(res.state === "loading");
  if (res.state === "loading") return late ? <p className="t-empty">Loading markets…</p> : <SkeletonRows />;
  if (res.state === "error")
    return (
      <div className="t-empty">
        <p>Markets are loading slowly. They appear here as soon as the price feed answers.</p>
        <Button variant="quiet" size="sm" className="t-gap" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  if (res.data.items.length === 0) return <p className="t-empty">No markets pass the listing rules right now.</p>;
  return (
    <ul>
      {res.data.items.map((m) => (
        <Row key={m.mint} m={m} selected={m.mint === selected} />
      ))}
    </ul>
  );
}

/**
 * Left column (§4.1, after A6): real coin icons, name, leverage, price with subscript zeros, 24h and a
 * 24 h sparkline. Trending comes from the live session list; the other tabs load their own.
 */
export function MarketList({ selected, className = "" }: { selected: string | null; className?: string }) {
  const [tab, setTab] = useState<MarketTab>("trending");
  const { unit } = useSession();
  const [retry, setRetry] = useState(0);
  return (
    <section aria-label="Markets" className={`t-panel t-mlist ${className}`}>
      <div className="t-mlist-head">
        <h2>Markets</h2>
        <Link href="/app/markets" className="t-link">
          See all
        </Link>
      </div>
      <div role="tablist" aria-label="Sort markets" className="t-tabs t-mlist-tabs">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className="t-tab" onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="t-mlist-cols t-label" aria-hidden="true">
        <span>Market</span>
        <span>Price {unit === "usd" ? "USD" : "SOL"} / 24h</span>
      </div>
      <div className="t-mlist-body scroll-quiet">
        <ListBody key={`${tab}:${retry}`} tab={tab} selected={selected} onRetry={() => setRetry((n) => n + 1)} />
      </div>
    </section>
  );
}
