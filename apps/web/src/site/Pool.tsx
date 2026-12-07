"use client";

import type { PoolStats } from "@thyris/core";
import { useState } from "react";
import { env } from "@/lib/env";
import { pct, sol } from "@/lib/numbers";
import { useStream } from "@/lib/stream";
import { ButtonLink } from "@/ui/Button";
import { Reveal } from "@/ui/Reveal";

/** "The other side of every trade." (§3.7). Figures only from the chain; none before the pool is live. */
export function Pool({ initial }: { initial: PoolStats | null }) {
  const [stats, setStats] = useState(initial);
  useStream(["pool"], (m) => m.type === "pool" && setStats(m.stats));
  const live = Boolean(stats?.live);
  const cells = [
    { k: "Pool size", v: live ? `${sol(stats!.tvlSol)} SOL` : null },
    { k: "In use by open positions", v: live ? pct(stats!.utilization, 1, false) : null },
    { k: "Fees, last 7 days", v: live && stats!.fees7dSol !== null ? `${sol(stats!.fees7dSol)} SOL` : null },
    { k: "LP share value", v: live && stats!.lpShareValueSol !== null ? `${sol(stats!.lpShareValueSol, 4)} SOL` : null },
  ];
  return (
    <section id="pool" className="sec" aria-labelledby="pool-title">
      <Reveal className="sec-in">
        <div className="pool-head">
          <h2 id="pool-title" className="h2 display">
            The other side of every trade.
          </h2>
          <p className="lead">
            Every trade is against one SOL pool. Liquidity providers earn trading and borrow fees and take the other side of traders&apos; profit
            and loss.
          </p>
        </div>
        <dl className="pool-grid">
          {cells.map((c) => (
            <div key={c.k}>
              <dt>{c.k}</dt>
              <dd className="num">{c.v ?? <span className="pool-na">-</span>}</dd>
            </div>
          ))}
        </dl>
        <div className="pool-foot">
          {!live && <p>The pool is not live yet. These figures come from the chain once it is.</p>}
          {env.lpOpen && (
            <ButtonLink variant="quiet" href="/app/pool">
              Provide liquidity
            </ButtonLink>
          )}
        </div>
      </Reveal>
    </section>
  );
}
