"use client";

import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { toneOf } from "@/lib/numbers";
import type { PositionView } from "@/lib/positions";
import { REAL_AVAILABLE, useSession } from "@/lib/session";
import { useWallet } from "@/lib/wallet";
import { Button } from "@/ui/Button";
import { Empty, Loading, Retry } from "./bits";
import { signedSol, usePositionViews } from "./data";
import { OrdersList, PositionsList, TradesList, triggersOf } from "./lists";

type Tab = "positions" | "orders" | "trades";
const TABS: { id: Tab; label: string }[] = [
  { id: "positions", label: "Positions" },
  { id: "orders", label: "Open orders" },
  { id: "trades", label: "Trades" },
];

function Unrealised({ views }: { views: PositionView[] }) {
  if (views.some((v) => v.pnlSol === null)) return null;
  const total = views.reduce((s, v) => s + (v.pnlSol ?? 0), 0);
  return (
    <div className="tp-aside">
      <span className="t-label">Unrealised</span>
      <span className={`num ${toneOf(total)}`}>{signedSol(total)} SOL</span>
    </div>
  );
}

/** Positions / Open orders / Trades (brief §8.3), under the chart and on the portfolio page. */
export function PositionsTabs({ className = "" }: { className?: string }) {
  const { account, mode, paperError, refreshPaper, realError, refreshAccount, setWalletOpen } = useSession();
  const { account: wallet } = useWallet();
  const views = usePositionViews();
  const [tab, setTab] = useState<Tab>("positions");
  const uid = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const real = mode === "real";
  const ready = Boolean(account) && !(real && (!REAL_AVAILABLE || !wallet));
  const orders = useMemo(() => account?.orders.filter((o) => o.state === "pending") ?? [], [account]);
  const triggers = useMemo(() => triggersOf(views), [views]);
  const trades = account?.trades ?? [];
  const count: Record<Tab, number> = ready
    ? { positions: views.length, orders: orders.length + triggers.length, trades: real ? 0 : trades.length }
    : { positions: 0, orders: 0, trades: 0 };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const next = e.key === "ArrowRight" ? (i + 1) % TABS.length : e.key === "ArrowLeft" ? (i - 1 + TABS.length) % TABS.length : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    setTab(TABS[next]!.id);
    tabRefs.current[next]?.focus();
  };

  let body: ReactNode;
  if (real && !REAL_AVAILABLE) body = <Empty text="Real SOL positions appear here after launch." />;
  else if (real && !wallet)
    body = (
      <Empty text="Connect your wallet to see your Real SOL positions.">
        <Button variant="ring" size="sm" onClick={() => setWalletOpen(true)}>
          Connect wallet
        </Button>
      </Empty>
    );
  else if (!account) {
    if (!real && paperError) body = <Retry text={paperError} onRetry={refreshPaper} />;
    else if (real && realError) body = <Retry text="Your Real SOL positions did not load. It will retry on its own in a few seconds." onRetry={refreshAccount} />;
    else body = <Loading key={mode} text={real ? "Loading your Real SOL account…" : "Loading your test account…"} />;
  } else if (tab === "positions") body = <PositionsList views={views} />;
  else if (tab === "orders") body = <OrdersList orders={orders} triggers={triggers} />;
  else if (real) body = <Empty text="Real SOL fills are listed in your wallet's activity." />;
  else body = <TradesList trades={trades} />;

  return (
    <section aria-label="Your positions and orders" className={`tp ${className}`}>
      <div className="tp-head">
        <div role="tablist" aria-label="Activity" className="t-tabs" onKeyDown={onKey}>
          {TABS.map((t, i) => (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              id={`${uid}-${t.id}`}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={`${uid}-panel`}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)}
              className="t-tab"
            >
              {t.label}
              {count[t.id] > 0 && <span className="n">{count[t.id]}</span>}
            </button>
          ))}
        </div>
        {ready && tab === "positions" && views.length > 0 && <Unrealised views={views} />}
      </div>
      <div id={`${uid}-panel`} role="tabpanel" aria-labelledby={`${uid}-${tab}`} className="tp-body scroll-quiet">
        {body}
      </div>
    </section>
  );
}
