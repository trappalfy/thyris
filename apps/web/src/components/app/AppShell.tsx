"use client";

import type { MarketsResponse } from "@thyris/core";
import { AppFooter } from "./AppFooter";
import { AppHeader, MobileNav } from "./AppHeader";
import { AppProvider } from "./AppProvider";
import { Notices, OfflineBanner } from "./Notices";
import { WalletModal } from "./WalletButton";
import { ServerDesktop } from "@/lib/useMedia";

export function AppShell({
  children,
  initialMarkets = null,
  desktop = true,
}: {
  children: React.ReactNode;
  initialMarkets?: MarketsResponse | null;
  desktop?: boolean;
}) {
  return (
    <ServerDesktop.Provider value={desktop}>
      <AppProvider initialMarkets={initialMarkets}>
        {/* display: contents, so the app-scoped colour tokens also reach the fixed bottom nav and dialogs */}
        <div className="app-shell contents">
          <div className="flex min-h-dvh flex-col lg:h-dvh lg:overflow-hidden">
            <AppHeader />
            <OfflineBanner />
            <main
              id="main"
              className="scroll-thin flex min-h-0 flex-1 flex-col pb-[calc(48px+env(safe-area-inset-bottom))] lg:overflow-y-auto lg:pb-0"
            >
              {children}
            </main>
            <AppFooter />
          </div>
          <MobileNav />
          <WalletModal />
          <Notices />
        </div>
      </AppProvider>
    </ServerDesktop.Provider>
  );
}
