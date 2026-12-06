"use client";

import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { useSyncExternalStore } from "react";
import { env } from "./env";

/**
 * Wallet Standard connection (Phantom, Solflare, Backpack and any other standard wallet).
 * No adapter libraries: we only need connect, disconnect, account changes and, later, signing.
 */

export const CHAIN = env.cluster === "localnet" ? "solana:localnet" : "solana:mainnet";
const LAST_KEY = "thyris:wallet";

type ConnectFeature = {
  connect(input?: { silent?: boolean }): Promise<{ accounts: readonly WalletAccount[] }>;
};
type DisconnectFeature = { disconnect(): Promise<void> };
type EventsFeature = {
  on(event: "change", listener: (p: { accounts?: readonly WalletAccount[] }) => void): () => void;
};

export interface WalletState {
  wallets: readonly Wallet[];
  wallet: Wallet | null;
  account: WalletAccount | null;
  connecting: boolean;
  error: string | null;
}

let state: WalletState = { wallets: [], wallet: null, account: null, connecting: false, error: null };
const listeners = new Set<() => void>();
let started = false;
let offChange: (() => void) | null = null;

function set(patch: Partial<WalletState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

const feature = <T,>(w: Wallet, name: string) => (w.features as Record<string, unknown>)[name] as T | undefined;

export function isSolanaWallet(w: Wallet): boolean {
  return w.chains.some((c) => c.startsWith("solana:")) && Boolean(feature(w, "standard:connect"));
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  const api = getWallets();
  const refresh = () => set({ wallets: api.get().filter(isSolanaWallet) });
  refresh();
  api.on("register", () => {
    refresh();
    void autoConnect();
  });
  api.on("unregister", refresh);
  void autoConnect();
}

/** Reconnect silently to the wallet used last time, without a popup. */
async function autoConnect() {
  if (state.account) return;
  const last = localStorage.getItem(LAST_KEY);
  if (!last) return;
  const w = state.wallets.find((x) => x.name === last);
  if (w) await connect(w, true);
}

function pickAccount(accounts: readonly WalletAccount[]): WalletAccount | null {
  return accounts.find((a) => a.chains.includes(CHAIN as `${string}:${string}`)) ?? accounts[0] ?? null;
}

export async function connect(w: Wallet, silent = false) {
  const f = feature<ConnectFeature>(w, "standard:connect");
  if (!f) return;
  set({ connecting: !silent, error: null });
  try {
    const { accounts } = await f.connect(silent ? { silent: true } : undefined);
    const account = pickAccount(accounts.length ? accounts : w.accounts);
    if (!account) {
      if (!silent) set({ error: "The wallet did not share an account." });
      return;
    }
    offChange?.();
    offChange =
      feature<EventsFeature>(w, "standard:events")?.on("change", ({ accounts: next }) => {
        if (!next) return;
        const a = pickAccount(next);
        if (a) set({ account: a });
        else void disconnect();
      }) ?? null;
    localStorage.setItem(LAST_KEY, w.name);
    set({ wallet: w, account });
  } catch (e) {
    if (!silent) set({ error: e instanceof Error && /reject|cancel/i.test(e.message) ? "Connection was cancelled." : "Could not connect to the wallet." });
  } finally {
    set({ connecting: false });
  }
}

export async function disconnect() {
  const w = state.wallet;
  offChange?.();
  offChange = null;
  localStorage.removeItem(LAST_KEY);
  set({ wallet: null, account: null });
  if (w) await feature<DisconnectFeature>(w, "standard:disconnect")?.disconnect().catch(() => undefined);
}

/** Current wallet state outside React (transaction helpers). */
export function getWalletState(): WalletState {
  return state;
}

export const walletFeature = feature;

const SERVER: WalletState = { wallets: [], wallet: null, account: null, connecting: false, error: null };

export function useWallet(): WalletState {
  return useSyncExternalStore(
    (cb) => {
      start();
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => SERVER,
  );
}
