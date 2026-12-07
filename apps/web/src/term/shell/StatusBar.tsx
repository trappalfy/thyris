"use client";

import type { HealthResponse } from "@thyris/core";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { env } from "@/lib/env";
import { grouped } from "@/lib/numbers";
import { useSession } from "@/lib/session";
import { useSlotNow } from "@/lib/slot";
import { useStream, useStreamOnline } from "@/lib/stream";

const MINT_IN_PATH = /^\/app\/([1-9A-HJ-NP-Za-km-z]{32,44})$/;

/** Public health checks from the indexer, every 30 s. null until the first answer. */
function useHealth(): HealthResponse | null {
  const [h, setH] = useState<HealthResponse | null>(null);
  useEffect(() => {
    if (!env.apiUrl) return;
    let on = true;
    const load = () =>
      fetch(`${env.apiUrl}/health`, { headers: { accept: "application/json" } })
        // the endpoint answers 503 with the same body when a check fails
        .then((r) => r.json() as Promise<HealthResponse>)
        .then((j) => on && Array.isArray(j.checks) && setH(j))
        .catch(() => on && setH(null));
    void load();
    const t = setInterval(load, 30_000);
    return () => {
      on = false;
      clearInterval(t);
    };
  }, []);
  return h;
}

/** Seconds since the price of the market on screen was last read from its pool. */
function usePriceAge(mint: string | null, fallbackAt: number | undefined): number | null {
  const [at, setAt] = useState<number | null>(null);
  // null on the server and in the first client render, so the HTML matches; the clock starts after mount
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setAt(null), [mint]);
  useStream(mint ? [`price:${mint}`] : [], (m) => {
    if (m.type === "price" && m.mint === mint) setAt(m.t);
  });
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const base = at ?? fallbackAt ?? null;
  return base && now ? Math.max(0, Math.round(now / 1000 - base)) : null;
}

/**
 * The 28 px status line (§4.1, after A4): ONLINE · MAINNET · SLOT {n} · KEEPER OK · PRICE AGE {s}s on the
 * left, SOL price and quiet links on the right. Every value is read, none is assumed.
 */
export function StatusBar() {
  const { trending, known, solUsd, mode } = useSession();
  const online = useStreamOnline();
  const slot = useSlotNow(1000);
  const health = useHealth();
  const path = usePathname();
  const mint = path.match(MINT_IN_PATH)?.[1] ?? trending[0]?.mint ?? null;
  const age = usePriceAge(mint, mint ? known.get(mint)?.updatedAt : undefined);

  // the on-chain keeper reports once the perps program is live; until then Test funds orders are
  // filled by the indexer's test engine, which is what "keeper" means for them
  const keeper = health?.checks.find((c) => c.name === "Keeper") ?? (mode === "test" ? health?.checks.find((c) => c.name === "Test funds") : undefined);
  const connected = Boolean(env.apiUrl) && online;
  const cluster = env.cluster === "localnet" ? "LOCALNET" : "MAINNET";

  return (
    <footer className="t-status" aria-label="Connection status">
      <div className="l">
        <span className="dot" data-on={connected ? "" : undefined} aria-hidden="true" />
        <span>{!env.apiUrl ? "NO DATA" : online ? "ONLINE" : "RECONNECTING"}</span>
        <span className="sep">·</span>
        <span>{cluster}</span>
        {slot > 0 && (
          <>
            <span className="sep">·</span>
            <span className="num">SLOT {grouped(slot)}</span>
          </>
        )}
        {keeper && (
          <>
            <span className="sep">·</span>
            <span data-bad={keeper.ok ? undefined : ""} title={keeper.detail}>
              KEEPER {keeper.ok ? "OK" : "DOWN"}
            </span>
          </>
        )}
        {age !== null && (
          <>
            <span className="sep">·</span>
            <span className="num" data-bad={age > 30 ? "" : undefined}>
              PRICE AGE {age}s
            </span>
          </>
        )}
      </div>
      <div className="r">
        {solUsd > 0 && <span className="num">SOL ${solUsd.toFixed(2)}</span>}
        <Link href="/app/pool">POOL</Link>
        <Link href="/docs">DOCS</Link>
        <Link href="/status">STATUS</Link>
        <Link href="/terms">TERMS</Link>
        {env.reportBugUrl && (
          <a href={env.reportBugUrl} target="_blank" rel="noopener noreferrer">
            REPORT A BUG
          </a>
        )}
        {env.xUrl && (
          <a href={env.xUrl} target="_blank" rel="noopener noreferrer">
            X
          </a>
        )}
      </div>
    </footer>
  );
}
