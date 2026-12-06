"use client";

import { formatSol, lamportsToSol, solToLamports } from "@thyris/core";
import {
  KeyAlreadyUsed,
  WrongPassword,
  clusterId,
  decryptSecret,
  deriveKey,
  encryptSecret,
  equalBytes,
  fromHex,
  hex,
  isValidWords,
  publicKey,
  recoveryCancelDigest,
  signOnce,
  wipe,
  withdrawDigest,
  wordsToSecret,
  type SignedRecord,
} from "@thyris/pq";
import { idbSignLog, keyStore } from "@thyris/pq/idb";
import { isAddress } from "@solana/kit";
import { useCallback, useEffect, useState } from "react";
import { env } from "@/lib/env";
import { rpc } from "@/lib/tx";
import { addressBytes, vaultChain, type VaultState } from "@/lib/vault";

/** Slots a signed request stays valid: ~2 minutes at ~0.21 s per slot. */
const EXPIRY_SLOTS = 560n;

const cluster = () => clusterId(env.cluster === "localnet" ? "localnet" : "mainnet-beta");

async function unlock(owner: string, password: string): Promise<Uint8Array> {
  const blob = await keyStore.load(owner);
  if (!blob) throw new Error("No vault key on this device. Import it with your 24 words first.");
  return decryptSecret(blob, password);
}

const input = "h-11 w-full rounded-[4px] border border-line bg-bg-raise px-3 text-[15px] text-text focus:border-line-strong focus:outline-none";

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-[6px] border border-line bg-panel p-5 sm:p-6">
      <h2 className="text-[17px] text-text">{title}</h2>
      {children}
    </section>
  );
}

function Withdraw({ v, owner, onDone, onSigned }: { v: VaultState; owner: string; onDone: () => void; onSigned: () => void }) {
  const [amount, setAmount] = useState("");
  const [dest, setDest] = useState(owner);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    setError(null);
    const lamports = Number(amount) > 0 ? solToLamports(Number(amount).toFixed(9)) : 0n;
    if (lamports <= 0n) return setError("Enter an amount of SOL.");
    if (lamports > v.balance) return setError(`Your vault holds ${formatSol(lamportsToSol(v.balance))} SOL.`);
    if (!isAddress(dest)) return setError("That destination isn't a Solana address.");
    let secret: Uint8Array | null = null;
    try {
      setBusy("Signing with your vault key…");
      secret = await unlock(owner, pw);
      const vault = addressBytes(v.address);
      if (!equalBytes(deriveKey(secret, vault, v.epoch).pk, v.pqPubkey)) throw new Error("This device holds a different vault key. Import the right 24 words.");
      const slot = await rpc().getSlot({ commitment: "confirmed" }).send();
      const expirySlot = BigInt(slot) + EXPIRY_SLOTS;
      const nextPk = publicKey(secret, vault, v.epoch + 1n);
      const digest = withdrawDigest({
        programId: addressBytes(env.vaultProgramId),
        clusterId: cluster(),
        vault,
        epoch: v.epoch,
        amount: lamports,
        destination: addressBytes(dest),
        nextPk,
        expirySlot,
      });
      const signature = await signOnce(idbSignLog, secret, v.address, vault, v.epoch, digest, {
        kind: "withdraw",
        amount: lamports.toString(),
        destination: dest,
        nextPk: hex(nextPk),
        expirySlot: expirySlot.toString(),
      });
      setBusy("Confirm in your wallet…");
      await vaultChain.withdraw({ owner, amount: lamports, destination: dest, nextPk, expirySlot, signature });
      setDone(true);
      setPw("");
      onDone();
    } catch (e) {
      setError(
        e instanceof WrongPassword || e instanceof KeyAlreadyUsed ? e.message : e instanceof Error ? e.message : "The withdrawal did not go through.",
      );
      // it may have landed after all (timeout): re-read the vault; otherwise show the waiting signature
      onDone();
      onSigned();
    } finally {
      wipe(secret ?? undefined);
      setBusy(null);
    }
  };

  return (
    <Card title="Withdraw">
      {done && <p className="rounded-[4px] border border-long/30 bg-long-bg/40 px-3 py-2.5 text-[14px] text-long">Your vault moved to a fresh key.</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-[13px] text-text-3">
          Amount
          <div className="mt-1 flex h-11 items-center rounded-[4px] border border-line bg-bg-raise px-3 focus-within:border-line-strong">
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(",", ".").replace(/[^0-9.]/g, ""))} className="num w-full bg-transparent font-mono text-[15px] text-text focus:outline-none" placeholder="0" />
            <button type="button" onClick={() => setAmount(String(lamportsToSol(v.balance)))} className="text-[12.5px] text-text-3 hover:text-text">
              Max
            </button>
          </div>
        </label>
        <label className="text-[13px] text-text-3">
          To
          <input value={dest} onChange={(e) => setDest(e.target.value.trim())} spellCheck={false} className={`${input} mt-1 font-mono text-[13px]`} />
        </label>
      </div>
      <label className="text-[13px] text-text-3 sm:max-w-[320px]">
        Device password
        <input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} className={`${input} mt-1`} />
      </label>
      <p className="text-[13px] leading-relaxed text-text-3">The request is signed with your vault key in this browser. The key is used once; after the withdrawal the vault moves to the next one.</p>
      <button type="button" onClick={() => void submit()} disabled={Boolean(busy)} className="btn-primary h-12 self-start text-[15px] disabled:opacity-60">
        {busy ?? "Withdraw"}
      </button>
      {error && (
        <p role="alert" className="text-[14px] text-short">
          {error}
        </p>
      )}
    </Card>
  );
}

function ImportKey({ v, owner, onDone }: { v: VaultState; owner: string; onDone: () => void }) {
  const [words, setWords] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setError(null);
    if (!isValidWords(words)) return setError("These words don't form a valid vault key. Check spelling and order.");
    if (pw.length < 8) return setError("Use a password of at least 8 characters.");
    if (pw !== pw2) return setError("The two passwords don't match.");
    let secret: Uint8Array | null = null;
    setBusy(true);
    try {
      secret = wordsToSecret(words);
      if (!equalBytes(deriveKey(secret, addressBytes(v.address), v.epoch).pk, v.pqPubkey)) throw new Error("These words belong to a different vault key.");
      await keyStore.save(await encryptSecret(secret, pw, { wallet: owner, vault: v.address }));
      setWords("");
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed.");
    } finally {
      wipe(secret ?? undefined);
      setBusy(false);
    }
  };
  return (
    <Card title="Use your vault key on this device">
      <p className="text-[14px] leading-relaxed text-text-2">Enter your 24 words. They are checked against your vault&apos;s current key and never leave this browser.</p>
      <textarea value={words} onChange={(e) => setWords(e.target.value)} rows={4} spellCheck={false} autoCapitalize="none" aria-label="24 words" className="rounded-[4px] border border-line bg-bg-raise p-3 font-mono text-[14px] text-text focus:border-line-strong focus:outline-none" />
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-[13px] text-text-3">
          New device password
          <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} className={`${input} mt-1`} />
        </label>
        <label className="text-[13px] text-text-3">
          Repeat password
          <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} className={`${input} mt-1`} />
        </label>
      </div>
      <button type="button" onClick={() => void submit()} disabled={busy} className="btn-primary h-12 self-start text-[15px] disabled:opacity-60">
        {busy ? "Checking…" : "Import key"}
      </button>
      {error && (
        <p role="alert" className="text-[14px] text-short">
          {error}
        </p>
      )}
    </Card>
  );
}

function Recovery({ v, owner, onDone, onSigned }: { v: VaultState; owner: string; onDone: () => void; onSigned: () => void }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = Date.now() / 1000;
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
        const digest = recoveryCancelDigest({ programId: addressBytes(env.vaultProgramId), clusterId: cluster(), vault, epoch: v.epoch, nextPk, expirySlot });
        const signature = await signOnce(idbSignLog, secret, v.address, vault, v.epoch, digest, {
          kind: "recoveryCancel",
          nextPk: hex(nextPk),
          expirySlot: expirySlot.toString(),
        });
        await vaultChain.recoveryCancel({ owner, nextPk, expirySlot, signature });
      } finally {
        wipe(secret ?? undefined);
      }
    });
  const unlockDate = new Date(v.recovery.unlockAt * 1000).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" });
  return (
    <Card title="Lost your vault key?">
      {!v.recovery.active ? (
        <>
          <p className="text-[14px] leading-relaxed text-text-2">
            Start recovery from your wallet. After 14 days the funds unlock to that wallet, unless someone with the vault key cancels it. This path relies on your wallet&apos;s usual signature, not the post-quantum one. New positions can&apos;t be opened while it runs.
          </p>
          <button type="button" disabled={busy} onClick={() => void run(() => vaultChain.recoveryStart(owner))} className="btn-quiet h-11 self-start text-[14px]">
            Start recovery
          </button>
        </>
      ) : (
        <>
          <p className="text-[14px] leading-relaxed text-warn">Recovery unlocks on {unlockDate}. Your vault key can cancel it until then.</p>
          {now >= v.recovery.unlockAt ? (
            <button type="button" disabled={busy} onClick={() => void run(() => vaultChain.recoveryFinish(owner))} className="btn-primary h-11 self-start text-[14px]">
              Finish recovery
            </button>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-[13px] text-text-3">
                Device password
                <input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} className={`${input} mt-1 w-64`} />
              </label>
              <button type="button" disabled={busy || !pw} onClick={() => void cancel()} className="btn-quiet h-11 text-[14px]">
                Cancel recovery
              </button>
            </div>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-[14px] text-short">
          {error}
        </p>
      )}
    </Card>
  );
}

/**
 * A request this device signed with the current vault key that has not landed (wallet closed, network
 * timeout). The key must not sign anything else, so the same request is sent again. After it expires,
 * sending it still moves the vault to a fresh key and no SOL moves.
 */
function Unsent({ owner, rec, onDone }: { owner: string; rec: SignedRecord; onDone: () => void }) {
  const [slot, setSlot] = useState<bigint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => void rpc().getSlot({ commitment: "confirmed" }).send().then(setSlot).catch(() => undefined);
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);
  const r = rec.request;
  if (!r) return null;
  const expired = slot !== null && slot > BigInt(r.expirySlot);
  const what = r.kind === "withdraw" ? `a withdrawal of ${formatSol(lamportsToSol(BigInt(r.amount)))} SOL to ${r.destination.slice(0, 4)}…${r.destination.slice(-4)}` : r.kind === "close" ? "closing the vault" : "cancelling recovery";
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const common = { owner, nextPk: fromHex(r.nextPk), expirySlot: BigInt(r.expirySlot), signature: fromHex(r.signature) };
      if (r.kind === "withdraw") await vaultChain.withdraw({ ...common, amount: BigInt(r.amount), destination: r.destination });
      else if (r.kind === "recoveryCancel") await vaultChain.recoveryCancel(common);
      else throw new Error("Closing the vault is not available here yet.");
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not go through.");
      onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="A signed request has not landed">
      <p className="text-[14px] leading-relaxed text-text-2">
        Your vault key signed {what}, and the network has not received it. Each vault key signs once, so this is the only request it can send.
      </p>
      <p className="text-[14px] leading-relaxed text-text-2">
        {expired
          ? "It has expired. Sending it now moves your vault to a fresh key and no SOL moves. Then you can make a new request."
          : "Send it again to finish it. If you'd rather not, wait about two minutes for it to expire, then send it to move to a fresh key without moving SOL."}
      </p>
      <button type="button" disabled={busy || slot === null} onClick={() => void send()} className="btn-primary h-11 self-start text-[14px] disabled:opacity-60">
        {busy ? "Confirm in your wallet…" : expired ? "Move to a fresh key" : "Send it again"}
      </button>
      {error && (
        <p role="alert" className="text-[14px] text-short">
          {error}
        </p>
      )}
    </Card>
  );
}

/** An open vault: balance, epoch, withdraw with the vault key, import on a new device, recovery (§8.4). */
export function VaultDashboard({ v, owner, refresh }: { v: VaultState; owner: string; refresh: () => void }) {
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
  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-wrap items-end justify-between gap-4 rounded-[6px] border border-line bg-panel p-5 sm:p-6">
        <div>
          <div className="text-[13px] text-text-3">Margin in your vault</div>
          <div className="num mt-1 font-mono text-[30px] font-light text-text">{formatSol(lamportsToSol(v.balance))} SOL</div>
        </div>
        <span className="rounded-[4px] border border-line-strong px-2.5 py-1 font-mono text-[12.5px] text-text-2">Epoch {v.epoch.toString()}</span>
      </section>
      {hasKey === false && <ImportKey v={v} owner={owner} onDone={() => setHasKey(true)} />}
      {unsent ? <Unsent owner={owner} rec={unsent} onDone={refresh} /> : hasKey && <Withdraw v={v} owner={owner} onDone={refresh} onSigned={checkUnsent} />}
      <Recovery v={v} owner={owner} onDone={refresh} onSigned={checkUnsent} />
    </div>
  );
}
