import type { Metadata } from "next";
import { MarketsPage } from "@/term/markets/MarketsPage";

export const metadata: Metadata = {
  title: "Markets",
  description: "Every token you can trade on Thyris, with live prices, 24h change, volume and pool depth.",
};

export default function Page() {
  return <MarketsPage />;
}
