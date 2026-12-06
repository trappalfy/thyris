import type { MarketDetail } from "@thyris/core";
import { notFound } from "next/navigation";
import { TradeView } from "@/components/app/TradeView";
import { serverGet } from "@/lib/serverApi";

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export default async function MarketPage({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!MINT_RE.test(mint)) notFound();
  // header, price and ticket limits in the first HTML; the client takes over with live updates
  const initial = await serverGet<MarketDetail>(`/markets/${mint}`, 2);
  return <TradeView mint={mint} initialDetail={initial && initial.mint === mint ? initial : null} />;
}
