"use client";

import { formatUsdCompact, shortAddress, type MarketSummary } from "@thyris/core";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { TokenIcon } from "../ui/TokenIcon";
import { LevBadge } from "../ui/LevBadge";
import { useSession } from "./AppProvider";

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function match(m: MarketSummary, q: string): number {
  const s = m.symbol.toLowerCase();
  const n = m.name.toLowerCase();
  if (s === q) return 0;
  if (s.startsWith(q)) return 1;
  if (n.startsWith(q)) return 2;
  if (s.includes(q) || n.includes(q)) return 3;
  if (m.mint.toLowerCase().startsWith(q)) return 4;
  return -1;
}

/** Header search (§8.1): `/` focuses it, arrows move, Enter opens, Esc closes. */
export function SearchBox({ autoFocus = false, onDone }: { autoFocus?: boolean; onDone?: () => void }) {
  const { known } = useSession();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);

  const query = q.trim();
  const results = useMemo(() => {
    const ql = query.toLowerCase();
    if (!ql) return [...known.values()].slice(0, 8);
    return [...known.values()]
      .map((m) => ({ m, r: match(m, ql) }))
      .filter((x) => x.r >= 0)
      .sort((a, b) => a.r - b.r || b.m.score - a.m.score)
      .slice(0, 8)
      .map((x) => x.m);
  }, [known, query]);
  const pasted = MINT_RE.test(query) && !known.has(query) ? query : null;
  const count = results.length + (pasted ? 1 : 0);

  const go = (mint: string) => {
    setOpen(false);
    setQ("");
    input.current?.blur();
    onDone?.();
    router.push(`/app/${mint}`);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      setOpen(false);
      input.current?.blur();
      onDone?.();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(count - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter") {
      const m = results[active];
      if (m) go(m.mint);
      else if (pasted) go(pasted);
    }
  };

  return (
    <div className="relative w-full">
      <svg className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-3" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
      <input
        ref={input}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={onKeyDown}
        placeholder="Search markets or paste a mint"
        aria-label="Search markets"
        role="combobox"
        aria-expanded={open && count > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        spellCheck={false}
        autoComplete="off"
        className="h-10 w-full rounded-[6px] border border-line bg-bg-raise pl-9 pr-9 text-[14px] text-text placeholder:text-text-3 focus:border-line-strong focus:outline-none"
      />
      <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded-[3px] border border-line px-1.5 font-mono text-[11px] text-text-3 sm:block">
        /
      </kbd>
      {open && count > 0 && (
        <ul
          id={listId}
          role="listbox"
          className="absolute inset-x-0 top-[calc(100%+6px)] z-50 max-h-[60vh] overflow-auto rounded-[6px] border border-line-strong bg-panel py-1 shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
        >
          {results.map((m, i) => (
            <li key={m.mint} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => go(m.mint)}
                onMouseEnter={() => setActive(i)}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left ${i === active ? "bg-panel-2" : ""}`}
              >
                <TokenIcon src={m.image} symbol={m.symbol} size={26} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-[14px] text-text">
                    <span className="truncate">{m.symbol}</span>
                    <LevBadge lMax={m.lMax} />
                  </span>
                  <span className="block truncate text-[12px] text-text-3">{m.name}</span>
                </span>
                <span className="num font-mono text-[12px] text-text-2">{formatUsdCompact(m.marketCapUsd)}</span>
              </button>
            </li>
          ))}
          {pasted && (
            <li role="option" aria-selected={active === results.length}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => go(pasted)}
                className={`flex w-full items-center gap-3 px-3 py-2.5 text-left text-[14px] text-text-2 ${active === results.length ? "bg-panel-2" : ""}`}
              >
                Open <span className="font-mono text-text">{shortAddress(pasted)}</span>
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
