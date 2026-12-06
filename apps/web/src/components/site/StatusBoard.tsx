"use client";

import { useEffect, useState } from "react";
import { env } from "@/lib/env";

interface Health {
  ok: boolean;
  checks: { name: string; ok: boolean; detail: string; at: number }[];
  updatedAt: number;
}

/** Public status (§6.3). Reads GET /health from the indexer every 15 s. */
export function StatusBoard() {
  const [h, setH] = useState<Health | null>(null);
  const [down, setDown] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch(`${env.apiUrl}/health`)
        .then((r) => r.json() as Promise<Health>)
        .then((d) => alive && (setH(d), setDown(false)))
        .catch(() => alive && setDown(true));
    if (env.apiUrl) load();
    else setDown(true);
    const t = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  if (down && !h) return <p className="mt-10 border-t border-line pt-6 text-[15px] text-short">The status feed is not reachable right now.</p>;
  if (!h) return <div className="skeleton mt-10 h-40 w-full" />;
  return (
    <ul className="mt-10 border-t border-line">
      {h.checks.map((c) => (
        <li key={c.name} className="flex items-center justify-between gap-6 border-b border-line py-4">
          <span className="flex items-center gap-3">
            <span aria-hidden="true" className={`h-2 w-2 rounded-full ${c.ok ? "bg-long" : "bg-short"}`} />
            <span className="text-[15px] text-text">{c.name}</span>
          </span>
          <span className="num text-right font-mono text-[12.5px] text-text-3">
            <span className="sr-only">{c.ok ? "Operational. " : "Degraded. "}</span>
            {c.detail}
          </span>
        </li>
      ))}
    </ul>
  );
}
