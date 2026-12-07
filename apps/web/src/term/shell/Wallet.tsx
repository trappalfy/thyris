"use client";

import { shortAddress } from "@thyris/core";
import { useEffect, useRef, useState } from "react";
import { useSession } from "@/lib/session";
import { connect, disconnect, useWallet } from "@/lib/wallet";
import { Button } from "@/ui/Button";
import { Modal } from "@/ui/Modal";

/** Wallet picker: every Wallet Standard wallet in this browser, nothing bundled. */
export function WalletModal() {
  const { walletOpen, setWalletOpen } = useSession();
  const { wallets, connecting, error, account } = useWallet();
  useEffect(() => {
    if (account && walletOpen) setWalletOpen(false);
  }, [account, walletOpen, setWalletOpen]);
  return (
    <Modal open={walletOpen} onClose={() => setWalletOpen(false)} title="Connect a wallet" width={400}>
      <div className="t-dialog">
        {wallets.length === 0 ? (
          <p>No Solana wallet found in this browser. Install one, such as Phantom, Solflare or Backpack, then reload this page.</p>
        ) : (
          <ul className="t-wallets">
            {wallets.map((w) => (
              <li key={w.name}>
                <button type="button" disabled={connecting} onClick={() => void connect(w)}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- data URI from the wallet itself */}
                  <img src={w.icon} alt="" width={24} height={24} />
                  <span>{w.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p role="alert" className="t-error">
            {error}
          </p>
        )}
        <p className="t-muted t-small">Connecting shares your address only. Nothing is signed until you confirm it in your wallet.</p>
      </div>
    </Modal>
  );
}

/** `tb-ring` Connect wallet; once connected, the address with copy and disconnect (§4.2). */
export function WalletButton() {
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
      <Button variant="ring" size="sm" className="t-connect" onClick={() => setWalletOpen(true)}>
        <span className="t-connect-long">Connect wallet</span>
        <span className="t-connect-short">Connect</span>
      </Button>
    );
  return (
    <div ref={ref} className="t-addr-wrap">
      <button type="button" className="t-addr" onClick={() => setMenu((v) => !v)} aria-expanded={menu} aria-haspopup="menu">
        {wallet && (
          // eslint-disable-next-line @next/next/no-img-element -- data URI from the wallet itself
          <img src={wallet.icon} alt="" width={16} height={16} />
        )}
        <span className="num">{shortAddress(account.address)}</span>
      </button>
      {menu && (
        <div role="menu" className="t-menu">
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              void navigator.clipboard.writeText(account.address).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              })
            }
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
          >
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}
