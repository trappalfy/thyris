"use client";

import { formatSol, lamportsToSol } from "@thyris/core";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Mark, Wordmark } from "../brand/Mark";
import { useSession } from "./AppProvider";
import { Modal } from "./Modal";
import { SearchBox } from "./SearchBox";
import { WalletButton } from "./WalletButton";

export const APP_NAV = [
  { href: "/app", label: "Trade" },
  { href: "/app/markets", label: "Markets" },
  { href: "/app/portfolio", label: "Portfolio" },
  { href: "/app/vault", label: "Vault" },
] as const;

export function isActive(path: string, href: string): boolean {
  if (href === "/app") return path === "/app" || /^\/app\/[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(path);
  return path.startsWith(href);
}

/** Balance with its mode, so Test funds and Real SOL can't be confused (§6.4). */
export function BalanceChip() {
  const { mode, account } = useSession();
  const test = mode === "test";
  // Real SOL: the vault's free margin (0 until a vault exists)
  const bal = account ? `${formatSol(lamportsToSol(BigInt(account.balance)), 2)} SOL` : test ? "-" : "0 SOL";
  return (
    <div className="flex h-10 flex-col justify-center rounded-[6px] border border-line px-3 text-right leading-tight">
      <span className="num font-mono text-[13px] text-text">{bal}</span>
      <span className={`text-[11px] ${test ? "text-warn" : "text-text-3"}`}>{test ? "Test funds" : "Real SOL"}</span>
    </div>
  );
}

export function AppHeader() {
  const path = usePathname();
  const [searchOpen, setSearchOpen] = useState(false);
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-bg-raise">
      <div className="flex h-14 items-center gap-4 px-3 sm:px-4 lg:gap-6">
        <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="Thyris home">
          <Mark size={22} />
          <Wordmark className="hidden sm:inline" />
        </Link>
        <nav aria-label="App" className="hidden items-center gap-1 lg:flex">
          {APP_NAV.map((n) => {
            const on = isActive(path, n.href);
            return (
              <Link
                key={n.href}
                href={n.href}
                aria-current={on ? "page" : undefined}
                className={`rounded-[4px] px-2.5 py-1.5 text-[14px] transition-colors ${on ? "text-text" : "text-text-3 hover:text-text-2"}`}
              >
                {n.label}
              </Link>
            );
          })}
        </nav>
        <div className="mx-auto hidden w-full max-w-[560px] md:block">
          <SearchBox />
        </div>
        <div className="ml-auto flex items-center gap-2 md:ml-0">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            aria-label="Search markets"
            className="flex h-10 w-10 items-center justify-center rounded-[6px] border border-line text-text-2 md:hidden"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
          <BalanceChip />
          <WalletButton compact />
        </div>
      </div>
      <Modal open={searchOpen} onClose={() => setSearchOpen(false)} title="Search markets" sheet>
        <div className="p-4">
          <SearchBox autoFocus onDone={() => setSearchOpen(false)} />
        </div>
      </Modal>
    </header>
  );
}

/** Bottom tabs on phones: markets list, trade, positions (§8.5). */
export function MobileNav() {
  const path = usePathname();
  const items = [
    { href: "/app", label: "Markets", on: path === "/app" || path === "/app/markets" },
    { href: "/app/portfolio", label: "Positions", on: path.startsWith("/app/portfolio") },
    { href: "/app/vault", label: "Vault", on: path.startsWith("/app/vault") },
  ];
  return (
    <nav aria-label="App" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-3 border-t border-line bg-bg-raise pb-[env(safe-area-inset-bottom)] lg:hidden">
      {items.map((i) => (
        <Link
          key={i.href}
          href={i.href}
          aria-current={i.on ? "page" : undefined}
          className={`flex h-12 items-center justify-center text-[13px] ${i.on ? "text-text" : "text-text-3"}`}
        >
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
