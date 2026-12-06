import type { Metadata } from "next";
import { MarketsTable } from "@/components/app/MarketsTable";

export const metadata: Metadata = { title: "Markets" };

export default function MarketsPage() {
  return <MarketsTable />;
}
