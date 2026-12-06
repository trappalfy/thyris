"use client";

import type { MarketDetail } from "@thyris/core";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { ApiError, api } from "./api";
import { env } from "./env";
import { useStream } from "./stream";

/**
 * Market details (oracle, OI, depth) for every mint something on screen cares about, polled
 * together every few seconds. The selected market also takes live prices from the stream.
 */
export type DetailEntry = { detail: MarketDetail | null; missing: boolean; error: boolean };

const entries = new Map<string, DetailEntry>();
const refs = new Map<string, number>();
const listeners = new Set<() => void>();
let snapshot = new Map(entries);
let timer: ReturnType<typeof setInterval> | null = null;

function emit() {
  snapshot = new Map(entries);
  listeners.forEach((l) => l());
}

async function fetchOne(mint: string) {
  try {
    const d = await api.market(mint);
    entries.set(mint, { detail: d, missing: false, error: false });
  } catch (e) {
    const prev = entries.get(mint);
    entries.set(mint, {
      detail: prev?.detail ?? null,
      missing: e instanceof ApiError && e.status === 404,
      error: !(e instanceof ApiError && e.status === 404),
    });
  }
}

async function poll() {
  const mints = [...refs.keys()];
  await Promise.all(mints.map(fetchOne));
  emit();
}

function retain(mints: string[]) {
  let fresh = false;
  for (const m of mints) {
    const n = refs.get(m) ?? 0;
    refs.set(m, n + 1);
    if (n === 0 && !entries.has(m)) fresh = true;
  }
  if (fresh) void poll();
  timer ??= setInterval(() => void poll(), 3000);
  return () => {
    for (const m of mints) {
      const n = (refs.get(m) ?? 1) - 1;
      if (n <= 0) refs.delete(m);
      else refs.set(m, n);
    }
    if (refs.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** Patch a cached detail with a live stream price. */
function patchPrice(mint: string, priceSol: number, priceUsd: number) {
  const e = entries.get(mint);
  if (!e?.detail) return;
  entries.set(mint, { ...e, detail: { ...e.detail, priceSol, priceUsd } });
  emit();
}

export function useMarketDetails(mints: string[]): Map<string, DetailEntry> {
  const key = [...new Set(mints)].sort().join(",");
  useEffect(() => {
    if (!key || !env.apiUrl) return;
    return retain(key.split(","));
  }, [key]);
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snapshot,
    () => snapshot,
  );
}

/** `initial` (server-rendered) stands in until the first client poll lands. */
export function useMarketDetail(mint: string | null, initial: MarketDetail | null = null): DetailEntry & { loading: boolean } {
  const mints = useMemo(() => (mint ? [mint] : []), [mint]);
  const all = useMarketDetails(mints);
  useStream(mint ? [`price:${mint}`] : [], (m) => {
    if (m.type === "price" && m.mint === mint) patchPrice(mint, m.priceSol, m.priceUsd);
  });
  const e = mint ? all.get(mint) : undefined;
  const seed = initial && initial.mint === mint ? initial : null;
  return { detail: e?.detail ?? seed, missing: e?.missing ?? false, error: e?.error ?? false, loading: !e && !seed };
}
