import Link from "next/link";
import { env, showTokenButton } from "@/lib/env";
import { Mark, Wordmark } from "../brand/Mark";
import { MobileMenu } from "./MobileMenu";

export const NAV = [
  { href: "/#markets", label: "Markets" },
  { href: "/#how", label: "How it works" },
  { href: "/#vault", label: "Vault" },
  { href: "/docs", label: "Docs" },
];

export function OpenAppButton({ className = "btn-primary" }: { className?: string }) {
  if (!env.appLive)
    return (
      <span className={`${className} cursor-default opacity-80`} aria-disabled="true">
        Launching soon
      </span>
    );
  return (
    <Link href="/app" className={className}>
      Open app
    </Link>
  );
}

export function TokenButton() {
  if (!showTokenButton) return null;
  return (
    <a
      href={`https://solscan.io/token/${env.tokenCa}`}
      target="_blank"
      rel="noopener noreferrer"
      className="num hidden h-9 items-center rounded-[6px] border border-line-strong px-3 font-mono text-[12px] text-text-2 hover:border-ice hover:text-text sm:inline-flex"
    >
      ${env.tokenTicker}
    </a>
  );
}

export function SiteHeader() {
  return (
    <header className="fixed inset-x-0 top-0 z-40 border-b border-line/60 bg-bg/75 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[1320px] items-center gap-8 px-5 sm:px-8">
        <Link href="/" className="flex items-center gap-2.5" aria-label="Thyris home">
          <Mark size={22} />
          <Wordmark />
        </Link>
        <nav aria-label="Main" className="hidden items-center gap-7 text-[14px] text-text-2 md:flex">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} className="transition-colors hover:text-text">
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <TokenButton />
          <OpenAppButton className="btn-primary h-9 px-4 text-[14px]" />
          <MobileMenu />
        </div>
      </div>
    </header>
  );
}
