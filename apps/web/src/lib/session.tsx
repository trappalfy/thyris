"use client";

import {
  accrueBorrowIndex,
  borrowRateHE9,
  solToLamports,
  utilizationE9,
  type MarketSummary,
  type MarketsResponse,
  type PaperAccount,
  type PoolStats,
  type ProtocolParams,
} from "@thyris/core";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { env } from "@/lib/env";
import { useProtocolParams } from "@/lib/params";
import { useStream } from "@/lib/stream";
import { useWallet } from "@/lib/wallet";
import { fetchRealAccount, type RealAccount } from "@/lib/perps";
import { paperTrade, realTrade, type TradeApi } from "@/lib/trade";
import type { VaultState } from "@/lib/vault";

export type Mode = "test" | "real";
export type Unit = "usd" | "sol";
export interface Notice {
  id: number;
  text: string;
  tone: "ok" | "error" | "info";
}

/** Real SOL trading needs both programs on chain. Until then the app runs on Test funds. */
export const REAL_AVAILABLE = Boolean(env.perpsProgramId && env.vaultProgramId);

interface Session {
  mode: Mode;
  setMode: (m: Mode) => void;
  unit: Unit;
  setUnit: (u: Unit) => void;
  /** paper owner: wallet address, or an anonymous id kept in this browser */
  owner: string | null;
  paper: PaperAccount | null;
  /**
   * Why the Test funds account did not load, in the indexer's words (e.g. 503 "Test funds are starting
   * up..." while the engine takes the lead, or a network error). null when loaded. The session retries
   * on its own after 2, 5 and 10 s; `refreshPaper` retries now.
   */
  paperError: string | null;
  refreshPaper: () => void;
  resetPaper: () => Promise<void>;
  solUsd: number;
  pool: PoolStats | null;
  params: ProtocolParams;
  /** markets seen in the trending list, by mint: for search, the ticker and position rows */
  known: Map<string, MarketSummary>;
  trending: MarketSummary[];
  notices: Notice[];
  notify: (text: string, tone?: Notice["tone"]) => void;
  dismiss: (id: number) => void;
  walletOpen: boolean;
  setWalletOpen: (v: boolean) => void;
  /** the account of the current mode: Test funds, or the connected wallet's vault on chain */
  account: PaperAccount | null;
  /** the vault in Real SOL mode (null: none yet, or not connected) */
  vault: VaultState | null;
  /** Real SOL data could not be read */
  realError: boolean;
  /** pool figures for quotes and position values in the current mode */
  accountPool: AccountPool | null;
  refreshAccount: () => void;
  /** open/close/cancel/TP-SL for the current mode */
  trade: TradeApi | null;
}

export interface AccountPool {
  equity: bigint;
  locked: bigint;
  absNetExposure: bigint;
  /** borrow index accrued to now, X18 */
  borrowIndexX18: bigint;
}

const Ctx = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSession outside AppProvider");
  return s;
}

function stored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  if (typeof window === "undefined") return fallback;
  const v = localStorage.getItem(key) as T | null;
  return v && allowed.includes(v) ? v : fallback;
}

/** The indexer answers errors as {"error": "..."} or plain text. */
function parseError(body: string): string {
  try {
    const j = JSON.parse(body) as { error?: unknown; message?: unknown };
    if (typeof j.error === "string") return j.error;
    if (typeof j.message === "string") return j.message;
  } catch {
    /* plain text */
  }
  return body.slice(0, 160) || "The test account did not load.";
}

function anonId(): string {
  const KEY = "thyris:anon";
  let id = localStorage.getItem(KEY);
  if (!id || !/^anon-[0-9a-f-]{36}$/.test(id)) {
    id = `anon-${crypto.randomUUID()}`;
    localStorage.setItem(KEY, id);
  }
  return id;
}

export function AppProvider({ children, initialMarkets = null }: { children: React.ReactNode; initialMarkets?: MarketsResponse | null }) {
  const { account } = useWallet();

  const [mode, setModeState] = useState<Mode>(REAL_AVAILABLE ? "real" : "test");
  const params = useProtocolParams(mode === "real" && REAL_AVAILABLE);
  const [unit, setUnitState] = useState<Unit>("usd");
  const [anon, setAnon] = useState<string | null>(null);
  useEffect(() => {
    setModeState(stored("thyris:mode", ["test", "real"] as const, REAL_AVAILABLE ? "real" : "test"));
    setUnitState(stored("thyris:unit", ["usd", "sol"] as const, "usd"));
    setAnon(anonId());
  }, []);
  const setMode = useCallback((m: Mode) => {
    localStorage.setItem("thyris:mode", m);
    setModeState(m);
  }, []);
  const setUnit = useCallback((u: Unit) => {
    localStorage.setItem("thyris:unit", u);
    setUnitState(u);
  }, []);

  const owner = account?.address ?? anon;

  // ---------------------------------------------------------------- notices
  const [notices, setNotices] = useState<Notice[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setNotices((n) => n.filter((x) => x.id !== id)), []);
  const notify = useCallback(
    (text: string, tone: Notice["tone"] = "info") => {
      const id = ++seq.current;
      setNotices((n) => [...n.slice(-2), { id, text, tone }]);
      setTimeout(() => dismiss(id), tone === "error" ? 9000 : 5000);
    },
    [dismiss],
  );

  // ---------------------------------------------------------------- paper account
  const [paper, setPaper] = useState<PaperAccount | null>(null);
  const [paperError, setPaperError] = useState<string | null>(null);
  const paperRetries = useRef(0);
  const paperRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshPaper = useCallback(() => {
    if (!owner) return;
    if (!env.apiUrl) return setPaperError("Test funds are not configured on this site.");
    if (paperRetryTimer.current) clearTimeout(paperRetryTimer.current);
    api
      .paperAccount(owner)
      .then((a) => {
        paperRetries.current = 0;
        setPaper(a);
        setPaperError(null);
      })
      .catch((e: unknown) => {
        const msg = e instanceof ApiError && e.status > 0 ? parseError(e.message) : "Can't reach the price server.";
        setPaperError(msg);
        // quick retries for the usual cause: the engine is still starting up
        const delays = [2000, 5000, 10_000];
        const d = delays[paperRetries.current++];
        if (d) paperRetryTimer.current = setTimeout(() => refreshPaper(), d);
      });
  }, [owner]);
  useEffect(() => () => {
    if (paperRetryTimer.current) clearTimeout(paperRetryTimer.current);
  }, []);
  useEffect(() => {
    setPaper(null);
    paperRetries.current = 0;
    refreshPaper();
    const t = setInterval(refreshPaper, 15_000);
    return () => clearInterval(t);
  }, [refreshPaper]);
  const resetPaper = useCallback(async () => {
    if (!owner) return;
    const a = await api.paperReset(owner);
    setPaper(a);
    notify("Test balance reset.", "ok");
  }, [owner, notify]);

  // ---------------------------------------------------------------- real account (Real SOL)
  const wallet = account?.address ?? null;
  const [real, setReal] = useState<RealAccount | null>(null);
  const [realError, setRealError] = useState(false);
  const knownRef = useRef<Map<string, MarketSummary>>(new Map());
  const prevReal = useRef<PaperAccount | null>(null);
  /** limit orders the trader cancelled: no "did not fill" notice for them */
  const cancelled = useRef(new Set<string>());
  const refreshReal = useCallback(() => {
    if (!REAL_AVAILABLE || !wallet) return;
    fetchRealAccount(wallet, knownRef.current)
      .then((r) => {
        // a request that disappeared was either filled or refunded by the keeper: tell them by the position change
        const prev = prevReal.current;
        if (prev) {
          const sizeOf = (a: PaperAccount, mint: string, side: string) => BigInt(a.positions.find((p) => p.mint === mint && p.side === side)?.size ?? "0");
          for (const o of prev.orders.filter((o) => !r.account.orders.some((x) => x.id === o.id))) {
            if (cancelled.current.delete(o.id)) continue;
            const before = sizeOf(prev, o.mint, o.side);
            const after = sizeOf(r.account, o.mint, o.side);
            if (o.kind === "close" || o.kind === "decrease") {
              if (after < before) notify(after === 0n ? "Position closed." : "Position reduced.", "ok");
              else notify("The close did not fill. The position is still open.", "error");
            } else if (after > before) notify("Order filled.", "ok");
            else notify("The order did not fill. Your margin is back in the vault.", "error");
          }
        }
        prevReal.current = r.account;
        setReal(r);
        setRealError(false);
      })
      .catch(() => setRealError(true));
  }, [wallet, notify]);
  useEffect(() => {
    setReal(null);
    prevReal.current = null;
    if (mode !== "real" || !wallet || !REAL_AVAILABLE) return;
    refreshReal();
    const t = setInterval(refreshReal, 4000);
    return () => clearInterval(t);
  }, [mode, wallet, refreshReal]);

  // ---------------------------------------------------------------- pool, SOL/USD, known markets
  const [pool, setPool] = useState<PoolStats | null>(null);
  // the server renders the first trending list into the HTML (app/app/layout.tsx), the client keeps it live
  const [solUsd, setSolUsd] = useState(initialMarkets?.solUsd ?? 0);
  const [trending, setTrending] = useState<MarketSummary[]>(initialMarkets?.items ?? []);
  const [known, setKnown] = useState<Map<string, MarketSummary>>(() => new Map((initialMarkets?.items ?? []).map((m) => [m.mint, m])));
  useEffect(() => {
    knownRef.current = known;
  }, [known]);
  const remember = useCallback((items: MarketSummary[]) => {
    setTrending(items);
    setKnown((prev) => {
      const next = new Map(prev);
      for (const m of items) next.set(m.mint, m);
      return next;
    });
  }, []);
  useEffect(() => {
    if (!env.apiUrl) return;
    const loadPool = () => api.pool().then(setPool).catch(() => undefined);
    const loadMarkets = () =>
      api
        .markets("trending", 100)
        .then((r) => {
          remember(r.items);
          if (r.solUsd) setSolUsd(r.solUsd);
        })
        .catch(() => undefined);
    loadPool();
    loadMarkets();
    const t1 = setInterval(loadPool, 15_000);
    const t2 = setInterval(loadMarkets, 30_000);
    return () => {
      clearInterval(t1);
      clearInterval(t2);
    };
  }, [remember]);

  const chans = useMemo(() => {
    const c: Parameters<typeof useStream>[0] = ["solUsd", "pool", "markets"];
    if (owner) c.push(`account:${owner}`);
    return c;
  }, [owner]);
  useStream(chans, (m) => {
    switch (m.type) {
      case "hello":
        if (m.solUsd) setSolUsd(m.solUsd);
        break;
      case "solUsd":
        setSolUsd(m.price);
        break;
      case "pool":
        setPool(m.stats);
        break;
      case "markets":
        remember(m.items);
        break;
      case "account":
        if (m.account.owner === owner) setPaper(m.account);
        break;
      case "fill":
        if (m.owner !== owner) break;
        notify(m.ok ? "Order filled." : (m.reason ?? "The order did not fill."), m.ok ? "ok" : "error");
        refreshPaper();
        break;
    }
  });

  const [walletOpen, setWalletOpen] = useState(false);

  const test = mode === "test";
  const activeAccount = test ? paper : (real?.account ?? null);
  const refreshAccount = test ? refreshPaper : refreshReal;
  const accountPool = useMemo<AccountPool | null>(() => {
    if (test) {
      if (!pool?.paper) return null;
      return {
        equity: BigInt(pool.paper.equity),
        locked: BigInt(pool.paper.locked),
        absNetExposure: BigInt(pool.paper.absNetExposure),
        borrowIndexX18: BigInt(pool.paper.borrowIndexX18),
      };
    }
    const rp = real?.pool;
    if (!rp) return pool?.live ? { equity: solToLamports(pool.equitySol.toFixed(9)), locked: solToLamports(pool.lockedSol.toFixed(9)), absNetExposure: 0n, borrowIndexX18: 0n } : null;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const rate = borrowRateHE9(utilizationE9(rp.locked, rp.equity), params);
    return { equity: rp.equity, locked: rp.locked, absNetExposure: rp.absNetExposure, borrowIndexX18: accrueBorrowIndex(rp.borrowIndexX18, rate, now - rp.lastAccrualSecs) };
  }, [test, pool, real, params]);
  const trade = useMemo<TradeApi | null>(() => {
    if (test) return owner ? paperTrade(owner) : null;
    if (!REAL_AVAILABLE || !wallet) return null;
    const t = realTrade(wallet, params);
    return {
      ...t,
      async cancel(order) {
        cancelled.current.add(order.id);
        try {
          await t.cancel(order);
        } catch (e) {
          cancelled.current.delete(order.id);
          throw e;
        }
      },
    };
  }, [test, owner, wallet, params]);

  const value = useMemo<Session>(
    () => ({
      mode,
      setMode,
      unit,
      setUnit,
      owner,
      paper,
      paperError,
      refreshPaper,
      resetPaper,
      solUsd,
      pool,
      params,
      known,
      trending,
      notices,
      notify,
      dismiss,
      walletOpen,
      setWalletOpen,
      account: activeAccount,
      vault: real?.vault ?? null,
      realError,
      accountPool,
      refreshAccount,
      trade,
    }),
    [
      mode,
      setMode,
      unit,
      setUnit,
      owner,
      paper,
      paperError,
      refreshPaper,
      resetPaper,
      solUsd,
      pool,
      params,
      known,
      trending,
      notices,
      notify,
      dismiss,
      walletOpen,
      activeAccount,
      real,
      realError,
      accountPool,
      refreshAccount,
      trade,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
