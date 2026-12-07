"use client";

import { shortAddress, type MarketSummary } from "@thyris/core";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useSession } from "@/lib/session";
import { pct, priceText, toneOf, usdCompact } from "@/lib/numbers";
import { TokenIcon } from "@/ui/TokenIcon";

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function rank(m: MarketSummary, q: string): number {
  const s = m.symbol.toLowerCase();
  const n = m.name.toLowerCase();
  if (s === q) return 0;
  if (s.startsWith(q)) return 1;
  if (n.startsWith(q)) return 2;
  if (s.includes(q) || n.includes(q)) return 3;
  if (m.mint.toLowerCase().startsWith(q)) return 4;
  return -1;
}

/**
 * Market search (§4.2): `/` focuses it from anywhere, arrows move, Enter opens, Esc leaves.
 * A pasted mint that is not in the list opens directly. `inline` keeps the results in the flow (phone sheet).
 */
export function Search({ autoFocus = false, inline = false, onDone }: { autoFocus?: boolean; inline?: boolean; onDone?: () => void }) {
  const { known } = useSession();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(inline);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => {
    if (inline) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inline]);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);

  const query = q.trim();
  const results = useMemo(() => {
    const ql = query.toLowerCase();
    const all = [...known.values()];
    if (!ql) return all.slice(0, 8);
    return all
      .map((m) => ({ m, r: rank(m, ql) }))
      .filter((x) => x.r >= 0)
      .sort((a, b) => a.r - b.r || b.m.score - a.m.score)
      .slice(0, 8)
      .map((x) => x.m);
  }, [known, query]);
  const pasted = MINT_RE.test(query) && !known.has(query) ? query : null;
  const count = results.length + (pasted ? 1 : 0);
  const show = (open || inline) && (count > 0 || query.length > 0);

  const go = (mint: string) => {
    setOpen(inline);
    setQ("");
    input.current?.blur();
    onDone?.();
    router.push(`/app/${mint}`);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (inline) return;
      setOpen(false);
      input.current?.blur();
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
    <div className="t-search" data-inline={inline ? "" : undefined}>
      <svg className="ico" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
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
        onBlur={() => !inline && setTimeout(() => setOpen(false), 120)}
        onKeyDown={onKeyDown}
        placeholder="Search markets or paste a mint"
        aria-label="Search markets"
        role="combobox"
        aria-expanded={show}
        aria-controls={listId}
        aria-autocomplete="list"
        spellCheck={false}
        autoComplete="off"
      />
      {!inline && <kbd aria-hidden="true">/</kbd>}
      {show && (
        <ul id={listId} role="listbox" className="t-search-list">
          {results.map((m, i) => (
            <li key={m.mint} role="option" aria-selected={i === active}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => go(m.mint)} onMouseEnter={() => setActive(i)}>
                <TokenIcon mint={m.mint} image={m.image} size={26} />
                <span className="nm">
                  <b>{m.symbol}</b>
                  <small>{m.name}</small>
                </span>
                <span className="px num">
                  {priceText(m.priceUsd, "$")}
                  <small className={toneOf(m.change24h)}>{pct(m.change24h)}</small>
                </span>
                <span className="mc num">{usdCompact(m.marketCapUsd)}</span>
              </button>
            </li>
          ))}
          {pasted && (
            <li role="option" aria-selected={active === results.length}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => go(pasted)} onMouseEnter={() => setActive(results.length)}>
                <span className="nm">
                  <b>Open {shortAddress(pasted)}</b>
                  <small>Not in the list yet. It opens if it is a market.</small>
                </span>
              </button>
            </li>
          )}
          {count === 0 && query.length > 0 && <li className="t-search-none">No market matches “{query}”. Paste a mint address to open it directly.</li>}
        </ul>
      )}
    </div>
  );
}
