import type { Metadata } from "next";
import { headers } from "next/headers";
import type { MarketsResponse } from "@thyris/core";
import { serverGet } from "@/lib/serverApi";
import { TermShell } from "@/term/shell/TermShell";
import "@/styles/term-all.css";

export const metadata: Metadata = {
  title: "Trade",
  description: "Trade perpetuals on Solana's most active tokens. Try it with test funds, priced live.",
};

/** First trending list in the HTML, so the market list paints with the page (5 s cache). */
const initialMarkets = async () => {
  const body = await serverGet<MarketsResponse>("/markets?tab=trending&limit=100", 5);
  return body && Array.isArray(body.items) ? body : null;
};

/** Phone or not, for the first render only (Chromium sends Sec-CH-UA-Mobile; others fall back to the UA). */
async function looksDesktop(): Promise<boolean> {
  const h = await headers();
  const hint = h.get("sec-ch-ua-mobile");
  if (hint) return hint !== "?1";
  return !/Mobi|Android|iPhone|iPod/i.test(h.get("user-agent") ?? "");
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const [markets, desktop] = await Promise.all([initialMarkets(), looksDesktop()]);
  return (
    <TermShell initialMarkets={markets} desktop={desktop}>
      {children}
    </TermShell>
  );
}
