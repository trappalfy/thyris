"use client";

import type { MarketSummary } from "@thyris/core";
import type { ReactNode } from "react";
import { HomeMarketsContext, useLiveList } from "./useHomeMarkets";

/** Holds the live market list every home section reads from. */
export function HomeProvider({ initial, at, children }: { initial: MarketSummary[] | null; at: number; children: ReactNode }) {
  const value = useLiveList(initial, at);
  return <HomeMarketsContext.Provider value={value}>{children}</HomeMarketsContext.Provider>;
}
