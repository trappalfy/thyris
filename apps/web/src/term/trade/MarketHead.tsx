"use client";

import { lamportsToSol, priceX18ToSolPerToken, shortAddress, type MarketDetail } from "@thyris/core";
import { useState } from "react";
import { pct, sol, toneOf, usdCompact } from "@/lib/numbers";
import { useSession } from "@/lib/session";
import { Price } from "@/ui/Num";
import { TokenIcon } from "@/ui/TokenIcon";
import { LevTag, StatusTag } from "../markets/bits";

function CopyMint({ mint }: { mint: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="t-copy num"
      title={mint}
      aria-label={`${shortAddress(mint)}, ${done ? "copied" : "copy mint address"}`}
      onClick={() =>
        void navigator.clipboard.writeText(mint).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        })
      }
    >
      {shortAddress(mint)}
      <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
        {done ? (
          <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <>
            <rect x="5" y="5" width="9" height="9" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <path d="M11 3.5V3a1 1 0 00-1-1H3a1 1 0 00-1 1v7a1 1 0 001 1h.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
          </>
        )}
      </svg>
    </button>
  );
}

function Stat({ label, children, title }: { label: string; children: React.ReactNode; title?: string }) {
  return (
    <div className="t-mstat" title={title}>
      <dt className="t-label">{label}</dt>
      <dd className="num">{children}</dd>
    </div>
  );
}

export function MarketHeadSkeleton() {
  return (
    <div className="t-mhead" aria-hidden="true">
      <span className="skel" style={{ width: 32, height: 32, borderRadius: 16 }} />
      <span className="skel" style={{ width: 140, height: 14 }} />
    </div>
  );
}

/**
 * Market header (§4.1 centre, after A2/A3): coin, mint with copy, live price and 24h, then the facts that
 * matter for a pool-priced perp: the averaged price fills use, pool depth, open interest by side.
 */
export function MarketHead({ m }: { m: MarketDetail }) {
  const { unit, solUsd } = useSession();
  const usd = unit === "usd" && solUsd > 0;
  const k = usd ? solUsd : 1;
  const prefix = usd ? "$" : "";
  const twap = m.oracle ? priceX18ToSolPerToken(BigInt(m.oracle.twapX18), m.decimals) : null;
  const depth = m.oracle ? lamportsToSol(BigInt(m.oracle.depthSafe)) : m.liquiditySol;
  const oiLong = lamportsToSol(BigInt(m.oi.longNotional));
  const oiShort = lamportsToSol(BigInt(m.oi.shortNotional));
  return (
    <div className="t-mhead">
      <div className="who">
        <TokenIcon mint={m.mint} image={m.image} size={32} />
        <div>
          <div className="sym">
            <h1>{m.symbol}</h1>
            <LevTag lMax={m.lMax} />
            <StatusTag status={m.status} />
          </div>
          <div className="sub">
            <span className="name">{m.name}</span>
            <CopyMint mint={m.mint} />
          </div>
        </div>
      </div>
      <div className="now">
        <Price value={m.priceSol * k} prefix={prefix} suffix={usd ? "" : " SOL"} roll className="num big" />
        <span className={`num ${toneOf(m.change24h)}`}>{pct(m.change24h)} 24h</span>
      </div>
      <dl className="t-mstats">
        <Stat label="Avg price" title="The pool's average price that orders fill against">
          {twap ? <Price value={twap * k} prefix={prefix} /> : "-"}
        </Stat>
        <Stat label="Pool depth">{sol(depth, 0)} SOL</Stat>
        <Stat label="Open interest" title="Long and short notional open on Thyris, in SOL">
          <span className="up">{sol(oiLong, 1)}</span>
          <span className="t-muted"> / </span>
          <span className="down">{sol(oiShort, 1)}</span>
        </Stat>
        <Stat label="24h volume">{usdCompact(m.volume24hUsd)}</Stat>
        <Stat label="Market cap">{usdCompact(m.marketCapUsd)}</Stat>
        {m.oracle?.stale && (
          <Stat label="Price">
            <span className="t-warn">Catching up</span>
          </Stat>
        )}
      </dl>
    </div>
  );
}
