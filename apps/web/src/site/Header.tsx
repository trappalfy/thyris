"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { env } from "@/lib/env";
import { ButtonLink } from "@/ui/Button";
import { Mark } from "@/ui/Mark";

const LINKS = [
  { href: "/#markets", label: "Markets", id: "markets" },
  { href: "/#how", label: "How it works", id: "how" },
  { href: "/#vault", label: "Vault", id: "vault" },
  { href: "/docs", label: "Docs", id: "docs" },
] as const;

/** Which section is under the header; the hero counts as Markets, as in the target. */
function useActive(enabled: boolean) {
  const [active, setActive] = useState<string>("markets");
  useEffect(() => {
    if (!enabled) return;
    const ids = ["markets", "how", "vault"];
    const els = ids.map((id) => document.getElementById(id)).filter((e): e is HTMLElement => Boolean(e));
    if (!els.length) return;
    const onScroll = () => {
      const y = window.scrollY + window.innerHeight * 0.35;
      let cur = "markets";
      for (const el of els) if (el.offsetTop <= y) cur = el.id;
      setActive(cur);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [enabled]);
  return active;
}

export function SiteHeader({ home = false, current }: { home?: boolean; current?: string }) {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const spy = useActive(home);
  const active = current ?? (home ? spy : "");

  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 40);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  const cta = env.appLive ? (
    <ButtonLink variant="light" size="sm" href="/app">
      Open app
    </ButtonLink>
  ) : (
    <span className="tb tb-quiet sm cursor-default" aria-disabled="true">
      Launching soon
    </span>
  );

  return (
    <>
      <header className="site-header" data-scrolled={scrolled || open ? "" : undefined}>
        <Link href="/" className="site-brand" aria-label="Thyris home">
          <Mark size={22} />
          <span>Thyris</span>
        </Link>
        <nav className="site-links" aria-label="Main">
          {LINKS.map((l) => (
            <Link key={l.id} href={l.href} aria-current={active === l.id ? "true" : undefined}>
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="site-cta">{cta}</div>
        <button type="button" className="site-burger" aria-expanded={open} aria-controls="site-sheet" aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen((v) => !v)}>
          <span />
          <span />
        </button>
      </header>
      {open && (
        <div id="site-sheet" className="site-sheet" role="dialog" aria-modal="true" aria-label="Menu">
          <nav aria-label="Main">
            {LINKS.map((l) => (
              <Link key={l.id} href={l.href} onClick={() => setOpen(false)} className="display">
                {l.label}
              </Link>
            ))}
          </nav>
          <div className="site-sheet-foot">
            {env.appLive ? (
              <ButtonLink variant="light" size="lg" href="/app" className="w-full">
                Open app
              </ButtonLink>
            ) : (
              <ButtonLink variant="dark" size="lg" href="/app" className="w-full">
                Try with test funds
              </ButtonLink>
            )}
          </div>
        </div>
      )}
    </>
  );
}
