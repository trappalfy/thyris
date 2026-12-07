import type { MarketDetail } from "@thyris/core";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { serverGet } from "@/lib/serverApi";
import { TradeView } from "@/term/trade/TradeView";

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const detail = (mint: string) => serverGet<MarketDetail>(`/markets/${mint}`, 2);

export async function generateMetadata({ params }: { params: Promise<{ mint: string }> }): Promise<Metadata> {
  const { mint } = await params;
  if (!MINT_RE.test(mint)) return {};
  const m = await detail(mint);
  return m && m.mint === mint ? { title: `${m.symbol} perpetual`, description: `Trade ${m.symbol} long or short, priced live from its PumpSwap pool.` } : {};
}

export default async function MarketPage({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!MINT_RE.test(mint)) notFound();
  // header, price and ticket limits in the first HTML; the client takes over with live updates
  const initial = await detail(mint);
  return <TradeView mint={mint} initialDetail={initial && initial.mint === mint ? initial : null} />;
}
