"use client";

import { ERROR_COPY, type MarketDetail, type Side } from "@thyris/core";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useSession } from "@/lib/session";
import { useMarketDetail } from "@/lib/useMarket";
import { useIsDesktop } from "@/lib/useMedia";
import { Button, ButtonLink } from "@/ui/Button";
import { Modal } from "@/ui/Modal";
import { MarketList } from "../markets/MarketList";
import { useLate } from "../markets/bits";
import { AccountCard, PositionCard, PositionsTabs, usePositionViews } from "../positions";
import { ModeSwitch } from "../shell/ModeSwitch";
import { Ticket } from "../ticket/Ticket";
import { Chart, type ChartLine } from "./Chart";
import { MarketHead, MarketHeadSkeleton } from "./MarketHead";

/** The plain line above the ticket in Test funds mode (§11 Режимы). */
export function TestBanner() {
  const { mode, resetPaper, notify } = useSession();
  if (mode !== "test") return null;
  return (
    <div className="t-note t-testnote" data-tone="warn">
      You&apos;re trading with test funds. Prices are live, money isn&apos;t.{" "}
      <button type="button" className="t-inl" onClick={() => void resetPaper().catch(() => notify("Reset did not go through. Try again.", "error"))}>
        Reset test balance
      </button>
    </div>
  );
}

/** ReduceOnly / Settling / Delisted bar above the ticket (§4.6). */
function StatusNote({ m }: { m: MarketDetail }) {
  if (m.status === "active") return null;
  const text = m.status === "reduceOnly" ? ERROR_COPY.ReduceOnly() : m.status === "settling" ? ERROR_COPY.Settling() : ERROR_COPY.Delisted();
  return (
    <div className="t-note" data-tone="warn" role="status">
      {text}
    </div>
  );
}

function NotAMarket() {
  return (
    <div className="t-notmarket">
      <h2 className="display">This token isn&apos;t a market yet.</h2>
      <p>Markets open for tokens that moved to a PumpSwap pool and hold enough liquidity. Leverage follows the depth of the pool.</p>
      <ButtonLink variant="quiet" size="sm" href="/app/markets">
        See all markets
      </ButtonLink>
    </div>
  );
}

function useChartLines(mint: string | null): ChartLine[] {
  const views = usePositionViews();
  return useMemo(() => {
    const out: ChartLine[] = [];
    for (const v of views) {
      if (v.pos.mint !== mint) continue;
      out.push({ priceSol: v.entrySol, title: "Entry", tone: "ice" });
      if (v.liqSol) out.push({ priceSol: v.liqSol, title: "Liq.", tone: "short" });
      if (v.tpSol) out.push({ priceSol: v.tpSol, title: "TP", tone: "long" });
      if (v.slSol) out.push({ priceSol: v.slSol, title: "SL", tone: "warn" });
    }
    return out;
  }, [views, mint]);
}

/** L / S pick the side while nobody is typing and no dialog is open (§8.7). */
function useSideKeys(setSide: (s: Side) => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === "l" || e.key === "L") setSide("long");
      if (e.key === "s" || e.key === "S") setSide("short");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setSide]);
}

function TicketSkeleton() {
  const late = useLate(true);
  if (late) return <p className="t-empty">Loading the market…</p>;
  return (
    <div className="t-tskel" aria-hidden="true">
      <span className="skel" style={{ height: 52 }} />
      <span className="skel" style={{ height: 64 }} />
      <span className="skel" style={{ height: 40 }} />
      <span className="skel" style={{ height: 120, opacity: 0.6 }} />
      <span className="skel" style={{ height: 54 }} />
    </div>
  );
}

function Centre({ mint, entry }: { mint: string; entry: ReturnType<typeof useMarketDetail> }) {
  const lines = useChartLines(mint);
  if (entry.missing) return <NotAMarket />;
  return (
    <>
      {entry.detail ? <MarketHead m={entry.detail} /> : <MarketHeadSkeleton />}
      <Chart key={mint} mint={mint} priceSol={entry.detail?.priceSol ?? null} lines={lines} />
    </>
  );
}

/** The terminal (§4.1). `mint` null is /app: desktop opens the top market, phones show the list. */
export function TradeView({ mint, initialDetail = null }: { mint: string | null; initialDetail?: MarketDetail | null }) {
  const desktop = useIsDesktop();
  const { trending } = useSession();
  const query = useSearchParams();
  const effective = mint ?? trending[0]?.mint ?? null;
  const listOnly = !mint && !desktop;
  const entry = useMarketDetail(listOnly ? null : effective, initialDetail);
  const [side, setSide] = useState<Side>(() => (query.get("side") === "short" ? "short" : "long"));
  const [sheet, setSheet] = useState(false);
  useSideKeys(setSide);
  const m = entry.detail;

  useEffect(() => {
    if (m && mint) document.title = `${m.symbol} · Thyris`;
  }, [m, mint]);

  if (listOnly)
    return (
      <div className="t-phone-list">
        <MarketList selected={null} />
      </div>
    );

  if (desktop)
    return (
      <div className="t-trade">
        <MarketList selected={effective} className="t-col-l" />
        <div className="t-col-c">
          {effective ? (
            <Centre mint={effective} entry={entry} />
          ) : (
            <div className="t-chart-wait">
              <MarketHeadSkeleton />
            </div>
          )}
          <PositionsTabs className="t-col-c-pos" />
        </div>
        <aside aria-label="Order" className="t-col-r scroll-quiet">
          <div className="t-col-r-in">
            <TestBanner />
            {m && <StatusNote m={m} />}
            {m && !entry.missing ? (
              <Ticket key={m.mint} m={m} side={side} setSide={setSide} />
            ) : entry.missing ? (
              <p className="t-empty">Pick a market from the list to trade.</p>
            ) : (
              <TicketSkeleton />
            )}
          </div>
          {m && <PositionCard mint={m.mint} symbol={m.symbol} />}
          <AccountCard />
        </aside>
      </div>
    );

  // phones (§4.7): market screen with the chart, the ticket in a bottom sheet with a handle
  return (
    <div className="t-phone-market">
      {effective && <Centre mint={effective} entry={entry} />}
      {m && (
        <div className="t-phone-cards">
          <TestBanner />
          <StatusNote m={m} />
          <PositionCard mint={m.mint} symbol={m.symbol} />
        </div>
      )}
      {m && !entry.missing && (
        <>
          <div className="t-phone-sides">
            <Button
              variant="long"
              size="lg"
              onClick={() => {
                setSide("long");
                setSheet(true);
              }}
            >
              Long
            </Button>
            <Button
              variant="short"
              size="lg"
              onClick={() => {
                setSide("short");
                setSheet(true);
              }}
            >
              Short
            </Button>
          </div>
          <Modal open={sheet} onClose={() => setSheet(false)} title={`${side === "long" ? "Long" : "Short"} ${m.symbol}`} sheet width={480}>
            <div className="t-sheet-pad t-sheet-ticket">
              <ModeSwitch />
              <Ticket key={m.mint} m={m} side={side} setSide={setSide} onSubmitted={() => setSheet(false)} />
            </div>
          </Modal>
        </>
      )}
    </div>
  );
}
