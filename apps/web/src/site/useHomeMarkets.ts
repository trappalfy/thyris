"use client";

import type { MarketSummary } from "@thyris/core";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useStream } from "@/lib/stream";

/**
 * One live market list for the whole home page: starts from the ISR snapshot, then follows the
 * `markets` stream. `at` is when the list last changed (unix ms), for "UPDATED {t} AGO".
 */
export interface HomeMarkets {
  items: MarketSummary[] | null;
  at: number;
}

export const HomeMarketsContext = createContext<HomeMarkets>({ items: null, at: 0 });
export const useHomeMarkets = () => useContext(HomeMarketsContext);

export function useLiveList(initial: MarketSummary[] | null, initialAt: number): HomeMarkets {
  const [state, setState] = useState<HomeMarkets>({ items: initial, at: initialAt });
  useStream(["markets"], (m) => {
    if (m.type === "markets" && m.items.length) setState({ items: m.items, at: Date.now() });
  });
  // without a stream, refresh every 30 s so the page never sits on old numbers
  const got = useRef(false);
  useEffect(() => {
    const t = setInterval(() => {
      api
        .markets("trending", 60)
        .then((r) => {
          got.current = true;
          setState({ items: r.items, at: Date.now() });
        })
        .catch(() => {});
    }, 30_000);
    return () => clearInterval(t);
  }, []);
  return state;
}

/** 24 h of 15-minute closes per mint; fetched for rows the server did not include. */
const sparkCache = new Map<string, number[]>();
export function useSparks(mints: string[], initial: Record<string, number[]>): Record<string, number[]> {
  const [map, setMap] = useState<Record<string, number[]>>(() => {
    for (const [k, v] of Object.entries(initial)) sparkCache.set(k, v);
    return { ...initial };
  });
  const key = mints.join(",");
  useEffect(() => {
    let on = true;
    const missing = mints.filter((m) => !sparkCache.has(m));
    missing.forEach((mint) =>
      api
        .candles(mint, "15m", 96)
        .then((r) => {
          const closes = r.candles.map((c) => c.c);
          sparkCache.set(mint, closes);
          if (on) setMap((prev) => ({ ...prev, [mint]: closes }));
        })
        .catch(() => {}),
    );
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return map;
}
