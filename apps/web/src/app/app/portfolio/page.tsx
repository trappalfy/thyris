import type { Metadata } from "next";
import { AccountCard, ModeSwitch, PositionsTabs, TestBanner } from "@/components/app/Positions";

export const metadata: Metadata = { title: "Portfolio" };

export default function PortfolioPage() {
  return (
    <div className="mx-auto grid w-full max-w-[1400px] min-h-0 flex-1 gap-2 p-2 lg:grid-cols-[320px_minmax(0,1fr)]">
      <div className="flex flex-col gap-2">
        <ModeSwitch />
        <TestBanner />
        <AccountCard />
      </div>
      <PositionsTabs className="min-h-[420px]" />
    </div>
  );
}
