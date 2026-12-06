"use client";

import {
  E9,
  ERROR_COPY,
  SLOT_SECONDS_EST,
  X18,
  e9,
  fillPriceX18,
  formatSol,
  fromE9,
  lamportsToSol,
  priceX18ToSolPerToken,
  quoteOpen,
  solPerTokenToPriceX18,
  solToLamports,
  ticketButton,
  type LimitError,
  type MarketDetail,
  type PaperPosition,
  type ProtocolParams,
  type Side,
  type TicketQuote,
} from "@thyris/core";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { TxError } from "@/lib/tx";
import { fmtTokenPrice, toSolPerToken } from "@/lib/fmt";
import { useSlotNow } from "@/lib/slot";
import { useWallet } from "@/lib/wallet";
import { REAL_AVAILABLE, useSession } from "./AppProvider";

const SLIPPAGES = ["0.5", "1", "2"];

function limitCopy(err: LimitError, q: TicketQuote, p: ProtocolParams, leverage: bigint): string {
  switch (err) {
    case "BelowMinCollateral":
      return ERROR_COPY.BelowMinCollateral(formatSol(lamportsToSol(p.minCollateralLamports)));
    case "AboveMaxCollateral":
      return ERROR_COPY.AboveMaxCollateral(formatSol(lamportsToSol(p.maxCollateralLamports)));
    case "LeverageTooHigh":
      return ERROR_COPY.LeverageTooHigh(String(q.lMax));
    case "PoolTooThin":
      return ERROR_COPY.PoolTooThin(formatSol(lamportsToSol(q.limits.maxCollateral * leverage), 2));
    case "SideFull":
    case "NetExposure":
      return ERROR_COPY.SideFull();
  }
}

/** A popover anchored under a trigger; Esc and outside clicks close it. */
function Pop({ open, onClose, children, align = "right" }: { open: boolean; onClose: () => void; children: React.ReactNode; align?: "left" | "right" }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key === "Escape") onClose();
      } else if (!ref.current?.parentElement?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", h);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", h);
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div
      ref={ref}
      className={`absolute top-[calc(100%+6px)] z-30 w-60 rounded-[6px] border border-line-strong bg-panel p-3 shadow-[0_12px_32px_rgba(0,0,0,0.45)] ${align === "right" ? "right-0" : "left-0"}`}
    >
      {children}
    </div>
  );
}

function Row({ label, value, hint, title }: { label: string; value: React.ReactNode; hint?: React.ReactNode; title?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-[3px] text-[13px]">
      <dt className="text-text-3" title={title}>
        {label}
      </dt>
      <dd className="num text-right font-mono text-text-2">
        {value}
        {hint && <span className="ml-1.5 text-text-3">{hint}</span>}
      </dd>
    </div>
  );
}

function Check({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-[13px] text-text-2 select-none">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" />
      <span
        aria-hidden="true"
        className="flex h-4 w-4 items-center justify-center rounded-[3px] border border-line-strong bg-bg-raise peer-checked:border-ice peer-checked:bg-ice peer-focus-visible:outline peer-focus-visible:outline-1 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ice"
      >
        {checked && (
          <svg width="10" height="10" viewBox="0 0 16 16">
            <path d="M3 8.5l3 3 7-7" fill="none" stroke="#07110f" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
      {label}
    </label>
  );
}

function PriceInput({ id, label, value, onChange, unit, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; unit: string; hint?: React.ReactNode }) {
  return (
    <div className="min-w-0 flex-1">
      <label htmlFor={id} className="mb-1 block text-[12px] text-text-3">
        {label}
      </label>
      <div className="flex h-9 items-center rounded-[4px] border border-line bg-bg-raise px-2.5 focus-within:border-line-strong">
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value.replace(",", ".").replace(/[^0-9.]/g, ""))}
          placeholder="0"
          className="num w-full min-w-0 bg-transparent font-mono text-[13px] text-text placeholder:text-text-3 focus:outline-none"
        />
        <span className="ml-1 text-[11.5px] text-text-3">{unit}</span>
      </div>
      {hint && <div className="num mt-1 font-mono text-[11px] text-text-3">{hint}</div>}
    </div>
  );
}

const pctFrom = (level: number | null, ref: number) => (level && ref > 0 ? (level - ref) / ref : null);
const pctText = (f: number | null) => (f === null ? "" : `${f >= 0 ? "+" : "-"}${Math.abs(f * 100).toFixed(1)}%`);

/** The order ticket (§8.2). Quotes with the same core math the engine fills with. */
export function Ticket({ m, side, setSide, onSubmitted }: { m: MarketDetail; side: Side; setSide: (s: Side) => void; onSubmitted?: () => void }) {
  const { mode, setMode, unit, solUsd, account: acct, accountPool, vault, realError, trade, params, refreshAccount, notify, setWalletOpen } = useSession();
  const { account } = useWallet();
  const uid = useId();
  const test = mode === "test";
  const lMax = m.lMax;

  const [leverage, setLeverage] = useState(() => Math.max(1, Math.min(5, lMax || 1)));
  useEffect(() => {
    if (lMax > 0 && leverage > lMax) setLeverage(lMax);
  }, [lMax, leverage]);
  const [levOpen, setLevOpen] = useState(false);
  const [kind, setKind] = useState<"market" | "limit">("market");
  const [slip, setSlip] = useState("1");
  const [slipOpen, setSlipOpen] = useState(false);
  useEffect(() => {
    const s = localStorage.getItem("thyris:slippage");
    if (s && Number(s) > 0 && Number(s) <= 5) setSlip(s);
  }, []);
  const saveSlip = (s: string) => {
    setSlip(s);
    if (Number(s) > 0 && Number(s) <= 5) localStorage.setItem("thyris:slippage", s);
  };
  const [sizeUnit, setSizeUnit] = useState<"usd" | "sol">(unit);
  const [input, setInput] = useState("");
  const [exact, setExact] = useState<bigint | null>(null);
  const [limitIn, setLimitIn] = useState("");
  const [tpsl, setTpsl] = useState(false);
  const [tpIn, setTpIn] = useState("");
  const [slIn, setSlIn] = useState("");
  const [reduceOnly, setReduceOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  // the first Real SOL order is confirmed once (§13 R12)
  const [confirming, setConfirming] = useState(false);
  const slot = useSlotNow(400);

  const L = BigInt(leverage);
  // free margin: the paper balance, or the vault's SOL above rent in Real SOL mode
  const available = acct ? BigInt(acct.balance) : 0n;
  const priceUnit = unit === "usd" ? "USD" : "SOL";
  const refSol = m.oracle ? priceX18ToSolPerToken(BigInt(m.oracle.twapX18), m.decimals) : m.priceSol;

  // ---------------------------------------------------------------- size
  const typedNotional = useMemo(() => {
    const v = Number(input);
    if (!(v > 0)) return 0n;
    const sol = sizeUnit === "sol" ? v : solUsd > 0 ? v / solUsd : 0;
    return sol > 0 ? solToLamports(sol.toFixed(9)) : 0n;
  }, [input, sizeUnit, solUsd]);
  const collateral = exact ?? (L > 0n ? typedNotional / L : 0n);
  const notional = collateral * L;

  // ---------------------------------------------------------------- prices
  const limitSol = kind === "limit" ? toSolPerToken(Number(limitIn), unit, solUsd) : null;
  // market orders fill at the worse of spot and TWAP for the trader (TWAP alone when the price is stale)
  const fillAt = (s: Side, isOpen: boolean) =>
    m.oracle ? fillPriceX18(s, isOpen, m.oracle.stale ? undefined : BigInt(m.oracle.spotX18), BigInt(m.oracle.twapX18)) : 0n;
  const execX18 = kind === "limit" ? (limitSol ? solPerTokenToPriceX18(limitSol, m.decimals) : 0n) : fillAt(side, true);
  const execSol = execX18 > 0n ? priceX18ToSolPerToken(execX18, m.decimals) : 0;
  const tpSol = tpsl ? toSolPerToken(Number(tpIn), unit, solUsd) : null;
  const slSol = tpsl ? toSolPerToken(Number(slIn), unit, solUsd) : null;

  // ---------------------------------------------------------------- pool snapshot
  const poolSnap = useMemo(
    () => (accountPool ? { equity: accountPool.equity, locked: accountPool.locked, absNetExposure: accountPool.absNetExposure } : { equity: 0n, locked: 0n, absNetExposure: 0n }),
    [accountPool],
  );
  const marketSnap = useMemo(
    () => ({
      twapX18: execX18,
      depthSafe: m.oracle ? BigInt(m.oracle.depthSafe) : 0n,
      oi: { longNotional: BigInt(m.oi.longNotional), shortNotional: BigInt(m.oi.shortNotional) },
    }),
    [execX18, m.oracle, m.oi],
  );

  const quote = useMemo(() => {
    if (collateral <= 0n || execX18 <= 0n || L <= 0n) return null;
    try {
      return quoteOpen({ side, collateral, leverage: L }, marketSnap, poolSnap, params);
    } catch {
      return null;
    }
  }, [side, collateral, L, execX18, marketSnap, poolSnap, params]);

  // largest margin every limit allows right now, for the Max button
  const maxCollateral = useMemo(() => {
    let cap = available < params.maxCollateralLamports ? available : params.maxCollateralLamports;
    if (marketSnap.twapX18 > 0n && marketSnap.depthSafe > 0n && L > 0n) {
      try {
        const probe = quoteOpen({ side, collateral: params.minCollateralLamports, leverage: L }, marketSnap, poolSnap, params);
        if (probe.limits.maxCollateral < cap) cap = probe.limits.maxCollateral;
      } catch {
        /* ignore */
      }
    }
    return cap > 0n ? cap : 0n;
  }, [available, params, marketSnap, poolSnap, side, L]);

  // ---------------------------------------------------------------- reduce only target
  const reduceTarget: PaperPosition | null = useMemo(() => {
    if (!reduceOnly || !acct) return null;
    const opposite = side === "long" ? "short" : "long";
    return acct.positions.find((p) => p.mint === m.mint && p.side === opposite) ?? null;
  }, [reduceOnly, acct, side, m.mint]);
  const reduceFractionE9 = useMemo(() => {
    if (!reduceTarget || notional <= 0n || execX18 <= 0n) return null;
    const posValue = (BigInt(reduceTarget.size) * execX18) / X18;
    if (posValue <= 0n) return null;
    const f = (notional * E9) / posValue;
    return f >= E9 ? E9 : f;
  }, [reduceTarget, notional, execX18]);

  // ---------------------------------------------------------------- pending order
  const pending = pendingId ? acct?.orders.find((o) => o.id === pendingId) : undefined;
  // a Real SOL request shows up on chain a moment after the wallet confirms; give it a few polls
  const pendingSince = useRef(0);
  useEffect(() => {
    if (!pendingId || !acct) return;
    if (pending && pending.state === "pending") return;
    if (!pending && Date.now() - pendingSince.current < 10_000) return;
    setPendingId(null);
  }, [pendingId, acct, pending]);
  const slotsLeft = pending && slot > 0 ? Math.max(0, Number(BigInt(pending.createdSlot) + params.requestTtlSlots) - slot) : undefined;

  // ---------------------------------------------------------------- what blocks the order
  const blocked = useMemo((): string | undefined => {
    if (m.status === "settling") return ERROR_COPY.Settling();
    if (m.status === "delisted") return ERROR_COPY.Delisted();
    if (reduceOnly) {
      if (!reduceTarget) return `You have no ${side === "long" ? "short" : "long"} position here to reduce.`;
      if (kind === "limit") return "Reduce only works with market orders.";
      return undefined;
    }
    if (!test && vault?.recovery.active) return "Recovery is running on this vault, so new positions are paused.";
    if (m.status === "reduceOnly" || lMax === 0) return ERROR_COPY.ReduceOnly();
    if (kind === "market" && (!m.oracle || m.oracle.stale || m.oracle.deviates)) return ERROR_COPY.PriceCatchingUp();
    if (kind === "limit" && !limitSol) return "Enter a limit price.";
    if (leverage > lMax) return ERROR_COPY.LeverageTooHigh(String(lMax));
    if (!quote) return ERROR_COPY.BelowMinCollateral(formatSol(lamportsToSol(params.minCollateralLamports)));
    if (quote.limits.error) return limitCopy(quote.limits.error, quote, params, L);
    if ((test || vault) && collateral > available) return ERROR_COPY.NotEnoughMargin(formatSol(lamportsToSol(collateral - available)));
    if (tpsl && execSol > 0) {
      const up = side === "long";
      if (tpSol && (up ? tpSol <= execSol : tpSol >= execSol)) return `Take profit must be ${up ? "above" : "below"} the entry price.`;
      if (slSol && (up ? slSol >= execSol : slSol <= execSol)) return `Stop loss must be ${up ? "below" : "above"} the entry price.`;
    }
    return undefined;
  }, [m.status, m.oracle, reduceOnly, reduceTarget, side, kind, lMax, limitSol, leverage, quote, params, L, test, vault, collateral, available, tpsl, execSol, tpSol, slSol]);

  const sizeEntered = collateral > 0n;
  const btn = ticketButton({
    mode,
    connected: Boolean(account),
    hasVault: Boolean(vault),
    vaultBalance: vault?.balance ?? 0n,
    sizeEntered,
    blockedReason: blocked,
    pendingSlotsLeft: pending?.state === "pending" ? (slotsLeft ?? Number(params.requestTtlSlots)) : undefined,
    side,
  });

  // ---------------------------------------------------------------- actions
  const setPct = (pct: number | "max") => {
    const c = pct === "max" ? maxCollateral : (available * BigInt(pct)) / 100n;
    setExact(c);
    const sol = lamportsToSol(c * L);
    setInput(sizeUnit === "sol" ? sol.toFixed(4).replace(/\.?0+$/, "") : (sol * solUsd).toFixed(2));
    setError(null);
  };

  const submit = async () => {
    if (!trade || btn.kind !== "submit") return;
    setBusy(true);
    setError(null);
    // slippage is typed in percent; the engine and the program take a fraction in E9
    const slippageE9 = e9(slip) / 100n;
    const refX18 = reduceOnly && reduceTarget ? fillAt(reduceTarget.side, false) : fillAt(side, true);
    try {
      if (reduceOnly && reduceTarget) {
        const id = await trade.close(reduceTarget, {
          ...(reduceFractionE9 && reduceFractionE9 < E9 ? { fractionE9: reduceFractionE9 } : {}),
          refX18,
          slippageE9,
        });
        pendingSince.current = Date.now();
        setPendingId(id);
      } else {
        const id = await trade.open({
          mint: m.mint,
          side,
          kind,
          collateral,
          leverage,
          slippageE9,
          refX18,
          limitX18: kind === "limit" && limitSol ? solPerTokenToPriceX18(limitSol, m.decimals) : null,
          tpX18: tpsl && tpSol ? solPerTokenToPriceX18(tpSol, m.decimals) : null,
          slX18: tpsl && slSol ? solPerTokenToPriceX18(slSol, m.decimals) : null,
        });
        if (kind === "market") {
          pendingSince.current = Date.now();
          setPendingId(id);
        } else notify("Limit order placed.", "ok");
      }
      setInput("");
      setExact(null);
      refreshAccount();
      onSubmitted?.();
    } catch (e) {
      setError(e instanceof ApiError || e instanceof TxError ? e.message : "The order did not go through. Try again.");
    } finally {
      setBusy(false);
    }
  };

  // ---------------------------------------------------------------- view
  const symbol = m.symbol;
  const button = (() => {
    const base = "flex h-12 w-full items-center justify-center rounded-[6px] text-[15px] font-medium transition-colors";
    // Real SOL: the vault is read from chain after connecting; don't flash "Create your vault" meanwhile
    if (!test && REAL_AVAILABLE && account && !acct)
      return (
        <button type="button" disabled className={`${base} bg-panel-2 text-text-3`} aria-live="polite">
          {realError ? "Could not read your vault. Retrying…" : "Loading your vault…"}
        </button>
      );
    switch (btn.kind) {
      case "connect":
        return (
          <button type="button" className={`${base} bg-ice text-on-ice hover:bg-ice-hi`} onClick={() => setWalletOpen(true)}>
            Connect wallet
          </button>
        );
      case "createVault":
        return (
          <Link href="/app/vault" className={`${base} bg-ice text-on-ice hover:bg-ice-hi`}>
            Create your vault
          </Link>
        );
      case "addMargin":
        return (
          <Link href="/app/vault" className={`${base} bg-ice text-on-ice hover:bg-ice-hi`}>
            Add margin
          </Link>
        );
      case "waiting":
        return (
          <button type="button" disabled className={`${base} bg-panel-2 text-text-2`} aria-live="polite">
            Waiting for fill…
            {slotsLeft !== undefined && <span className="num ml-2 font-mono text-[13px] text-text-3">{Math.ceil(slotsLeft * SLOT_SECONDS_EST)}s</span>}
          </button>
        );
      case "submit":
        return (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!test && !localStorage.getItem("thyris:real-confirmed")) setConfirming(true);
              else void submit();
            }}
            className={`${base} ${side === "long" ? "bg-long hover:bg-[#98e3c7]" : "bg-short hover:bg-[#eeaa9f]"} text-on-ice disabled:opacity-70`}
          >
            {reduceOnly ? `Reduce ${symbol}` : `${side === "long" ? "Long" : "Short"} ${symbol}`}
          </button>
        );
      default:
        return (
          <button type="button" disabled className={`${base} bg-panel-2 text-text-3`}>
            {side === "long" ? "Long" : "Short"} {symbol}
          </button>
        );
    }
  })();
  const helper = btn.kind === "enterSize" ? "Enter a size" : btn.kind === "blocked" ? btn.reason : null;

  const liqSol = quote && quote.liqPriceX18 > 0n ? priceX18ToSolPerToken(quote.liqPriceX18, m.decimals) : null;
  const usd = (lamports: bigint) => (solUsd ? ` ≈ $${(lamportsToSol(lamports) * solUsd).toLocaleString("en-US", { maximumFractionDigits: 2 })}` : "");

  return (
    <div className="flex flex-col gap-3">
      {!test && !REAL_AVAILABLE && (
        <div className="rounded-[6px] border border-line-strong bg-panel-2 px-3 py-2.5 text-[13px] leading-snug text-text-2">
          Real SOL trading opens at launch. Test funds work now.{" "}
          <button type="button" onClick={() => setMode("test")} className="text-ice underline underline-offset-2 hover:text-ice-hi">
            Use test funds
          </button>
        </div>
      )}

      {/* side + leverage */}
      <div className="flex gap-2">
        <div role="radiogroup" aria-label="Side" className="grid flex-1 grid-cols-2 gap-2">
          {(["long", "short"] as const).map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={side === s}
              onClick={() => setSide(s)}
              title={s === "long" ? "Long (L)" : "Short (S)"}
              className={`h-11 rounded-[6px] text-[15px] transition-colors ${
                side === s ? (s === "long" ? "bg-long-bg text-long" : "bg-short-bg text-short") : "bg-panel-2 text-text-3 hover:text-text-2"
              }`}
            >
              {s === "long" ? "Long" : "Short"}
            </button>
          ))}
        </div>
        <div className="relative">
          <button
            type="button"
            onClick={() => setLevOpen((v) => !v)}
            aria-expanded={levOpen}
            aria-label={`Leverage ${leverage}x`}
            disabled={lMax === 0}
            className="num h-11 w-16 rounded-[6px] bg-panel-2 font-mono text-[15px] text-text hover:bg-line disabled:text-text-3"
          >
            {leverage}x
          </button>
          <Pop open={levOpen} onClose={() => setLevOpen(false)}>
            <div className="mb-2 flex items-baseline justify-between text-[13px]">
              <label htmlFor={`${uid}-lev`} className="text-text-2">
                Leverage
              </label>
              <span className="num font-mono text-text">{leverage}x</span>
            </div>
            <input
              id={`${uid}-lev`}
              type="range"
              min={1}
              max={Math.max(1, lMax)}
              step={1}
              value={leverage}
              onChange={(e) => {
                setLeverage(Number(e.target.value));
                setExact(null);
              }}
              className="w-full accent-[#c4e4e1]"
            />
            <div className="mt-2 flex gap-1.5">
              {[1, 2, 3, 5, 10]
                .filter((x) => x <= lMax)
                .map((x) => (
                  <button
                    key={x}
                    type="button"
                    onClick={() => {
                      setLeverage(x);
                      setExact(null);
                    }}
                    className={`num flex-1 rounded-[4px] border py-1 font-mono text-[12px] ${x === leverage ? "border-ice text-text" : "border-line text-text-3 hover:text-text-2"}`}
                  >
                    {x}x
                  </button>
                ))}
            </div>
            <p className="mt-2.5 text-[12px] leading-snug text-text-3">This market allows up to {lMax}x. It follows the depth of the pool.</p>
          </Pop>
        </div>
      </div>

      {/* order type + slippage */}
      <div className="flex items-center justify-between">
        <div role="tablist" aria-label="Order type" className="flex rounded-[4px] border border-line p-0.5">
          {(["market", "limit"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={kind === k}
              onClick={() => setKind(k)}
              className={`rounded-[3px] px-2.5 py-1 text-[13px] ${kind === k ? "bg-panel-2 text-text" : "text-text-3 hover:text-text-2"}`}
            >
              {k === "market" ? "Market" : "Limit"}
            </button>
          ))}
        </div>
        {kind === "market" && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setSlipOpen((v) => !v)}
              aria-expanded={slipOpen}
              className="rounded-[4px] border border-line px-2.5 py-1 text-[13px] text-text-3 hover:text-text-2"
            >
              Slippage <span className="num font-mono text-text">{slip}%</span>
            </button>
            <Pop open={slipOpen} onClose={() => setSlipOpen(false)}>
              <div className="mb-2 text-[13px] text-text-2">Slippage</div>
              <div className="flex gap-1.5">
                {SLIPPAGES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => saveSlip(s)}
                    className={`num flex-1 rounded-[4px] border py-1 font-mono text-[12px] ${slip === s ? "border-ice text-text" : "border-line text-text-3 hover:text-text-2"}`}
                  >
                    {s}%
                  </button>
                ))}
                <div className="flex w-[72px] items-center rounded-[4px] border border-line px-1.5 focus-within:border-line-strong">
                  <input
                    aria-label="Custom slippage, percent"
                    inputMode="decimal"
                    placeholder="Own"
                    defaultValue={SLIPPAGES.includes(slip) ? "" : slip}
                    onChange={(e) => {
                      const v = e.target.value.replace(",", ".");
                      if (Number(v) > 0 && Number(v) <= 5) saveSlip(String(Number(v)));
                    }}
                    className="num w-full bg-transparent font-mono text-[12px] text-text placeholder:text-text-3 focus:outline-none"
                  />
                  <span className="text-[11px] text-text-3">%</span>
                </div>
              </div>
              <p className="mt-2.5 text-[12px] leading-snug text-text-3">If the fill price moves past this, the order is cancelled and nothing is charged.</p>
            </Pop>
          </div>
        )}
      </div>

      {kind === "limit" && (
        <PriceInput
          id={`${uid}-limit`}
          label={side === "long" ? "Buy at or below" : "Sell at or above"}
          value={limitIn}
          onChange={setLimitIn}
          unit={priceUnit}
          hint={refSol ? `Now ${fmtTokenPrice(refSol, unit, solUsd)}` : undefined}
        />
      )}

      {/* size */}
      <div>
        <div className="flex h-16 items-center rounded-[6px] border border-line bg-bg-raise px-3.5 focus-within:border-line-strong">
          {sizeUnit === "usd" && <span className="mr-1 font-mono text-[22px] text-text-3">$</span>}
          <input
            aria-label={`Size in ${sizeUnit === "usd" ? "USD" : "SOL"}`}
            inputMode="decimal"
            autoComplete="off"
            value={input}
            onChange={(e) => {
              setInput(e.target.value.replace(",", ".").replace(/[^0-9.]/g, ""));
              setExact(null);
              setError(null);
            }}
            placeholder="0"
            className="num w-full min-w-0 bg-transparent font-mono text-[22px] text-text placeholder:text-text-3 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => {
              const next = sizeUnit === "usd" ? "sol" : "usd";
              if (notional > 0n) {
                const sol = lamportsToSol(notional);
                setInput(next === "sol" ? sol.toFixed(4).replace(/\.?0+$/, "") : solUsd ? (sol * solUsd).toFixed(2) : "");
              }
              setSizeUnit(next);
            }}
            aria-label={`Size unit ${sizeUnit === "usd" ? "USD" : "SOL"}, switch`}
            className="ml-2 rounded-[4px] border border-line px-2 py-1 text-[12px] text-text-2 hover:border-line-strong"
          >
            {sizeUnit === "usd" ? "USD" : "SOL"}
          </button>
        </div>
        <div className="mt-2 grid grid-cols-4 gap-2">
          {([10, 25, 50, "max"] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPct(p)}
              disabled={available === 0n}
              className="num h-9 rounded-[4px] bg-panel-2 font-mono text-[13px] text-text-2 hover:text-text disabled:text-text-3"
            >
              {p === "max" ? "Max" : `${p}%`}
            </button>
          ))}
        </div>
        <div className="mt-2 flex items-baseline justify-between text-[13px]">
          <span className="text-text-3">Available</span>
          <span className="num font-mono text-text-2">
            {formatSol(lamportsToSol(available))} SOL
            {solUsd > 0 && available > 0n && <span className="ml-1.5 text-text-3">${(lamportsToSol(available) * solUsd).toLocaleString("en-US", { maximumFractionDigits: 2 })}</span>}
          </span>
        </div>
      </div>

      {/* TP/SL + reduce only */}
      <div className="flex items-center gap-5">
        <Check checked={tpsl} onChange={setTpsl} label="TP/SL" />
        <Check checked={reduceOnly} onChange={setReduceOnly} label="Reduce only" />
      </div>
      {tpsl && !reduceOnly && (
        <div className="flex gap-2">
          <PriceInput id={`${uid}-tp`} label="Take profit" value={tpIn} onChange={setTpIn} unit={priceUnit} hint={pctText(pctFrom(tpSol, execSol)) || undefined} />
          <PriceInput id={`${uid}-sl`} label="Stop loss" value={slIn} onChange={setSlIn} unit={priceUnit} hint={pctText(pctFrom(slSol, execSol)) || undefined} />
        </div>
      )}

      {/* quote */}
      <dl className="border-t border-line pt-2">
        <Row label="Order value" value={notional > 0n ? `${formatSol(lamportsToSol(notional))} SOL` : "-"} hint={notional > 0n ? usd(notional).trim() || undefined : undefined} />
        <Row label="Margin" value={collateral > 0n ? `${formatSol(lamportsToSol(collateral))} SOL` : "-"} />
        <Row
          label="Est. liq. price"
          title="Where the position would be liquidated, before borrow fees"
          value={reduceOnly ? "-" : fmtTokenPrice(liqSol, unit, solUsd)}
        />
        <Row
          label="Price impact"
          value={quote && !reduceOnly ? `${(fromE9(quote.impactRateE9) * 100).toFixed(3)}%` : "-"}
          hint={quote && !reduceOnly && quote.open.impactFee > 0n ? `${formatSol(lamportsToSol(quote.open.impactFee))} SOL` : undefined}
        />
        <Row
          label="Fee"
          value={`${((Number(params.feeBpsX10) / 100_000) * 100).toFixed(3)}%`}
          hint={quote && !reduceOnly ? `${formatSol(lamportsToSol(quote.open.openFee))} SOL` : undefined}
        />
        <Row
          label="Borrow"
          value={quote && !reduceOnly ? `${(fromE9(quote.borrowRateHE9) * 100).toFixed(4)}%/h` : "-"}
          hint={quote && !reduceOnly && quote.borrowPerHour > 0n ? `${formatSol(lamportsToSol(quote.borrowPerHour))} SOL` : undefined}
        />
      </dl>

      {confirming && btn.kind === "submit" ? (
        <div role="group" aria-label="Confirm your first Real SOL trade" className="flex flex-col gap-3 rounded-[6px] border border-line-strong bg-panel-2 p-3.5">
          <p className="text-[13.5px] leading-snug text-text">This is your first trade with real SOL.</p>
          <p className="text-[13px] leading-snug text-text-2">
            The margin comes from your vault. A leveraged position can lose all of its margin. The order fills a few seconds after you sign, at the pool&apos;s
            average price within your slippage.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setConfirming(false)} className="h-10 rounded-[6px] border border-line-strong text-[14px] text-text-2 hover:text-text">
              Back
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                localStorage.setItem("thyris:real-confirmed", "1");
                setConfirming(false);
                void submit();
              }}
              className={`h-10 rounded-[6px] text-[14px] font-medium text-on-ice ${side === "long" ? "bg-long hover:bg-[#98e3c7]" : "bg-short hover:bg-[#eeaa9f]"}`}
            >
              Place order
            </button>
          </div>
        </div>
      ) : (
        button
      )}
      {(error || helper) && (
        <p role={error ? "alert" : undefined} className={`text-[13px] leading-snug ${error ? "text-short" : btn.kind === "blocked" ? "text-warn" : "text-text-3"}`}>
          {error ?? helper}
        </p>
      )}
      <p className="text-[12px] leading-snug text-text-3">USD values are estimates. Positions settle in SOL.</p>
    </div>
  );
}
