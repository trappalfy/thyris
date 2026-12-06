"use client";

import { shortAddress } from "@thyris/core";
import { useEffect, useRef, useState } from "react";
import { connect, disconnect, useWallet } from "@/lib/wallet";
import { useSession } from "./AppProvider";
import { Modal } from "./Modal";

/** Wallet picker: every Wallet Standard wallet the browser has, nothing bundled. */
export function WalletModal() {
  const { walletOpen, setWalletOpen } = useSession();
  const { wallets, connecting, error, account } = useWallet();
  useEffect(() => {
    if (account && walletOpen) setWalletOpen(false);
  }, [account, walletOpen, setWalletOpen]);
  return (
    <Modal open={walletOpen} onClose={() => setWalletOpen(false)} title="Connect a wallet" width={400}>
      <div className="p-5">
        {wallets.length === 0 ? (
          <p className="text-[14px] leading-relaxed text-text-2">
            No Solana wallet found in this browser. Install one, such as Phantom, Solflare or Backpack, then reload this page.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {wallets.map((w) => (
              <li key={w.name}>
                <button
                  type="button"
                  disabled={connecting}
                  onClick={() => void connect(w)}
                  className="flex h-12 w-full items-center gap-3 rounded-[6px] border border-line bg-bg-raise px-3.5 text-left text-[14px] text-text hover:border-line-strong disabled:opacity-60"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={w.icon} alt="" width={24} height={24} className="rounded-[4px]" />
                  {w.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p role="alert" className="mt-3 text-[13px] text-short">
            {error}
          </p>
        )}
        <p className="mt-4 text-[12.5px] leading-relaxed text-text-3">
          Connecting shares your address only. Nothing is signed until you confirm it in your wallet.
        </p>
      </div>
    </Modal>
  );
}

export function WalletButton({ compact = false }: { compact?: boolean }) {
  const { setWalletOpen } = useSession();
  const { account, wallet } = useWallet();
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menu]);

  if (!account)
    return (
      <button type="button" onClick={() => setWalletOpen(true)} className={`btn-primary h-10 ${compact ? "px-3 text-[13px]" : "px-4 text-[14px]"}`}>
        Connect
      </button>
    );
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setMenu((v) => !v)}
        aria-expanded={menu}
        aria-haspopup="menu"
        className="flex h-10 items-center gap-2 rounded-[6px] border border-line-strong px-3 font-mono text-[12.5px] text-text hover:border-ice"
      >
        {wallet && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={wallet.icon} alt="" width={16} height={16} className="rounded-[3px]" />
        )}
        {shortAddress(account.address)}
      </button>
      {menu && (
        <div role="menu" className="absolute right-0 top-[calc(100%+6px)] z-50 w-48 rounded-[6px] border border-line-strong bg-panel py-1 shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void navigator.clipboard.writeText(account.address).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              });
            }}
            className="block w-full px-3.5 py-2 text-left text-[13.5px] text-text-2 hover:bg-panel-2 hover:text-text"
          >
            {copied ? "Copied" : "Copy address"}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(false);
              void disconnect();
            }}
            className="block w-full px-3.5 py-2 text-left text-[13.5px] text-text-2 hover:bg-panel-2 hover:text-text"
          >
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}
