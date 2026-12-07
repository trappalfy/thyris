"use client";

import { hex, publicKey, recoveryCancelDigest, signOnce, wipe } from "@thyris/pq";
import { idbSignLog } from "@thyris/pq/idb";
import { useEffect, useState } from "react";
import { env } from "@/lib/env";
import { rpc } from "@/lib/tx";
import { addressBytes, vaultChain, type VaultState } from "@/lib/vault";
import { Button } from "@/ui/Button";
import { EXPIRY_SLOTS, ErrorNote, Field, cluster, dateText, unlock } from "./shared";

function left(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}

/**
 * Lost key (§4.4): the wallet starts recovery, after 14 days the wallet finishes it; until then the vault
 * key can cancel it with a Winternitz signature. A timer shows how long is left.
 */
export function Recovery({
  v,
  owner,
  onDone,
  onSigned,
}: {
  v: VaultState;
  owner: string;
  onDone: () => void;
  onSigned: () => void;
}) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!v.recovery.active) return;
    setNow(Date.now() / 1000);
    const t = setInterval(() => setNow(Date.now() / 1000), 30_000);
    return () => clearInterval(t);
  }, [v.recovery.active]);

  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not go through.");
      onDone();
      onSigned();
    } finally {
      setBusy(false);
    }
  };
  const cancel = () =>
    run(async () => {
      let secret: Uint8Array | null = null;
      try {
        secret = await unlock(owner, pw);
        const vault = addressBytes(v.address);
        const slot = await rpc().getSlot({ commitment: "confirmed" }).send();
        const expirySlot = BigInt(slot) + EXPIRY_SLOTS;
        const nextPk = publicKey(secret, vault, v.epoch + 1n);
        const digest = recoveryCancelDigest({
          programId: addressBytes(env.vaultProgramId),
          clusterId: cluster(),
          vault,
          epoch: v.epoch,
          nextPk,
          expirySlot,
        });
        const signature = await signOnce(idbSignLog, secret, v.address, vault, v.epoch, digest, {
          kind: "recoveryCancel",
          nextPk: hex(nextPk),
          expirySlot: expirySlot.toString(),
        });
        await vaultChain.recoveryCancel({ owner, nextPk, expirySlot, signature });
        setPw("");
      } finally {
        wipe(secret ?? undefined);
      }
    });

  const { active, startedAt, unlockAt } = v.recovery;
  const unlockDate = dateText(unlockAt * 1000);
  const span = unlockAt - startedAt;
  const done = span > 0 ? Math.min(1, Math.max(0, (now - startedAt) / span)) : 1;
  const open = now >= unlockAt;

  return (
    <section className="tv-card" aria-labelledby="tv-recovery-title">
      <header className="tv-card-head">
        <span className="t-label">Recovery</span>
        <h2 id="tv-recovery-title" className="tv-h3">
          Lost your vault key?
        </h2>
      </header>
      {!active ? (
        <>
          <p className="tv-text">
            Start recovery from your wallet. After 14 days the funds unlock to that wallet, unless someone
            with the vault key cancels it. This path relies on your wallet&apos;s usual signature, not the
            post-quantum one. New positions can&apos;t be opened while it runs.
          </p>
          <div className="tv-actions">
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => void run(() => vaultChain.recoveryStart(owner))}
            >
              {busy ? "Confirm in your wallet…" : "Start recovery"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="t-note" data-tone="warn">
            Recovery unlocks on {unlockDate}. Your vault key can cancel it until then.
          </p>
          <div className="tv-timer">
            <div
              className="tv-track"
              role="progressbar"
              aria-label="Recovery delay"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(done * 100)}
            >
              <span style={{ width: `${done * 100}%` }} />
            </div>
            <dl className="tv-rows">
              <div>
                <dt>Started</dt>
                <dd>{dateText(startedAt * 1000)}</dd>
              </div>
              <div>
                <dt>Unlocks</dt>
                <dd>{unlockDate}</dd>
              </div>
              <div>
                <dt>Time left</dt>
                <dd>{open ? "None. You can finish it now." : left(unlockAt - now)}</dd>
              </div>
            </dl>
          </div>
          {open ? (
            <div className="tv-actions">
              <Button
                variant="dark"
                disabled={busy}
                onClick={() => void run(() => vaultChain.recoveryFinish(owner))}
              >
                {busy ? "Confirm in your wallet…" : "Finish recovery"}
              </Button>
            </div>
          ) : (
            <div className="tv-cancel">
              <Field
                className="tv-pw"
                label="Device password"
                type="password"
                autoComplete="current-password"
                value={pw}
                onChange={(e) => setPw(e.target.value)}
              />
              <Button variant="quiet" disabled={busy || !pw} onClick={() => void cancel()}>
                {busy ? "Signing with your vault key…" : "Cancel recovery"}
              </Button>
            </div>
          )}
        </>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </section>
  );
}
