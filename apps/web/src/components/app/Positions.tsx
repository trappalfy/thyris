"use client";

import {
  formatPct,
  formatSol,
  lamportsToSol,
  priceX18ToSolPerToken,
  solPerTokenToPriceX18,
  type CloseReasonLabel,
  type PaperOrder,
  type PaperTrade,
} from "@thyris/core";
import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { ApiError } from "@/lib/api";
import { storedSlippageE9 } from "@/lib/trade";
import { TxError } from "@/lib/tx";
import { useWallet } from "@/lib/wallet";
import { fmtSigned, fmtTokenPrice, toSolPerToken, tone, usdOf } from "@/lib/fmt";
import { accountTotals, viewPosition, type PositionView } from "@/lib/positions";
import { useMarketDetails } from "@/lib/useMarket";
import { REAL_AVAILABLE, useSession } from "./AppProvider";
import { Modal } from "./Modal";

// ---------------------------------------------------------------- data

/** Positions of the current mode (Test funds or the vault on chain) with live marks, PnL and liquidation prices. */
export function usePositionViews(): PositionView[] {
  const { account, accountPool, params } = useSession();
  const positions = useMemo(() => account?.positions ?? [], [account]);
  const mints = useMemo(() => positions.map((p) => p.mint), [positions]);
  const details = useMarketDetails(mints);
  const index = accountPool && accountPool.borrowIndexX18 > 0n ? accountPool.borrowIndexX18 : null;
  return useMemo(
    () => positions.map((p) => viewPosition(p, details.get(p.mint)?.detail, index, params)),
    [positions, details, index, params],
  );
}

function useClosing() {
  const { account } = useSession();
  return (positionId: string) =>
    Boolean(account?.orders.some((o) => o.positionId === positionId && o.state === "pending" && (o.kind === "close" || o.kind === "decrease")));
}

const REASON_TEXT: Record<CloseReasonLabel, string> = {
  You: "Closed by you",
  TP: "Take profit",
  SL: "Stop loss",
  Liquidated: "Liquidated",
  Settled: "Settled",
  "Profit cap": "Profit cap",
};

function tradeLabel(t: PaperTrade): string {
  if (t.action === "open") return "Opened";
  if (t.action === "increase") return "Increased";
  if (t.action === "liquidation") return "Liquidated";
  if (t.action === "decrease") return t.reason && t.reason !== "You" ? REASON_TEXT[t.reason] : "Reduced";
  return t.reason ? REASON_TEXT[t.reason] : "Closed";
}

const failText = (e: unknown, fallback: string) => (e instanceof ApiError || e instanceof TxError ? e.message : fallback);

const time = (unix: number) =>
  new Date(unix * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

// ---------------------------------------------------------------- actions

function CloseButton({ v, className = "" }: { v: PositionView; className?: string }) {
  const { trade, refreshAccount, notify } = useSession();
  const closing = useClosing()(v.pos.id);
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={closing || busy}
      onClick={async () => {
        if (!trade) return;
        setBusy(true);
        try {
          await trade.close(v.pos, { refX18: v.markX18 ?? 0n, slippageE9: storedSlippageE9() });
          refreshAccount();
        } catch (e) {
          notify(failText(e, "The close did not go through. Try again."), "error");
        } finally {
          setBusy(false);
        }
      }}
      className={`rounded-[4px] border border-line-strong px-2.5 py-1 text-[12.5px] text-text hover:border-ice disabled:border-line disabled:text-text-3 ${className}`}
    >
      {closing || busy ? "Closing…" : "Close"}
    </button>
  );
}

function TpSlEditor({ v, open, onClose }: { v: PositionView; open: boolean; onClose: () => void }) {
  const { trade, unit, solUsd, refreshAccount, notify } = useSession();
  const uid = useId();
  const show = (s: number | null) => (s ? (unit === "usd" ? (s * solUsd).toPrecision(6) : s.toPrecision(6)) : "");
  const [tp, setTp] = useState(show(v.tpSol));
  const [sl, setSl] = useState(show(v.slSol));
  const [err, setErr] = useState<string | null>(null);
  const long = v.pos.side === "long";
  const ref = v.markSol ?? v.entrySol;
  const save = async () => {
    const tpSol = tp ? toSolPerToken(Number(tp), unit, solUsd) : null;
    const slSol = sl ? toSolPerToken(Number(sl), unit, solUsd) : null;
    if (tpSol && (long ? tpSol <= ref : tpSol >= ref)) return setErr(`Take profit must be ${long ? "above" : "below"} the mark price.`);
    if (slSol && (long ? slSol >= ref : slSol <= ref)) return setErr(`Stop loss must be ${long ? "below" : "above"} the mark price.`);
    if (!trade) return;
    try {
      await trade.setTpSl(v.pos, tpSol ? solPerTokenToPriceX18(tpSol, v.pos.decimals) : null, slSol ? solPerTokenToPriceX18(slSol, v.pos.decimals) : null);
      refreshAccount();
      notify("TP/SL saved.", "ok");
      onClose();
    } catch (e) {
      setErr(failText(e, "Could not save. Try again."));
    }
  };
  const field = (id: string, label: string, val: string, set: (s: string) => void) => (
    <div>
      <label htmlFor={id} className="mb-1 block text-[12.5px] text-text-3">
        {label}
      </label>
      <div className="flex h-10 items-center rounded-[4px] border border-line bg-bg-raise px-3 focus-within:border-line-strong">
        <input
          id={id}
          inputMode="decimal"
          value={val}
          onChange={(e) => {
            set(e.target.value.replace(",", ".").replace(/[^0-9.]/g, ""));
            setErr(null);
          }}
          placeholder="None"
          className="num w-full bg-transparent font-mono text-[14px] text-text placeholder:text-text-3 focus:outline-none"
        />
        <span className="text-[12px] text-text-3">{unit === "usd" ? "USD" : "SOL"}</span>
      </div>
    </div>
  );
  return (
    <Modal open={open} onClose={onClose} title={`TP/SL · ${v.pos.symbol} ${long ? "long" : "short"}`} width={380}>
      <div className="flex flex-col gap-3 p-5">
        <p className="num font-mono text-[12.5px] text-text-3">Mark {fmtTokenPrice(ref, unit, solUsd)}</p>
        {field(`${uid}-tp`, "Take profit", tp, setTp)}
        {field(`${uid}-sl`, "Stop loss", sl, setSl)}
        {err && (
          <p role="alert" className="text-[13px] text-short">
            {err}
          </p>
        )}
        <p className="text-[12px] leading-snug text-text-3">Triggers use the pool's average price and close the whole position.</p>
        <button type="button" onClick={() => void save()} className="btn-primary h-11">
          Save
        </button>
      </div>
    </Modal>
  );
}

function TpSlCell({ v }: { v: PositionView }) {
  const { unit, solUsd } = useSession();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="num text-left font-mono text-[12px] text-text-2 hover:text-text" aria-label="Edit take profit and stop loss">
        <span className="block">{v.tpSol ? fmtTokenPrice(v.tpSol, unit, solUsd) : "-"}</span>
        <span className="block text-text-3">{v.slSol ? fmtTokenPrice(v.slSol, unit, solUsd) : "-"}</span>
      </button>
      {open && <TpSlEditor v={v} open={open} onClose={() => setOpen(false)} />}
    </>
  );
}

// ---------------------------------------------------------------- tables

const TH = "px-3 py-2 text-left text-[12px] font-normal text-text-3 whitespace-nowrap";
const TD = "px-3 py-2.5 align-middle whitespace-nowrap";

function Empty({ text }: { text: string }) {
  return <p className="px-4 py-10 text-center text-[13.5px] text-text-3">{text}</p>;
}

function PositionsTable({ views }: { views: PositionView[] }) {
  const { unit, solUsd } = useSession();
  if (!views.length) return <Empty text="No open positions" />;
  return (
    <>
      <table className="hidden w-full text-[13px] md:table" aria-label="Open positions">
        <thead className="border-b border-line">
          <tr>
            <th className={TH}>Market</th>
            <th className={TH}>Size</th>
            <th className={TH}>
              Entry <span className="text-text-3/70">/ Mark</span>
            </th>
            <th className={TH}>PnL</th>
            <th className={TH}>
              Margin <span className="text-text-3/70">/ Liq. price</span>
            </th>
            <th className={TH}>TP/SL</th>
            <th className={TH}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="num font-mono">
          {views.map((v) => (
            <tr key={v.pos.id} className="border-b border-line/60 last:border-0">
              <td className={TD}>
                <Link href={`/app/${v.pos.mint}`} className="font-sans text-text hover:text-ice">
                  {v.pos.symbol}
                </Link>
                <span className={`ml-2 font-sans text-[12px] ${v.pos.side === "long" ? "text-long" : "text-short"}`}>
                  {v.pos.side === "long" ? "Long" : "Short"} {v.pos.leverage}x
                </span>
              </td>
              <td className={TD}>
                <span className="block text-text">{v.valueSol !== null ? `${formatSol(v.valueSol)} SOL` : "-"}</span>
                <span className="block text-[11.5px] text-text-3">{v.sizeTokens.toLocaleString("en-US", { maximumFractionDigits: 0 })} tokens</span>
              </td>
              <td className={TD}>
                <span className="block text-text-2">{fmtTokenPrice(v.entrySol, unit, solUsd)}</span>
                <span className="block text-[11.5px] text-text-3">{fmtTokenPrice(v.markSol, unit, solUsd)}</span>
              </td>
              <td className={TD}>
                <span className={`block ${tone(v.pnlSol)}`}>
                  {fmtSigned(v.pnlSol)} SOL <span className="text-[11.5px]">{formatPct(v.pnlFrac, 1)}</span>
                </span>
                <span className="block text-[11.5px] text-text-3">{usdOf(v.pnlSol, solUsd)}</span>
              </td>
              <td className={TD}>
                <span className="block text-text-2">{formatSol(v.collateralSol)} SOL</span>
                <span className="block text-[11.5px] text-short/80">{fmtTokenPrice(v.liqSol, unit, solUsd)}</span>
              </td>
              <td className={TD}>
                <TpSlCell v={v} />
              </td>
              <td className={`${TD} text-right`}>
                <CloseButton v={v} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="flex flex-col divide-y divide-line md:hidden">
        {views.map((v) => (
          <li key={v.pos.id}>
            <PositionBody v={v} />
          </li>
        ))}
      </ul>
    </>
  );
}

function OrdersTable({ orders }: { orders: PaperOrder[] }) {
  const { unit, solUsd, trade, refreshAccount, notify, known } = useSession();
  if (!orders.length) return <Empty text="No open orders" />;
  const cancel = async (o: PaperOrder) => {
    if (!trade) return;
    try {
      await trade.cancel(o);
      refreshAccount();
    } catch (e) {
      notify(failText(e, "Could not cancel. Try again."), "error");
    }
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead className="border-b border-line">
          <tr>
            <th className={TH}>Market</th>
            <th className={TH}>Type</th>
            <th className={TH}>Margin</th>
            <th className={`${TH} hidden sm:table-cell`}>Price</th>
            <th className={`${TH} hidden sm:table-cell`}>Placed</th>
            <th className={TH}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="num font-mono">
          {orders.map((o) => {
            const priceSol = o.priceX18 && o.priceX18 !== "0" ? priceX18ToSolPerToken(BigInt(o.priceX18), known.get(o.mint)?.decimals ?? 6) : null;
            const type = o.kind === "limit" ? "Limit" : o.kind === "market" ? "Market" : o.kind === "close" ? "Close" : "Reduce";
            return (
              <tr key={o.id} className="border-b border-line/60 last:border-0">
                <td className={TD}>
                  <span className="font-sans text-text">{o.symbol}</span>
                  <span className={`ml-2 font-sans text-[12px] ${o.side === "long" ? "text-long" : "text-short"}`}>{o.side === "long" ? "Long" : "Short"}</span>
                </td>
                <td className={`${TD} font-sans text-text-2`}>{o.kind === "market" || o.kind === "close" || o.kind === "decrease" ? `${type}, filling` : type}</td>
                <td className={`${TD} text-text-2`}>{o.collateral !== "0" ? `${formatSol(lamportsToSol(BigInt(o.collateral)))} SOL` : "-"}</td>
                <td className={`${TD} hidden text-text-2 sm:table-cell`}>{o.kind === "limit" ? fmtTokenPrice(priceSol, unit, solUsd) : "Average"}</td>
                <td className={`${TD} hidden text-text-3 sm:table-cell`}>{time(o.createdAt)}</td>
                <td className={`${TD} text-right`}>
                  {o.kind === "limit" && (
                    <button type="button" onClick={() => void cancel(o)} className="rounded-[4px] border border-line-strong px-2.5 py-1 font-sans text-[12.5px] text-text hover:border-ice">
                      Cancel
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TradesTable({ trades }: { trades: PaperTrade[] }) {
  const { unit, solUsd } = useSession();
  if (!trades.length) return <Empty text="No trades yet" />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead className="border-b border-line">
          <tr>
            <th className={TH}>Time</th>
            <th className={TH}>Market</th>
            <th className={TH}>Event</th>
            <th className={`${TH} hidden sm:table-cell`}>Price</th>
            <th className={TH}>PnL</th>
            <th className={`${TH} hidden sm:table-cell`}>Fees</th>
          </tr>
        </thead>
        <tbody className="num font-mono">
          {trades.map((t) => (
            <tr key={t.id} className="border-b border-line/60 last:border-0">
              <td className={`${TD} text-text-3`}>{time(t.at)}</td>
              <td className={TD}>
                <span className="font-sans text-text">{t.symbol}</span>
                <span className={`ml-2 font-sans text-[12px] ${t.side === "long" ? "text-long" : "text-short"}`}>{t.side === "long" ? "Long" : "Short"}</span>
              </td>
              <td className={`${TD} font-sans text-text-2`}>{tradeLabel(t)}</td>
              <td className={`${TD} hidden text-text-2 sm:table-cell`}>{fmtTokenPrice(t.priceSol, unit, solUsd)}</td>
              <td className={`${TD} ${tone(t.pnlSol)}`}>{t.pnlSol === null ? "-" : `${fmtSigned(t.pnlSol)} SOL`}</td>
              <td className={`${TD} hidden text-text-3 sm:table-cell`}>{formatSol(t.feesSol, 6)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Positions / Open orders / Trades (§8.3). */
export function PositionsTabs({ className = "" }: { className?: string }) {
  const { account, mode, paperError, realError } = useSession();
  const { account: wallet } = useWallet();
  const views = usePositionViews();
  const [tab, setTab] = useState<"positions" | "orders" | "trades">("positions");
  const orders = account?.orders.filter((o) => o.state === "pending") ?? [];
  const trades = account?.trades ?? [];
  const real = mode === "real";
  const tabs = [
    { id: "positions" as const, label: "Positions", n: views.length },
    { id: "orders" as const, label: "Open orders", n: orders.length },
    { id: "trades" as const, label: "Trades", n: 0 },
  ];
  return (
    <section aria-label="Your activity" className={`flex min-h-0 flex-col rounded-[6px] border border-line bg-panel ${className}`}>
      <div role="tablist" className="flex shrink-0 items-center gap-1 border-b border-line px-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b px-3 py-2.5 text-[13.5px] transition-colors ${tab === t.id ? "border-ice text-text" : "border-transparent text-text-3 hover:text-text-2"}`}
          >
            {t.label}
            {t.n > 0 && <span className="num ml-1.5 font-mono text-[11.5px] text-text-3">{t.n}</span>}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="scroll-thin min-h-0 flex-1 overflow-auto">
        {real && !REAL_AVAILABLE ? (
          <Empty text="Real SOL positions appear here after launch." />
        ) : real && !wallet ? (
          <Empty text="Connect your wallet to see your Real SOL positions." />
        ) : !account ? (
          (real ? realError : paperError) ? (
            <Empty text={real ? "Your positions did not load. It will retry in a moment." : "Your test account did not load. It will retry in a moment."} />
          ) : (
            <div className="skeleton m-4 h-16 opacity-50" aria-hidden="true" />
          )
        ) : tab === "positions" ? (
          <PositionsTable views={views} />
        ) : tab === "orders" ? (
          <OrdersTable orders={orders} />
        ) : real ? (
          <Empty text="Real SOL fills are listed in your wallet's activity." />
        ) : (
          <TradesTable trades={trades} />
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- cards

function KV({ k, v, cls = "text-text" }: { k: string; v: React.ReactNode; cls?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-[3px] text-[13px]">
      <dt className="text-text-3">{k}</dt>
      <dd className={`num text-right font-mono ${cls}`}>{v}</dd>
    </div>
  );
}

function PositionBody({ v }: { v: PositionView }) {
  const { unit, solUsd } = useSession();
  return (
    <div className="px-4 py-3">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[14px]">
          <span className="text-text">{v.pos.symbol}</span>
          <span className={`ml-2 text-[12.5px] ${v.pos.side === "long" ? "text-long" : "text-short"}`}>
            {v.pos.side === "long" ? "Long" : "Short"} {v.pos.leverage}x
          </span>
        </span>
        <CloseButton v={v} />
      </div>
      <dl>
        <KV k="Size" v={v.valueSol !== null ? `${formatSol(v.valueSol)} SOL` : "-"} />
        <KV k="Entry" v={fmtTokenPrice(v.entrySol, unit, solUsd)} cls="text-text-2" />
        <KV k="Mark" v={fmtTokenPrice(v.markSol, unit, solUsd)} cls="text-text-2" />
        <KV
          k="PnL"
          v={
            <>
              {fmtSigned(v.pnlSol)} SOL <span className="text-text-3">{usdOf(v.pnlSol, solUsd)}</span>
            </>
          }
          cls={tone(v.pnlSol)}
        />
        <KV k="Margin" v={`${formatSol(v.collateralSol)} SOL`} cls="text-text-2" />
        <KV k="Liq. price" v={fmtTokenPrice(v.liqSol, unit, solUsd)} cls="text-text-2" />
        <div className="flex items-baseline justify-between gap-3 py-[3px] text-[13px]">
          <dt className="text-text-3">TP/SL</dt>
          <dd>
            <TpSlCell v={v} />
          </dd>
        </div>
      </dl>
    </div>
  );
}

/** "Your position" on the market being viewed (§8.1). */
export function PositionCard({ mint, symbol }: { mint: string; symbol: string }) {
  const views = usePositionViews().filter((v) => v.pos.mint === mint);
  return (
    <section aria-label="Your position" className="rounded-[6px] border border-line bg-panel">
      <h2 className="px-4 pb-1 pt-3.5 text-[15px] text-text">Your position</h2>
      {views.length === 0 ? (
        <p className="px-4 pb-6 pt-4 text-center text-[13.5px] text-text-3">No {symbol} position</p>
      ) : (
        <ul className="divide-y divide-line">
          {views.map((v) => (
            <li key={v.pos.id}>
              <PositionBody v={v} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Account card (§8.3): equity, available, margin used, and which money this is. */
export function AccountCard() {
  const { mode, account, vault, solUsd, resetPaper, notify } = useSession();
  const views = usePositionViews();
  const test = mode === "test";
  const t = account && (test || vault) ? accountTotals(BigInt(account.balance), views) : null;
  const row = (k: string, lamports: bigint | undefined) => (
    <KV
      k={k}
      v={
        lamports === undefined ? (
          "-"
        ) : (
          <>
            {formatSol(lamportsToSol(lamports))} SOL
            {solUsd > 0 && <span className="ml-1.5 text-text-3">{usdOf(lamportsToSol(lamports), solUsd)}</span>}
          </>
        )
      }
    />
  );
  return (
    <section aria-label="Account" className="rounded-[6px] border border-line bg-panel px-4 pb-3 pt-3.5">
      <div className="mb-1.5 flex items-center justify-between">
        <h2 className="text-[15px] text-text">Account</h2>
        {test ? (
          <span className="rounded-[4px] border border-warn/40 px-2 py-0.5 text-[11.5px] text-warn">Test funds</span>
        ) : (
          <Link href="/app/vault" className="rounded-[4px] border border-line-strong px-2 py-0.5 text-[11.5px] text-text-2 hover:text-text">
            {vault ? "Your vault" : "No vault yet"}
          </Link>
        )}
      </div>
      <dl>
        {row("Equity", t?.equity ?? (test ? undefined : 0n))}
        {row("Available", t?.available ?? (test ? undefined : 0n))}
        {row("Margin used", t?.marginUsed ?? (test ? undefined : 0n))}
      </dl>
      {test && (
        <button
          type="button"
          onClick={() => void resetPaper().catch(() => notify("Reset did not go through. Try again.", "error"))}
          className="mt-2 text-[12.5px] text-text-3 underline-offset-2 hover:text-text-2 hover:underline"
        >
          Reset test balance
        </button>
      )}
    </section>
  );
}

/** Test funds / Real SOL switch (§8.1, right column top). */
export function ModeSwitch() {
  const { mode, setMode } = useSession();
  return (
    <div role="radiogroup" aria-label="Money" className="grid grid-cols-2 gap-1 rounded-[6px] border border-line bg-panel p-1">
      {(
        [
          ["test", "Test funds"],
          ["real", "Real SOL"],
        ] as const
      ).map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={mode === id}
          onClick={() => setMode(id)}
          className={`h-8 rounded-[4px] text-[13.5px] transition-colors ${
            mode === id ? (id === "test" ? "border border-warn/40 bg-panel-2 text-warn" : "border border-line-strong bg-panel-2 text-text") : "text-text-3 hover:text-text-2"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** The plate above the ticket in Test funds mode (§6.4). */
export function TestBanner() {
  const { mode, resetPaper, notify } = useSession();
  if (mode !== "test") return null;
  return (
    <div className="rounded-[6px] border border-warn/30 bg-[#17150d] px-3 py-2.5 text-[13px] leading-snug text-warn">
      You&apos;re trading with test funds. Prices are live, money isn&apos;t.{" "}
      <button
        type="button"
        onClick={() => void resetPaper().catch(() => notify("Reset did not go through. Try again.", "error"))}
        className="underline underline-offset-2 hover:text-[#f0d79c]"
      >
        Reset test balance
      </button>
    </div>
  );
}
