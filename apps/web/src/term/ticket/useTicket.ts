"use client";

import {
  E9,
  ERROR_COPY,
  SLOT_SECONDS_EST,
  X18,
  e9,
  fillPriceX18,
  formatSol,
  lamportsToSol,
  priceX18ToSolPerToken,
  profitCap,
  quoteOpen,
  solPerTokenToPriceX18,
  solToLamports,
  ticketButton,
  type LimitError,
  type MarketDetail,
  type PaperPosition,
  type ProtocolParams,
  type Side,
  type TicketButton,
  type TicketQuote,
} from "@thyris/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { toSolPerToken } from "@/lib/fmt";
import { REAL_AVAILABLE, useSession } from "@/lib/session";
import { useSlotNow } from "@/lib/slot";
import { TxError } from "@/lib/tx";
import { useWallet } from "@/lib/wallet";

/**
 * All of the order ticket's logic (BRIEF §8.2), kept apart from its markup. Quotes use the same core
 * math the engine and the program fill with: quoteOpen, fillPriceX18, ticketButton, ERROR_COPY.
 */

export type MarginUnit = "sol" | "usd";
export type OrderKind = "market" | "limit";

/** Slippage presets in percent; anything in (0, 5] can be typed. */
export const SLIPPAGES = ["0.5", "1", "2"] as const;
/** Leverage chips; the market's L_max cuts the list. */
const LEV_CHIPS = [1, 2, 3, 5, 10];

const SLIP_KEY = "thyris:slippage";
const UNIT_KEY = "thyris:margin-unit";
const REAL_CONFIRMED_KEY = "thyris:real-confirmed";

const validSlip = (s: string) => Number(s) > 0 && Number(s) <= 5;
/** URLs whose ?side&lev&margin were already applied in this page load. */
const prefilledUrls = new Set<string>();

/** Digits and one decimal point; a comma counts as the point. */
export function cleanDecimal(v: string): string {
  const s = v.replace(",", ".").replace(/[^0-9.]/g, "");
  const i = s.indexOf(".");
  return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, "");
}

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

/** Largest chip at or below `want`, within 1..lMax. */
function snapLeverage(want: number, lMax: number): number {
  const cap = Math.min(Math.floor(want), lMax);
  let best = 1;
  for (const c of LEV_CHIPS) if (c <= cap) best = c;
  return best;
}

export function useTicket({ m, side, setSide, onSubmitted }: { m: MarketDetail; side: Side; setSide: (s: Side) => void; onSubmitted?: () => void }) {
  const {
    mode,
    setMode,
    unit,
    solUsd,
    account: acct,
    accountPool,
    vault,
    realError,
    paperError,
    refreshPaper,
    trade,
    params,
    refreshAccount,
    notify,
    setWalletOpen,
  } = useSession();
  const { account: wallet } = useWallet();
  const test = mode === "test";
  const lMax = m.lMax;
  const levChips = useMemo(() => LEV_CHIPS.filter((x) => x <= Math.max(1, lMax)), [lMax]);

  // ---------------------------------------------------------------- inputs
  const [leverage, setLeverageState] = useState(() => Math.max(1, Math.min(5, lMax || 1)));
  useEffect(() => {
    if (lMax > 0 && leverage > lMax) setLeverageState(lMax);
  }, [lMax, leverage]);
  const setLeverage = useCallback((x: number) => setLeverageState(Math.max(1, Math.min(Math.max(1, lMax), Math.round(x)))), [lMax]);

  const [kind, setKind] = useState<OrderKind>("market");
  const [slip, setSlip] = useState("1");
  const [slipOwn, setSlipOwnState] = useState("");
  const [marginUnit, setMarginUnitState] = useState<MarginUnit>("sol");
  const [input, setInputState] = useState("");
  /** exact margin from a % chip or a unit switch, so rounding in the field doesn't move it */
  const [exact, setExact] = useState<bigint | null>(null);
  const [limitIn, setLimitInState] = useState("");
  const [tpsl, setTpsl] = useState(false);
  const [tpIn, setTpInState] = useState("");
  const [slIn, setSlInState] = useState("");
  const [reduceOnly, setReduceOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  // the first Real SOL order is confirmed once (§13 R12)
  const [confirming, setConfirming] = useState(false);
  const slot = useSlotNow(400);

  // stored preferences, then the URL prefill from the site's demo ticket (?side=long&lev=5&margin=1)
  useEffect(() => {
    const s = localStorage.getItem(SLIP_KEY);
    if (s && validSlip(s)) {
      setSlip(s);
      if (!(SLIPPAGES as readonly string[]).includes(s)) setSlipOwnState(s);
    }
    const u = localStorage.getItem(UNIT_KEY);
    if (u === "sol" || u === "usd") setMarginUnitState(u);

    // once per page load: a ticket that mounts again (the mobile sheet) keeps what the trader chose
    const key = window.location.pathname + window.location.search;
    if (prefilledUrls.has(key)) return;
    prefilledUrls.add(key);
    const q = new URLSearchParams(window.location.search);
    const qs = q.get("side");
    if (qs === "long" || qs === "short") setSide(qs);
    const ql = q.get("lev");
    if (ql && /^\d{1,3}$/.test(ql) && Number(ql) >= 1 && lMax > 0) setLeverageState(snapLeverage(Number(ql), lMax));
    // margin is SOL, plain decimal only
    const qm = q.get("margin");
    if (qm && /^\d{1,7}(\.\d{1,9})?$/.test(qm) && Number(qm) > 0) {
      setMarginUnitState("sol");
      setInputState(qm);
      setExact(null);
    }
    // on mount only: later market or param changes must not refill the ticket
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveSlip = useCallback((s: string) => {
    setSlip(s);
    if (validSlip(s)) localStorage.setItem(SLIP_KEY, s);
  }, []);
  const pickSlip = useCallback(
    (s: string) => {
      setSlipOwnState("");
      saveSlip(s);
    },
    [saveSlip],
  );
  const setSlipOwn = useCallback(
    (v: string) => {
      const c = cleanDecimal(v);
      setSlipOwnState(c);
      if (validSlip(c)) saveSlip(String(Number(c)));
    },
    [saveSlip],
  );
  const slipOwnInvalid = slipOwn !== "" && !validSlip(slipOwn);

  const L = BigInt(leverage);
  // free margin: the paper balance, or the vault's SOL above rent in Real SOL mode
  const available = acct ? BigInt(acct.balance) : 0n;
  const usdOk = solUsd > 0;

  // ---------------------------------------------------------------- margin
  const typed = useMemo(() => {
    if (!input || !(Number(input) > 0)) return 0n;
    if (marginUnit === "sol") return solToLamports(input);
    return usdOk ? solToLamports((Number(input) / solUsd).toFixed(9)) : 0n;
  }, [input, marginUnit, solUsd, usdOk]);
  const collateral = exact ?? typed;
  const notional = collateral * L;

  const fieldText = useCallback(
    (c: bigint, u: MarginUnit) => {
      const s = lamportsToSol(c);
      if (u === "sol") return s.toFixed(4).replace(/\.?0+$/, "");
      return usdOk ? (s * solUsd).toFixed(2) : "";
    },
    [solUsd, usdOk],
  );
  const setInput = (v: string) => {
    setInputState(cleanDecimal(v));
    setExact(null);
    setError(null);
  };
  const setMarginUnit = (u: MarginUnit) => {
    if (u === marginUnit || (u === "usd" && !usdOk)) return;
    if (collateral > 0n) {
      setInputState(fieldText(collateral, u));
      setExact(collateral);
    }
    setMarginUnitState(u);
    localStorage.setItem(UNIT_KEY, u);
  };

  // ---------------------------------------------------------------- prices (SOL per token)
  const toSol = useCallback((x18: bigint) => (x18 > 0n ? priceX18ToSolPerToken(x18, m.decimals) : null), [m.decimals]);
  // market orders fill at the worse of spot and TWAP for the trader (TWAP alone when the price is stale)
  const fillAt = useCallback(
    (s: Side, isOpen: boolean) => (m.oracle ? fillPriceX18(s, isOpen, m.oracle.stale ? undefined : BigInt(m.oracle.spotX18), BigInt(m.oracle.twapX18)) : 0n),
    [m.oracle],
  );
  const sidePrice = useMemo(() => ({ long: toSol(fillAt("long", true)), short: toSol(fillAt("short", true)) }), [toSol, fillAt]);
  const refSol = m.oracle ? toSol(BigInt(m.oracle.twapX18)) : m.priceSol || null;
  const limitSol = kind === "limit" ? toSolPerToken(Number(limitIn), unit, solUsd) : null;
  const execX18 = kind === "limit" ? (limitSol ? solPerTokenToPriceX18(limitSol, m.decimals) : 0n) : fillAt(side, true);
  const execSol = toSol(execX18);
  const tpSol = tpsl ? toSolPerToken(Number(tpIn), unit, solUsd) : null;
  const slSol = tpsl ? toSolPerToken(Number(slIn), unit, solUsd) : null;

  // ---------------------------------------------------------------- quote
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

  // largest margin every limit allows right now, for the Max chip
  const maxCollateral = useMemo(() => {
    let cap = available < params.maxCollateralLamports ? available : params.maxCollateralLamports;
    if (marketSnap.twapX18 > 0n && marketSnap.depthSafe > 0n && L > 0n) {
      try {
        const probe = quoteOpen({ side, collateral: params.minCollateralLamports, leverage: L }, marketSnap, poolSnap, params);
        if (probe.limits.maxCollateral < cap) cap = probe.limits.maxCollateral;
      } catch {
        /* no probe: keep the balance cap */
      }
    }
    return cap > 0n ? cap : 0n;
  }, [available, params, marketSnap, poolSnap, side, L]);

  const setPct = (pct: 10 | 25 | 50 | "max") => {
    const c = pct === "max" ? maxCollateral : (available * BigInt(pct)) / 100n;
    setExact(c);
    setInputState(fieldText(c, marginUnit));
    setError(null);
  };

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
    if (!test && vault?.recovery.active) return ERROR_COPY.RecoveryActive();
    if (m.status === "reduceOnly" || lMax === 0) return ERROR_COPY.ReduceOnly();
    if (kind === "market" && (!m.oracle || m.oracle.stale || m.oracle.deviates)) return ERROR_COPY.PriceCatchingUp();
    if (kind === "limit" && !limitSol) return "Enter a limit price.";
    if (leverage > lMax) return ERROR_COPY.LeverageTooHigh(String(lMax));
    if (!quote) return ERROR_COPY.BelowMinCollateral(formatSol(lamportsToSol(params.minCollateralLamports)));
    if (quote.limits.error) return limitCopy(quote.limits.error, quote, params, L);
    if ((test || vault) && collateral > available) return ERROR_COPY.NotEnoughMargin(formatSol(lamportsToSol(collateral - available)));
    if (tpsl && execSol) {
      const up = side === "long";
      if (tpSol && (up ? tpSol <= execSol : tpSol >= execSol)) return `Take profit must be ${up ? "above" : "below"} the entry price.`;
      if (slSol && (up ? slSol >= execSol : slSol <= execSol)) return `Stop loss must be ${up ? "below" : "above"} the entry price.`;
    }
    if (kind === "market" && slipOwnInvalid) return "Set a slippage above 0 and up to 5%.";
    return undefined;
  }, [m.status, m.oracle, reduceOnly, reduceTarget, side, kind, lMax, limitSol, leverage, quote, params, L, test, vault, collateral, available, tpsl, execSol, tpSol, slSol, slipOwnInvalid]);

  const btn: TicketButton = ticketButton({
    mode,
    connected: Boolean(wallet),
    hasVault: Boolean(vault),
    vaultBalance: vault?.balance ?? 0n,
    sizeEntered: collateral > 0n,
    blockedReason: blocked,
    pendingSlotsLeft: pending?.state === "pending" ? (slotsLeft ?? Number(params.requestTtlSlots)) : undefined,
    side,
  });

  /** States the core machine does not know about: the app itself is not ready to trade yet. */
  const notReady: { label: string; reason?: string; retry?: () => void; useTest?: () => void } | null = (() => {
    if (btn.kind === "waiting") return null;
    if (!test && !REAL_AVAILABLE) return { label: "Real SOL opens at launch", reason: "Test funds work now.", useTest: () => setMode("test") };
    // Real SOL: the vault is read from chain after connecting; don't flash "Create your vault" meanwhile
    if (!test && wallet && !acct) return { label: realError ? "Could not read your vault. Retrying…" : "Loading your vault…" };
    if (test && !acct) return paperError ? { label: "Test funds did not load", reason: paperError, retry: refreshPaper } : { label: "Loading test funds…" };
    return null;
  })();

  // ---------------------------------------------------------------- actions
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
      setInputState("");
      setExact(null);
      refreshAccount();
      onSubmitted?.();
    } catch (e) {
      setError(e instanceof ApiError || e instanceof TxError ? e.message : "The order did not go through. Try again.");
    } finally {
      setBusy(false);
    }
  };

  /** The main button: the first Real SOL order asks once before it goes. */
  const press = () => {
    if (btn.kind !== "submit" || busy) return;
    if (!test && !localStorage.getItem(REAL_CONFIRMED_KEY)) setConfirming(true);
    else void submit();
  };
  const confirmFirst = () => {
    localStorage.setItem(REAL_CONFIRMED_KEY, "1");
    setConfirming(false);
    void submit();
  };

  // ---------------------------------------------------------------- derived figures for the summary
  const liqSol = quote && !reduceOnly && quote.liqPriceX18 > 0n ? toSol(quote.liqPriceX18) : null;
  const liqDistance = liqSol && execSol ? (liqSol - execSol) / execSol : null;
  const maxProfit = collateral > 0n && !reduceOnly ? profitCap({ initialCollateral: collateral }, params) : null;
  const feeRate = Number(params.feeBpsX10) / 100_000;
  const waitSeconds = btn.kind === "waiting" ? Math.ceil(btn.slotsLeft * SLOT_SECONDS_EST) : null;

  return {
    // context
    test,
    unit,
    solUsd,
    usdOk,
    params,
    symbol: m.symbol,
    lMax,
    levChips,
    // inputs
    leverage,
    setLeverage,
    kind,
    setKind,
    slip,
    pickSlip,
    slipOwn,
    setSlipOwn,
    slipOwnInvalid,
    marginUnit,
    setMarginUnit,
    input,
    setInput,
    setPct,
    limitIn,
    setLimitIn: (v: string) => setLimitInState(cleanDecimal(v)),
    tpsl,
    setTpsl,
    tpIn,
    setTpIn: (v: string) => setTpInState(cleanDecimal(v)),
    slIn,
    setSlIn: (v: string) => setSlInState(cleanDecimal(v)),
    reduceOnly,
    setReduceOnly,
    // figures
    hasAccount: Boolean(acct),
    available,
    maxCollateral,
    collateral,
    notional,
    quote,
    sidePrice,
    refSol,
    execSol,
    tpSol,
    slSol,
    liqSol,
    liqDistance,
    maxProfit,
    feeRate,
    reduceTarget,
    reduceFractionE9,
    // button and status
    btn,
    notReady,
    busy,
    error,
    waitSeconds,
    confirming,
    setConfirming,
    press,
    confirmFirst,
    openWallet: () => setWalletOpen(true),
  };
}

export type TicketModel = ReturnType<typeof useTicket>;
