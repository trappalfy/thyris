"use client";

import type { MarketStatus, MarketTab } from "@thyris/core";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { env } from "@/lib/env";

export const TABS: { id: MarketTab; label: string }[] = [
  { id: "trending", label: "Trending" },
  { id: "gainers", label: "Gainers" },
  { id: "volume", label: "Volume" },
  { id: "new", label: "New" },
];

/** Leverage tier in a thin mono frame. */
export function LevTag({ lMax }: { lMax: number }) {
  if (!lMax) return null;
  return <span className="t-lev">{lMax}x</span>;
}

export function StatusTag({ status }: { status: MarketStatus }) {
  if (status === "active") return null;
  const label = status === "reduceOnly" ? "Reduce only" : status === "settling" ? "Settling" : "Closed";
  return <span className="t-stat">{label}</span>;
}

/** true once `ms` have passed: skeletons switch to a calm text after 600 ms (§4.6). */
export function useLate(active: boolean, ms = 600): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!active) return setLate(false);
    const t = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(t);
  }, [active, ms]);
  return late;
}

// ------------------------------------------------------------------ sparklines
// 24 h of 15-minute closes per mint. Rows ask only when they scroll into view, and at most four
// requests run at once, so a long list never fires sixty requests on load.
const sparks = new Map<string, number[]>();
const waiting = new Map<string, Set<(v: number[]) => void>>();
const queue: string[] = [];
let running = 0;

function pump() {
  while (running < 4 && queue.length) {
    const mint = queue.shift()!;
    running++;
    api
      .candles(mint, "15m", 96)
      .then((r) => r.candles.map((c) => c.c).filter((c) => c > 0))
      .catch(() => [] as number[])
      .then((closes) => {
        sparks.set(mint, closes);
        waiting.get(mint)?.forEach((cb) => cb(closes));
        waiting.delete(mint);
      })
      .finally(() => {
        running--;
        pump();
      });
  }
}

function want(mint: string, cb: (v: number[]) => void): () => void {
  const hit = sparks.get(mint);
  if (hit) {
    cb(hit);
    return () => {};
  }
  let set = waiting.get(mint);
  if (!set) {
    set = new Set();
    waiting.set(mint, set);
    queue.push(mint);
    pump();
  }
  set.add(cb);
  return () => set!.delete(cb);
}

/** The row's sparkline points once it is visible; `ref` goes on the row. */
export function useSpark<T extends Element = HTMLLIElement>(mint: string): [React.RefObject<T | null>, number[] | null] {
  const ref = useRef<T>(null);
  const [pts, setPts] = useState<number[] | null>(() => sparks.get(mint) ?? null);
  useEffect(() => {
    if (!env.apiUrl) return;
    const cached = sparks.get(mint);
    if (cached) return setPts(cached);
    const el = ref.current;
    if (!el) return;
    let stop = () => {};
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        stop = want(mint, setPts);
      },
      { rootMargin: "120px" },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      stop();
    };
  }, [mint]);
  return [ref, pts];
}
