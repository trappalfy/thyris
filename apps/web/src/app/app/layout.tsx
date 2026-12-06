import type { Metadata } from "next";
import { headers } from "next/headers";
import type { MarketsResponse } from "@thyris/core";
import { AppShell } from "@/components/app/AppShell";
import { serverGet } from "@/lib/serverApi";

export const metadata: Metadata = {
  title: "App",
  description: "Trade perpetuals on Solana's most active tokens. Try it with test funds, priced live.",
};

/** First trending list rendered into the HTML, so the market list paints with the page (5 s cache). */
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
    <AppShell initialMarkets={markets} desktop={desktop}>
      {children}
    </AppShell>
  );
}
