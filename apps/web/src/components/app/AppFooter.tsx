"use client";

import { formatPct, formatPrice, formatUsd, shortAddress } from "@thyris/core";
import Link from "next/link";
import { env, showTokenButton } from "@/lib/env";
import { Mark } from "../brand/Mark";
import { TokenIcon } from "../ui/TokenIcon";
import { useSession } from "./AppProvider";

/** Bottom line (§8.1): token chip, SOL price, a running line of trending markets, links. */
export function AppFooter() {
  const { trending, solUsd, unit } = useSession();
  const items = trending.slice(0, 16);
  return (
    <footer className="hidden h-9 shrink-0 items-stretch border-t border-line bg-bg-raise text-[12.5px] lg:flex">
      {showTokenButton && (
        <a
          href={`https://solscan.io/token/${env.tokenCa}`}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 border-r border-line px-3 text-text-2 hover:text-text"
        >
          <Mark size={13} />
          <span className="font-mono">${env.tokenTicker}</span>
          <span className="font-mono text-text-3">{shortAddress(env.tokenCa)}</span>
        </a>
      )}
      <div className="flex items-center gap-2 border-r border-line px-3 text-text-3">
        SOL <span className="num font-mono text-text-2">{solUsd ? formatUsd(solUsd) : "-"}</span>
      </div>
      <div className="ticker relative min-w-0 flex-1 overflow-hidden" aria-label="Trending markets">
        {items.length > 0 && (
          <div className="ticker-track flex h-full w-max items-center">
            {[0, 1].map((copy) => (
              <ul key={copy} className="flex items-center" aria-hidden={copy === 1 ? true : undefined}>
                {items.map((m) => (
                  <li key={m.mint}>
                    <Link
                      href={`/app/${m.mint}`}
                      prefetch={false}
                      tabIndex={copy === 1 ? -1 : undefined}
                      className="flex items-center gap-1.5 px-3.5 text-text-2 hover:text-text"
                    >
                      <TokenIcon src={m.image} symbol={m.symbol} size={15} />
                      <span>{m.symbol}</span>
                      <span className="num font-mono text-text-3">
                        {unit === "usd" ? formatPrice(m.priceUsd) : formatPrice(m.priceSol)}
                      </span>
                      <span className={`num font-mono ${m.change24h >= 0 ? "text-long" : "text-short"}`}>{formatPct(m.change24h)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ))}
          </div>
        )}
      </div>
      <div className="flex items-center gap-4 border-l border-line px-3 text-text-3">
        {env.reportBugUrl && (
          <a href={env.reportBugUrl} target="_blank" rel="noopener noreferrer" className="hover:text-text">
            Report a bug
          </a>
        )}
        <Link href="/docs" className="hover:text-text">
          How it works
        </Link>
        <Link href="/app/pool" className="hover:text-text">
          Pool
        </Link>
        {env.xUrl && (
          <a href={env.xUrl} target="_blank" rel="noopener noreferrer" aria-label="Thyris on X" className="hover:text-text">
            <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
            </svg>
          </a>
        )}
      </div>
    </footer>
  );
}
