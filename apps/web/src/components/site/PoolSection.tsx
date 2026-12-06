"use client";

import { formatPct, formatSolCompact, type PoolStats } from "@thyris/core";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useStream } from "@/lib/stream";

/** S6 The pool. Rendered only when NEXT_PUBLIC_LP_OPEN=true (the page decides). Live numbers only. */
export function PoolSection() {
  const [stats, setStats] = useState<PoolStats | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api.pool().then(setStats).catch(() => setFailed(true));
  }, []);
  useStream(["pool"], (m) => m.type === "pool" && setStats(m.stats));

  const cells: { label: string; value: string | null }[] = [
    { label: "Pool size", value: stats ? `${formatSolCompact(stats.tvlSol)} SOL` : null },
    { label: "Utilization", value: stats ? formatPct(stats.utilization, 1, false) : null },
    { label: "7d return", value: stats ? (stats.return7d === null ? "Not enough history" : formatPct(stats.return7d)) : null },
  ];
  return (
    <section id="pool" aria-labelledby="pool-title" className="scroll-mt-16 border-t border-line">
      <div className="mx-auto grid max-w-[1320px] gap-12 px-5 py-24 sm:px-8 md:grid-cols-2 md:gap-20 md:py-32">
        <div>
          <h2 id="pool-title" className="text-[clamp(2rem,4vw,3.2rem)] font-light leading-[1.05] tracking-[-0.02em]">
            The other side
            <br />
            <span className="text-text-2">of every trade.</span>
          </h2>
          <p className="mt-8 max-w-[32rem] text-[16px] leading-[1.6] text-text-2">
            Traders trade against one SOL pool. Liquidity providers earn most of the fees and carry the other side of the
            risk.
          </p>
        </div>
        <dl className="grid grid-cols-1 self-end sm:grid-cols-3">
          {cells.map((c) => (
            <div key={c.label} className="border-t border-line py-5 sm:pr-6">
              <dt className="text-[12.5px] text-text-3">{c.label}</dt>
              <dd className="num mt-2 font-mono text-[22px] text-text">
                {c.value ?? (failed ? <span className="text-[14px] text-text-3">Unavailable</span> : <span className="skeleton inline-block h-6 w-24 align-middle" />)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
