"use client";

import type { MarketSummary, MarketTab } from "@thyris/core";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { env } from "./env";
import { useStream } from "./stream";

export type Loadable<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "error"; message: string };

/** Market list for a tab, refreshed by the stream. */
export function useMarkets(tab: MarketTab = "trending", limit = 60, enabled = true) {
  const [res, setRes] = useState<Loadable<{ items: MarketSummary[]; solUsd: number }>>({ state: "loading" });
  const load = useCallback(() => {
    if (!enabled) return;
    if (!env.apiUrl) return setRes({ state: "error", message: "offline" });
    api
      .markets(tab, limit)
      .then((r) => setRes({ state: "ready", data: { items: r.items, solUsd: r.solUsd } }))
      .catch((e: Error) => setRes({ state: "error", message: e.message }));
  }, [tab, limit, enabled]);
  useEffect(() => {
    if (!enabled) return;
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);
  useStream(["markets"], (m) => {
    if (m.type !== "markets" || !enabled) return;
    // the stream carries the trending order; other tabs refetch
    if (tab === "trending") setRes((prev) => ({ state: "ready", data: { items: m.items.slice(0, limit), solUsd: prev.state === "ready" ? prev.data.solUsd : 0 } }));
    else load();
  });
  useStream(["solUsd"], (m) => {
    if (m.type !== "solUsd") return;
    setRes((prev) => (prev.state === "ready" ? { state: "ready", data: { ...prev.data, solUsd: m.price } } : prev));
  });
  return res;
}

export interface LiveSeries {
  market: MarketSummary;
  /** close prices in SOL, oldest first, last value live */
  values: number[];
  times: number[];
}

// shared by the hero window and the Markets line so the page fetches once
let topSeries: Promise<LiveSeries | null> | null = null;
function loadTopSeries(points: number): Promise<LiveSeries | null> {
  if (!env.apiUrl) return Promise.resolve(null);
  topSeries ??= (async () => {
    try {
      const m = await api.markets("trending", 1);
      const market = m.items[0];
      if (!market) return null;
      const c = await api.candles(market.mint, "1m", points);
      if (c.candles.length < 2) return null;
      return { market, values: c.candles.map((k) => k.c), times: c.candles.map((k) => k.t) };
    } catch {
      topSeries = null; // allow a retry on the next mount
      return null;
    }
  })();
  return topSeries;
}

/** The most trending market with ~2 hours of 1m closes and a live last point. Never invents data. */
export function useTopMarketSeries(points = 120): LiveSeries | null {
  const [series, setSeries] = useState<LiveSeries | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadTopSeries(points).then((s) => !cancelled && s && setSeries(s));
    return () => {
      cancelled = true;
    };
  }, [points]);

  const mint = series?.market.mint;
  useStream(mint ? [`price:${mint}`] : [], (msg) => {
    if (msg.type !== "price" || msg.mint !== mint) return;
    setSeries((s) => {
      if (!s) return s;
      const bucket = Math.floor(msg.t / 60) * 60;
      const lastT = s.times[s.times.length - 1] ?? 0;
      const values = [...s.values];
      const times = [...s.times];
      if (bucket > lastT) {
        values.push(msg.priceSol);
        times.push(bucket);
        if (values.length > points) {
          values.shift();
          times.shift();
        }
      } else values[values.length - 1] = msg.priceSol;
      return { market: { ...s.market, priceSol: msg.priceSol, priceUsd: msg.priceUsd }, values, times };
    });
  });

  return series;
}
