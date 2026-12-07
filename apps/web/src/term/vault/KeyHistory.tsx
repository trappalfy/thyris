"use client";

import { formatSol, lamportsToSol } from "@thyris/core";
import type { SignedRecord } from "@thyris/pq";
import { idbSignLog } from "@thyris/pq/idb";
import { useEffect, useState } from "react";
import type { VaultState } from "@/lib/vault";
import { shortAddr, shortDate } from "./shared";

/** Epochs listed, newest first. */
const SHOWN = 12n;

function signed(rec: SignedRecord): string {
  const r = rec.request;
  if (!r) return "Signed a request on this device.";
  if (r.kind === "withdraw")
    return `Signed a withdrawal of ${formatSol(lamportsToSol(BigInt(r.amount)))} SOL to ${shortAddr(r.destination)}.`;
  if (r.kind === "recoveryCancel") return "Signed: cancel recovery.";
  return "Signed: close the vault.";
}

/**
 * Epoch history (§8.4). The epoch comes from the chain; what each key signed comes from this device's sign
 * log, so keys used on another device, or before this browser held the key, show no detail.
 */
export function KeyHistory({ v, pending }: { v: VaultState; pending: boolean }) {
  const [rows, setRows] = useState<{ epoch: bigint; rec: SignedRecord | undefined }[] | null>(null);
  useEffect(() => {
    let on = true;
    const epochs: bigint[] = [];
    const last = v.epoch >= SHOWN ? v.epoch - SHOWN + 1n : 0n;
    for (let e = v.epoch; e >= last; e -= 1n) epochs.push(e);
    void Promise.all(epochs.map((e) => idbSignLog.get(v.address, e).catch(() => undefined))).then((recs) => {
      if (on) setRows(epochs.map((epoch, i) => ({ epoch, rec: recs[i] })));
    });
    return () => {
      on = false;
    };
  }, [v.address, v.epoch, pending]);

  return (
    <section className="tv-sec" aria-labelledby="tv-history-title">
      <header className="tv-sec-h">
        <h2 id="tv-history-title" className="tv-h3">
          Key history
        </h2>
        <span className="t-label">
          {v.epoch > 0n ? `${(v.epoch + 1n).toString()} keys so far` : "First key"}
        </span>
      </header>
      <p className="tv-small">
        Each key signs once. When it does, the vault moves to the next epoch and a fresh key.
      </p>
      {rows === null ? (
        <div className="tv-history-skel skel" aria-hidden="true" />
      ) : (
        <ol className="tv-history">
          {rows.map(({ epoch, rec }) => {
            const current = epoch === v.epoch;
            return (
              <li key={epoch.toString()} data-current={current ? "" : undefined}>
                <span className="e">Epoch {epoch.toString()}</span>
                <span className="w">
                  {current
                    ? rec?.request
                      ? "Current key. It signed a request that has not landed yet."
                      : "Current key. Ready for your next withdrawal."
                    : rec
                      ? signed(rec)
                      : "Used. No record on this device."}
                </span>
                <span className="d">{rec ? shortDate(rec.at) : ""}</span>
              </li>
            );
          })}
        </ol>
      )}
      {v.epoch >= SHOWN && <p className="tv-small">Showing the last {SHOWN.toString()} epochs.</p>}
    </section>
  );
}
