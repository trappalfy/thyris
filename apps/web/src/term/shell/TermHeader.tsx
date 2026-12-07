"use client";

import { lamportsToSol } from "@thyris/core";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { useSession } from "@/lib/session";
import { sol } from "@/lib/numbers";
import { Mark } from "@/ui/Mark";
import { Modal } from "@/ui/Modal";
import { ModeSwitch } from "./ModeSwitch";
import { Search } from "./Search";
import { WalletButton } from "./Wallet";

const MINT_PATH = /^\/app\/[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const APP_NAV = [
  { href: "/app", label: "Trade" },
  { href: "/app/markets", label: "Markets" },
  { href: "/app/portfolio", label: "Portfolio" },
  { href: "/app/vault", label: "Vault" },
] as const;

export function isActive(path: string, href: string): boolean {
  if (href === "/app") return path === "/app" || MINT_PATH.test(path);
  return path.startsWith(href);
}

/** Free balance with its mode under it, so Test funds and Real SOL can't be mistaken (§4.2). */
export function BalanceChip() {
  const { mode, account } = useSession();
  const test = mode === "test";
  const value = account ? sol(lamportsToSol(BigInt(account.balance)), 2) : test ? "-" : "0.00";
  return (
    // no aria-label: the visible "0.00 SOL Test funds" is the name, so voice control can say what it sees
    <Link href="/app/portfolio" className="t-bal" data-mode={mode} title="Free balance, open portfolio">
      <span className="v num">
        {value} <i>SOL</i>
      </span>
      <span className="m">{test ? "Test funds" : "Real SOL"}</span>
    </Link>
  );
}

function SearchIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

export function TermHeader() {
  const path = usePathname();
  const [searchOpen, setSearchOpen] = useState(false);
  return (
    <header className="t-head">
      <Link href="/" className="t-brand" aria-label="Thyris home">
        <Mark size={22} />
        <span>Thyris</span>
      </Link>
      <nav aria-label="Terminal" className="t-nav">
        {APP_NAV.map((n) => (
          <Link key={n.href} href={n.href} aria-current={isActive(path, n.href) ? "page" : undefined}>
            {n.label}
          </Link>
        ))}
      </nav>
      <div className="t-head-search">
        <Search />
      </div>
      <div className="t-head-end">
        <button type="button" className="t-icon-btn t-head-find" onClick={() => setSearchOpen(true)} aria-label="Search markets">
          <SearchIcon />
        </button>
        <ModeSwitch className="t-head-mode" />
        <BalanceChip />
        <WalletButton />
      </div>
      <Modal open={searchOpen} onClose={() => setSearchOpen(false)} title="Search markets" sheet>
        <div className="t-sheet-pad">
          <Search autoFocus inline onDone={() => setSearchOpen(false)} />
        </div>
      </Modal>
    </header>
  );
}

/** Phones (§8.5): markets, positions and the vault as bottom tabs. */
export function MobileNav() {
  const path = usePathname();
  const items = [
    { href: "/app", label: "Markets", on: path === "/app" || path === "/app/markets" || MINT_PATH.test(path) },
    { href: "/app/portfolio", label: "Positions", on: path.startsWith("/app/portfolio") },
    { href: "/app/vault", label: "Vault", on: path.startsWith("/app/vault") },
  ];
  return (
    <nav aria-label="Terminal" className="t-tabbar">
      {items.map((i) => (
        <Link key={i.href} href={i.href} aria-current={i.on ? "page" : undefined}>
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
