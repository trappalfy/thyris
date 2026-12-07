"use client";

import type { MarketsResponse } from "@thyris/core";
import { AppProvider } from "@/lib/session";
import { ServerDesktop } from "@/lib/useMedia";
import { MobileNav, TermHeader } from "./TermHeader";
import { Notices, OfflineBar } from "./Notices";
import { StatusBar } from "./StatusBar";
import { WalletModal } from "./Wallet";

/**
 * The terminal frame (THYRIS-REDO §4.1): 64 px header, the page, a 28 px status line.
 * On desktop the frame is exactly one screen tall and every column scrolls inside itself.
 */
export function TermShell({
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
        <div className="term" data-desktop={desktop ? "" : undefined}>
          <a href="#main" className="t-skip">
            Skip to content
          </a>
          <TermHeader />
          <OfflineBar />
          <main id="main" className="term-main">
            {children}
          </main>
          <StatusBar />
          <MobileNav />
          <WalletModal />
          <Notices />
        </div>
      </AppProvider>
    </ServerDesktop.Provider>
  );
}
