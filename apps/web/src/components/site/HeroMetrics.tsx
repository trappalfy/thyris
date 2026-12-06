"use client";

import { DEFAULT_PARAMS, tradeFeeRateE9 } from "@thyris/core";
import { useMarkets } from "@/lib/useLiveMarkets";

const feePct = `${(Number(tradeFeeRateE9(DEFAULT_PARAMS)) / 1e7).toFixed(3)}%`;

/** Live hero metrics (§11): "{n} live markets", "Up to 10x", "Fee 0.045%". */
export function HeroMetrics() {
  const res = useMarkets("trending", 200);
  const n = res.state === "ready" ? res.data.items.filter((m) => m.lMax > 0 && m.status === "active").length : null;
  const maxLev = res.state === "ready" ? Math.max(0, ...res.data.items.map((m) => m.lMax)) : 10;
  return (
    <dl className="mt-12 grid max-w-[34rem] grid-cols-3 border-t border-line pt-5">
      <Metric label="live markets">
        {n === null ? <span className="skeleton inline-block h-[1.1em] w-10 align-middle" role="status" aria-label="Loading" /> : n}
      </Metric>
      <Metric label="leverage">Up to {maxLev || 10}x</Metric>
      <Metric label="to open or close">Fee {feePct}</Metric>
    </dl>
  );
}

function Metric({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="sr-only">{label}</dt>
      <dd className="num font-mono text-[15px] text-text">{children}</dd>
      <dd className="mt-1 text-[12.5px] text-text-3" aria-hidden="true">
        {label}
      </dd>
    </div>
  );
}
