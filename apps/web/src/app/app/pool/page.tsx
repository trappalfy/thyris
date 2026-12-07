import type { Metadata } from "next";
import { PoolScreen } from "@/term/pool/PoolScreen";

export const metadata: Metadata = { title: "Pool" };

export default function PoolPage() {
  return <PoolScreen />;
}
