"use client";

import { formatSol, formatUsd, lamportsToSol } from "@thyris/core";
import { hex, type SignedRecord } from "@thyris/pq";
import { idbSignLog, keyStore } from "@thyris/pq/idb";
import { useCallback, useEffect, useState } from "react";
import type { VaultState } from "@/lib/vault";
import { useSession } from "@/lib/session";
import { Deposit } from "./Deposit";
import { KeyHistory } from "./KeyHistory";
import { Recovery } from "./Recovery";
import { ImportKey, Unsent, Withdraw } from "./Withdraw";
import { Plate, dateText, shortAddr } from "./shared";

type Tab = "deposit" | "withdraw";

function CopyAddress({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="t-link"
      onClick={() =>
        void navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          })
          .catch(() => undefined)
      }
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** An open vault: balance and key, add margin, withdraw with the vault key, key history, recovery (§8.4). */
export function VaultDashboard({ v, owner, refresh }: { v: VaultState; owner: string; refresh: () => void }) {
  const { solUsd } = useSession();
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  useEffect(() => {
    void keyStore.load(owner).then((b) => setHasKey(Boolean(b && b.vault === v.address)));
  }, [owner, v.address]);
  // a request signed under the current key that never landed blocks new signatures until it is sent
  const [unsent, setUnsent] = useState<SignedRecord | null>(null);
  const checkUnsent = useCallback(() => {
    void idbSignLog
      .get(v.address, v.epoch)
      .then((r) => setUnsent(r?.request ? r : null))
      .catch(() => setUnsent(null));
  }, [v.address, v.epoch]);
  useEffect(checkUnsent, [checkUnsent]);

  const [tab, setTab] = useState<Tab>("deposit");
  const balance = lamportsToSol(v.balance);
  const pk = hex(v.pqPubkey);

  return (
    <>
      <Plate className="tv-key" label="Your vault">
        <div className="tv-plate-h t-label">
          <span>Margin in your vault</span>
          <span>Epoch {v.epoch.toString()}</span>
        </div>
        <div className="tv-balance">
          <span className="num">{formatSol(balance)}</span>
          <span className="u">SOL</span>
        </div>
        <div className="tv-balance-usd num">{solUsd > 0 ? formatUsd(balance * solUsd) : null}</div>
        <dl className="tv-rows">
          <div>
            <dt>Vault</dt>
            <dd>
              <span className="num" title={v.address}>
                {shortAddr(v.address, 6)}
              </span>
              <CopyAddress text={v.address} />
            </dd>
          </div>
          <div>
            <dt>Current key</dt>
            <dd className="num" title={pk}>
              {pk.slice(0, 8)}…{pk.slice(-8)}
            </dd>
          </div>
          <div>
            <dt>This device</dt>
            <dd className={hasKey === false ? "tv-warn" : undefined}>
              {hasKey === null ? "Checking…" : hasKey ? "Holds your vault key" : "No vault key here yet"}
            </dd>
          </div>
          <div>
            <dt>Recovery</dt>
            <dd className={v.recovery.active ? "tv-warn" : undefined}>
              {v.recovery.active ? `Unlocks on ${dateText(v.recovery.unlockAt * 1000)}` : "Not running"}
            </dd>
          </div>
        </dl>
      </Plate>

      {unsent && <Unsent owner={owner} rec={unsent} onDone={refresh} />}

      <section className="tv-card" aria-label="Move margin">
        <div className="t-seg tv-tabs" role="tablist" aria-label="Move margin">
          <button
            type="button"
            role="tab"
            id="tv-tab-deposit"
            aria-controls="tv-panel"
            aria-selected={tab === "deposit"}
            onClick={() => setTab("deposit")}
          >
            Add margin
          </button>
          <button
            type="button"
            role="tab"
            id="tv-tab-withdraw"
            aria-controls="tv-panel"
            aria-selected={tab === "withdraw"}
            onClick={() => setTab("withdraw")}
          >
            Withdraw
          </button>
        </div>
        <div id="tv-panel" role="tabpanel" aria-labelledby={`tv-tab-${tab}`}>
          {tab === "deposit" ? (
            <Deposit owner={owner} onDone={refresh} />
          ) : unsent ? (
            <p className="tv-text">
              Your vault key already signed the request above. Send it first; then the next key can sign a
              withdrawal.
            </p>
          ) : hasKey ? (
            <Withdraw v={v} owner={owner} onDone={refresh} onSigned={checkUnsent} />
          ) : hasKey === false ? (
            <ImportKey v={v} owner={owner} onDone={() => setHasKey(true)} />
          ) : (
            <div className="tv-form-skel skel" aria-hidden="true" />
          )}
        </div>
      </section>

      <KeyHistory v={v} pending={Boolean(unsent)} />

      <Recovery v={v} owner={owner} onDone={refresh} onSigned={checkUnsent} />
    </>
  );
}
