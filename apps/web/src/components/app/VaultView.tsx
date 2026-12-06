"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { vaultChain, vaultProgramConfigured, type VaultState } from "@/lib/vault";
import { useWallet } from "@/lib/wallet";
import { Mark } from "../brand/Mark";
import { CreateVault } from "../vault/CreateVault";
import { VaultDashboard } from "../vault/VaultDashboard";
import { useSession } from "./AppProvider";

const STEPS: [string, string][] = [
  ["Create your vault", "Your margin lives here. Only your vault key can send it anywhere else."],
  ["Your vault key", "Write down these 24 words. They are the only way to withdraw without a 14-day wait. We never see them."],
  ["Check your backup", "Enter three of the words to confirm you have them."],
  ["Protect this device", "Set a password to keep the key encrypted in this browser."],
  ["Add margin", "Send SOL from your wallet to your vault."],
];

function ForWallet({ owner }: { owner: string }) {
  const [state, setState] = useState<{ v: VaultState | null } | { error: string } | null>(null);
  const load = useCallback(() => {
    vaultChain
      .fetch(owner)
      .then((v) => setState({ v }))
      .catch((e: Error) => setState({ error: e.message }));
  }, [owner]);
  useEffect(() => {
    setState(null);
    load();
  }, [load]);
  if (!state) return <div className="skeleton h-48 opacity-50" aria-hidden="true" />;
  if ("error" in state) return <p className="rounded-[6px] border border-line bg-panel px-5 py-4 text-[14px] text-text-2">{state.error}</p>;
  if (!state.v) return <CreateVault owner={owner} onOpened={load} />;
  return <VaultDashboard v={state.v} owner={owner} refresh={load} />;
}

/** The vault screen (§8.4): create and back up, deposit, withdraw with the vault key, recovery. */
export function VaultView() {
  const { account } = useWallet();
  const { setWalletOpen } = useSession();
  if (vaultProgramConfigured)
    return (
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6 px-4 py-10 sm:py-14">
        <header className="flex items-center gap-4">
          <Mark size={36} />
          <h1 className="text-[28px] font-light tracking-[-0.02em] text-text">Your vault</h1>
        </header>
        {account ? (
          <ForWallet owner={account.address} />
        ) : (
          <section className="flex flex-col items-start gap-4 rounded-[6px] border border-line bg-panel p-6">
            <p className="text-[15px] leading-relaxed text-text-2">Connect the wallet you trade with. The vault belongs to that wallet; only your vault key can send money anywhere else.</p>
            <button type="button" onClick={() => setWalletOpen(true)} className="btn-primary h-12 text-[15px]">
              Connect wallet
            </button>
          </section>
        )}
      </div>
    );
  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col gap-8 px-4 py-10 sm:py-14">
      <header className="flex flex-col items-start gap-5">
        <Mark size={44} />
        <div>
          <h1 className="text-[28px] font-light leading-tight tracking-[-0.02em] text-text">Your vault</h1>
          <p className="mt-3 max-w-[560px] text-[15px] leading-relaxed text-text-2">
            Your margin lives in a vault on Solana. You trade with your usual wallet, but money can only leave the vault with a Winternitz signature, a hash-based scheme that quantum computers are not known to break.
          </p>
          <p className="mt-3 max-w-[560px] text-[15px] leading-relaxed text-text-2">Each signature is used once. After every withdrawal the vault moves to a fresh key.</p>
        </div>
      </header>

      <ol className="flex flex-col rounded-[6px] border border-line bg-panel">
        {STEPS.map(([title, body], i) => (
          <li key={title} className="flex gap-4 border-b border-line px-5 py-4 last:border-0">
            <span className="num mt-px font-mono text-[13px] text-text-3">{String(i + 1).padStart(2, "0")}</span>
            <div>
              <h2 className="text-[15px] text-text">{title}</h2>
              <p className="mt-1 text-[14px] leading-relaxed text-text-2">{body}</p>
            </div>
          </li>
        ))}
      </ol>

      <div className="flex flex-col gap-3 rounded-[6px] border border-line-strong bg-panel-2 px-5 py-4">
        <p className="text-[14px] leading-relaxed text-text-2">The vault opens at launch. Until then you can trade with test funds: live prices, no real money.</p>
        <div className="flex flex-wrap gap-2">
          <Link href="/app" className="btn-primary h-10 text-[14px]">
            Trade with test funds
          </Link>
          <Link href="/docs/vault" className="btn-quiet h-10 text-[14px]">
            How the vault works
          </Link>
        </div>
      </div>

      <p className="text-[13px] leading-relaxed text-text-3">
        Lost your vault key? Start recovery from your wallet. After 14 days the funds unlock to that wallet, unless someone with the vault key cancels it.
      </p>
    </div>
  );
}
