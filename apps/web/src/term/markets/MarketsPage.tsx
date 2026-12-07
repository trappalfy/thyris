"use client";

import type { MarketSummary, MarketTab } from "@thyris/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useContext, useMemo, useState } from "react";
import { pct, sol, toneOf, usdCompact } from "@/lib/numbers";
import { useSession } from "@/lib/session";
import { useMarkets } from "@/lib/useLiveMarkets";
import { ServerDesktop, useMedia } from "@/lib/useMedia";
import { Button } from "@/ui/Button";
import { Price } from "@/ui/Num";
import { Sparkline } from "@/ui/Sparkline";
import { TokenIcon } from "@/ui/TokenIcon";
import { LevTag, StatusTag, TABS, useLate, useSpark } from "./bits";

function filterBy(items: MarketSummary[], q: string): MarketSummary[] {
  const s = q.trim().toLowerCase();
  if (!s) return items;
  return items.filter((m) => m.symbol.toLowerCase().includes(s) || m.name.toLowerCase().includes(s) || m.mint.toLowerCase().startsWith(s));
}

function TableRow({ m }: { m: MarketSummary }) {
  const { unit } = useSession();
  const router = useRouter();
  const [ref, pts] = useSpark<HTMLTableRowElement>(m.mint);
  return (
    <tr ref={ref} onClick={() => router.push(`/app/${m.mint}`)}>
      <td>
        <Link href={`/app/${m.mint}`} prefetch={false} className="t-mcell" onClick={(e) => e.stopPropagation()}>
          <TokenIcon mint={m.mint} image={m.image} size={30} />
          <span>
            <span className="sym">
              <b>{m.symbol}</b>
              <LevTag lMax={m.lMax} />
              <StatusTag status={m.status} />
            </span>
            <small>{m.name}</small>
          </span>
        </Link>
      </td>
      <td className="sp">
        <Sparkline points={pts} width={96} height={28} />
      </td>
      <td>
        <Price value={unit === "usd" ? m.priceUsd : m.priceSol} prefix={unit === "usd" ? "$" : ""} />
      </td>
      <td className={toneOf(m.change1h)}>{pct(m.change1h)}</td>
      <td className={toneOf(m.change24h)}>{pct(m.change24h)}</td>
      <td className="t-muted">{usdCompact(m.volume24hUsd)}</td>
      <td className="t-muted">{usdCompact(m.marketCapUsd)}</td>
      <td className="t-muted">{sol(m.liquiditySol, 0)} SOL</td>
    </tr>
  );
}

function PhoneRow({ m }: { m: MarketSummary }) {
  const { unit } = useSession();
  const [ref, pts] = useSpark(m.mint);
  return (
    <li ref={ref}>
      <Link href={`/app/${m.mint}`} prefetch={false} className="t-mrow">
        <TokenIcon mint={m.mint} image={m.image} size={32} />
        <span className="nm">
          <span className="sym">
            <b>{m.symbol}</b>
            <LevTag lMax={m.lMax} />
          </span>
          <small className="num">
            {usdCompact(m.marketCapUsd)} MC · {usdCompact(m.volume24hUsd)} vol
          </small>
        </span>
        <Sparkline points={pts} width={52} height={22} className="sp" />
        <span className="px">
          <Price value={unit === "usd" ? m.priceUsd : m.priceSol} prefix={unit === "usd" ? "$" : ""} className="num" />
          <small className={`num ${toneOf(m.change24h)}`}>{pct(m.change24h)}</small>
        </span>
      </Link>
    </li>
  );
}

function Body({ tab, q, wide, onRetry }: { tab: MarketTab; q: string; wide: boolean; onRetry: () => void }) {
  const res = useMarkets(tab, 200);
  const { unit } = useSession();
  const items = useMemo(() => (res.state === "ready" ? filterBy(res.data.items, q) : []), [res, q]);
  const late = useLate(res.state === "loading");
  if (res.state === "loading") return late ? <p className="t-empty">Loading markets…</p> : <div className="skel t-mpage-skel" aria-hidden="true" />;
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
  if (items.length === 0) return <p className="t-empty">No market matches “{q.trim()}”. Paste a mint address in the search above to open it directly.</p>;
  if (!wide)
    return (
      <ul className="t-mpage-list">
        {items.map((m) => (
          <PhoneRow key={m.mint} m={m} />
        ))}
      </ul>
    );
  return (
    <table className="t-table t-mtable">
      <thead>
        <tr>
          <th>Market</th>
          <th>Last 24h</th>
          <th>Price {unit === "usd" ? "USD" : "SOL"}</th>
          <th>1h</th>
          <th>24h</th>
          <th>24h volume</th>
          <th>Market cap</th>
          <th>Pool depth</th>
        </tr>
      </thead>
      <tbody>
        {items.map((m) => (
          <TableRow key={m.mint} m={m} />
        ))}
      </tbody>
    </table>
  );
}

/** All markets (§8.1 Markets tab): live prices, change, volume, market cap and pool depth. Rows open the market. */
export function MarketsPage() {
  const [tab, setTab] = useState<MarketTab>("trending");
  const [q, setQ] = useState("");
  const [retry, setRetry] = useState(0);
  const wide = useMedia("(min-width: 768px)", useContext(ServerDesktop));
  return (
    <div className="t-page t-mpage">
      <header className="t-page-head">
        <div>
          <h1 className="display">Markets.</h1>
          <p>Tokens that moved to a PumpSwap pool and hold enough liquidity. Leverage follows the depth of each pool: 3x, 5x or 10x.</p>
        </div>
      </header>
      <div className="t-mpage-bar">
        <div role="tablist" aria-label="Sort markets" className="t-tabs">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className="t-tab" onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <label className="t-field t-mpage-filter">
          <span className="sr-only">Filter markets</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by name or mint" spellCheck={false} autoComplete="off" />
        </label>
      </div>
      <div className="t-mpage-body">
        <Body key={`${tab}:${retry}`} tab={tab} q={q} wide={wide} onRetry={() => setRetry((n) => n + 1)} />
      </div>
    </div>
  );
}
