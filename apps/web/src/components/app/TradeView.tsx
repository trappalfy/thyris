"use client";

import { ERROR_COPY, type MarketDetail, type Side } from "@thyris/core";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useIsDesktop } from "@/lib/useMedia";
import { useMarketDetail } from "@/lib/useMarket";
import { useSession } from "./AppProvider";
import { MarketHeader, MarketHeaderSkeleton } from "./MarketHeader";
import { MarketsPanel } from "./MarketsPanel";
import { Modal } from "./Modal";
import { AccountCard, ModeSwitch, PositionCard, PositionsTabs, TestBanner, usePositionViews } from "./Positions";
import { PriceChart, type ChartLine } from "./PriceChart";
import { Ticket } from "./Ticket";

function StatusBanner({ m }: { m: MarketDetail }) {
  if (m.status === "active") return null;
  const text = m.status === "reduceOnly" ? ERROR_COPY.ReduceOnly() : m.status === "settling" ? ERROR_COPY.Settling() : ERROR_COPY.Delisted();
  return <div className="rounded-[6px] border border-warn/30 bg-[#17150d] px-3 py-2.5 text-[13px] leading-snug text-warn">{text}</div>;
}

function NotAMarket() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <p className="text-[16px] text-text">This token isn&apos;t a market yet.</p>
      <p className="max-w-[420px] text-[13.5px] leading-relaxed text-text-3">
        Markets open for tokens that moved to a PumpSwap pool and hold enough liquidity. Leverage follows the depth of the pool.
      </p>
      <Link href="/app/markets" className="btn-quiet mt-2 h-10 text-[14px]">
        See all markets
      </Link>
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

/** L / S pick the side while nobody is typing (§8.7). */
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

function ChartCard({ mint, entry }: { mint: string; entry: ReturnType<typeof useMarketDetail> }) {
  const lines = useChartLines(mint);
  return (
    <section aria-label="Market" className="flex min-h-[380px] flex-col gap-3 rounded-[6px] border border-line bg-panel p-4 lg:min-h-0 lg:flex-[3]">
      {entry.missing ? (
        <NotAMarket />
      ) : (
        <>
          {entry.detail ? <MarketHeader m={entry.detail} /> : <MarketHeaderSkeleton />}
          <div className="min-h-0 flex-1">
            <PriceChart key={mint} mint={mint} lines={lines} />
          </div>
        </>
      )}
    </section>
  );
}

function TicketCard({ m, side, setSide, onSubmitted }: { m: MarketDetail; side: Side; setSide: (s: Side) => void; onSubmitted?: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <TestBanner />
      <StatusBanner m={m} />
      <Ticket key={m.mint} m={m} side={side} setSide={setSide} onSubmitted={onSubmitted} />
    </div>
  );
}

function TicketSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden="true">
      <div className="skeleton h-11" />
      <div className="skeleton h-8 w-1/2" />
      <div className="skeleton h-16" />
      <div className="skeleton h-9" />
      <div className="skeleton h-28 opacity-60" />
      <div className="skeleton h-12" />
    </div>
  );
}

/** The terminal (§8.1). `mint` null = /app: desktop opens the top market, phones show the list. */
export function TradeView({ mint, initialDetail = null }: { mint: string | null; initialDetail?: MarketDetail | null }) {
  const desktop = useIsDesktop();
  const { trending } = useSession();
  const effective = mint ?? trending[0]?.mint ?? null;
  const listOnly = !mint && !desktop;
  const entry = useMarketDetail(listOnly ? null : effective, initialDetail);
  const [side, setSide] = useState<Side>("long");
  const [sheet, setSheet] = useState(false);
  useSideKeys(setSide);
  const m = entry.detail;

  useEffect(() => {
    if (m) document.title = `${m.symbol} · Thyris`;
  }, [m]);

  if (listOnly)
    return (
      <div className="flex flex-1 flex-col p-2">
        <MarketsPanel selected={null} className="flex-1" />
      </div>
    );

  if (desktop)
    return (
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(250px,300px)_minmax(0,1fr)_minmax(310px,350px)] gap-2 p-2">
        <MarketsPanel selected={effective} />
        <div className="flex min-h-0 flex-col gap-2">
          {effective ? (
            <ChartCard mint={effective} entry={entry} />
          ) : (
            <section className="flex flex-[3] items-center justify-center rounded-[6px] border border-line bg-panel">
              <MarketHeaderSkeleton />
            </section>
          )}
          <PositionsTabs className="min-h-[190px] flex-[2]" />
        </div>
        <aside aria-label="Order" className="scroll-thin flex min-h-0 flex-col gap-2 overflow-y-auto">
          <ModeSwitch />
          <section aria-label="Ticket" className="rounded-[6px] border border-line bg-panel p-4">
            {m && !entry.missing ? <TicketCard m={m} side={side} setSide={setSide} /> : entry.missing ? <p className="text-[13.5px] text-text-3">Pick a market to trade.</p> : <TicketSkeleton />}
          </section>
          {m && <PositionCard mint={m.mint} symbol={m.symbol} />}
          <AccountCard />
        </aside>
      </div>
    );

  // phones: market screen with chart, ticket in a bottom sheet (§8.5)
  return (
    <div className="flex flex-col gap-2 p-2 pb-20">
      {effective && <ChartCard mint={effective} entry={entry} />}
      {m && <PositionCard mint={m.mint} symbol={m.symbol} />}
      {m && (
        <>
          <div className="fixed inset-x-0 bottom-[calc(48px+env(safe-area-inset-bottom))] z-30 grid grid-cols-2 gap-2 border-t border-line bg-bg-raise p-2">
            <button
              type="button"
              onClick={() => {
                setSide("long");
                setSheet(true);
              }}
              className="h-12 rounded-[6px] bg-long-bg text-[15px] text-long"
            >
              Long
            </button>
            <button
              type="button"
              onClick={() => {
                setSide("short");
                setSheet(true);
              }}
              className="h-12 rounded-[6px] bg-short-bg text-[15px] text-short"
            >
              Short
            </button>
          </div>
          <Modal open={sheet} onClose={() => setSheet(false)} title={`${side === "long" ? "Long" : "Short"} ${m.symbol}`} sheet width={480}>
            <div className="flex flex-col gap-3 p-4">
              <ModeSwitch />
              <TicketCard m={m} side={side} setSide={setSide} onSubmitted={() => setSheet(false)} />
            </div>
          </Modal>
        </>
      )}
    </div>
  );
}
