import type { Metadata } from "next";
import { PortfolioView } from "@/term/positions/Portfolio";

export const metadata: Metadata = { title: "Portfolio" };

export default function PortfolioPage() {
  return <PortfolioView />;
}
