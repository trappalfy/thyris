import type { Metadata } from "next";
import { PoolView } from "@/components/app/PoolView";

export const metadata: Metadata = { title: "Pool" };

export default function PoolPage() {
  return <PoolView />;
}
