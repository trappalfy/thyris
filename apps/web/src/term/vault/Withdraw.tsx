"use client";

import { formatSol, lamportsToSol, solToLamports } from "@thyris/core";
import {
  KeyAlreadyUsed,
  WrongPassword,
  deriveKey,
  encryptSecret,
  equalBytes,
  fromHex,
  hex,
  isValidWords,
  publicKey,
  signOnce,
  wipe,
  withdrawDigest,
  wordsToSecret,
  type SignedRecord,
} from "@thyris/pq";
import { idbSignLog, keyStore } from "@thyris/pq/idb";
import { isAddress } from "@solana/kit";
import { useEffect, useId, useState } from "react";
import { env } from "@/lib/env";
import { rpc } from "@/lib/tx";
import { addressBytes, vaultChain, type VaultState } from "@/lib/vault";
import { Button } from "@/ui/Button";
import {
  EXPIRY_SLOTS,
  ErrorNote,
  Field,
  cleanAmount,
  cluster,
  lamportsText,
  shortAddr,
  unlock,
} from "./shared";

/**
 * Withdraw with the vault key (§4.5 #3): amount and destination, device password, Winternitz signature in
 * this browser, then the transaction. The key of this epoch signs once; the vault moves to the next one.
 */
export function Withdraw({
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
  const [amount, setAmount] = useState("");
  const [dest, setDest] = useState(owner);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    setError(null);
    setDone(false);
    const lamports = Number(amount) > 0 ? solToLamports(Number(amount).toFixed(9)) : 0n;
    if (lamports <= 0n) return setError("Enter an amount of SOL.");
    if (lamports > v.balance) return setError(`Your vault holds ${formatSol(lamportsToSol(v.balance))} SOL.`);
    if (!isAddress(dest)) return setError("That destination isn't a Solana address.");
    let secret: Uint8Array | null = null;
    try {
      setBusy("Signing with your vault key…");
      secret = await unlock(owner, pw);
      const vault = addressBytes(v.address);
      if (!equalBytes(deriveKey(secret, vault, v.epoch).pk, v.pqPubkey))
        throw new Error("This device holds a different vault key. Import the right 24 words.");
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
      await vaultChain.withdraw({
        owner,
        amount: lamports,
        destination: dest,
        nextPk,
        expirySlot,
        signature,
      });
      setDone(true);
      setPw("");
      setAmount("");
      onDone();
    } catch (e) {
      setError(
        e instanceof WrongPassword || e instanceof KeyAlreadyUsed
          ? e.message
          : e instanceof Error
            ? e.message
            : "The withdrawal did not go through.",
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
    <div className="tv-form">
      {done && (
        <p role="status" className="t-note" data-tone="ok">
          Your vault moved to a fresh key.
        </p>
      )}
      <div className="tv-grid2">
        <Field
          label="Amount"
          unit="SOL"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={amount}
          onChange={(e) => setAmount(cleanAmount(e.target.value))}
          after={
            <button
              type="button"
              className="t-link tv-max"
              onClick={() => setAmount(lamportsText(v.balance))}
            >
              Max
            </button>
          }
        />
        <Field
          label="To"
          value={dest}
          onChange={(e) => setDest(e.target.value.trim())}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="none"
          className="tv-addr"
        />
      </div>
      {dest !== owner && (
        <p className="tv-small">
          Not your wallet. Check the address before you sign: a withdrawal can&apos;t be undone.{" "}
          <button type="button" className="t-link" onClick={() => setDest(owner)}>
            Send to my wallet
          </button>
        </p>
      )}
      <Field
        className="tv-pw"
        label="Device password"
        type="password"
        autoComplete="current-password"
        value={pw}
        onChange={(e) => setPw(e.target.value)}
      />
      <p className="tv-small">
        The request is signed with your vault key in this browser. The key is used once; after the withdrawal
        the vault moves to the next one.
      </p>
      <div className="tv-actions">
        <Button variant="light" onClick={() => void submit()} disabled={Boolean(busy)} aria-live="polite">
          {busy ?? "Withdraw"}
        </Button>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

/** A new device: the 24 words are checked against the vault's current key, then kept encrypted here. */
export function ImportKey({ v, owner, onDone }: { v: VaultState; owner: string; onDone: () => void }) {
  const [words, setWords] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const submit = async () => {
    setError(null);
    if (!isValidWords(words))
      return setError("These words don't form a valid vault key. Check spelling and order.");
    if (pw.length < 8) return setError("Use a password of at least 8 characters.");
    if (pw !== pw2) return setError("The two passwords don't match.");
    let secret: Uint8Array | null = null;
    setBusy(true);
    try {
      secret = wordsToSecret(words);
      if (!equalBytes(deriveKey(secret, addressBytes(v.address), v.epoch).pk, v.pqPubkey))
        throw new Error("These words belong to a different vault key.");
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
    <div className="tv-form">
      <div>
        <h3 className="tv-h3">Use your vault key on this device</h3>
        <p className="tv-text tv-mt">
          Enter your 24 words. They are checked against your vault&apos;s current key and never leave this
          browser.
        </p>
      </div>
      <div className="tv-f">
        <label htmlFor={id} className="t-label">
          24 words
        </label>
        <textarea
          id={id}
          className="tv-textarea"
          value={words}
          onChange={(e) => setWords(e.target.value)}
          rows={4}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
        />
      </div>
      <div className="tv-grid2">
        <Field
          label="New device password"
          type="password"
          autoComplete="new-password"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
        />
        <Field
          label="Repeat password"
          type="password"
          autoComplete="new-password"
          value={pw2}
          onChange={(e) => setPw2(e.target.value)}
        />
      </div>
      <div className="tv-actions">
        <Button variant="light" onClick={() => void submit()} disabled={busy}>
          {busy ? "Checking…" : "Import key"}
        </Button>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

/**
 * A request this device signed with the current vault key that has not landed (wallet closed, network
 * timeout). The key must not sign anything else, so the same request is sent again. After it expires,
 * sending it still moves the vault to a fresh key and no SOL moves.
 */
export function Unsent({ owner, rec, onDone }: { owner: string; rec: SignedRecord; onDone: () => void }) {
  const [slot, setSlot] = useState<bigint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () =>
      void rpc()
        .getSlot({ commitment: "confirmed" })
        .send()
        .then(setSlot)
        .catch(() => undefined);
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);
  const r = rec.request;
  if (!r) return null;
  const expired = slot !== null && slot > BigInt(r.expirySlot);
  const what =
    r.kind === "withdraw"
      ? `a withdrawal of ${formatSol(lamportsToSol(BigInt(r.amount)))} SOL to ${shortAddr(r.destination)}`
      : r.kind === "close"
        ? "closing the vault"
        : "cancelling recovery";
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const common = {
        owner,
        nextPk: fromHex(r.nextPk),
        expirySlot: BigInt(r.expirySlot),
        signature: fromHex(r.signature),
      };
      if (r.kind === "withdraw")
        await vaultChain.withdraw({ ...common, amount: BigInt(r.amount), destination: r.destination });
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
    <section className="tv-card tv-unsent" aria-labelledby="tv-unsent-title">
      <header className="tv-card-head">
        <span className="t-label tv-warn">Waiting signature</span>
        <h2 id="tv-unsent-title" className="tv-h3">
          A signed request has not landed
        </h2>
      </header>
      <p className="tv-text">
        Your vault key signed {what}, and the network has not received it. Each vault key signs once, so this
        is the only request it can send.
      </p>
      <p className="tv-text">
        {expired
          ? "It has expired. Sending it now moves your vault to a fresh key and no SOL moves. Then you can make a new request."
          : "Send it again to finish it. If you'd rather not, wait about two minutes for it to expire, then send it to move to a fresh key without moving SOL."}
      </p>
      <div className="tv-actions">
        <Button variant="dark" disabled={busy || slot === null} onClick={() => void send()}>
          {busy ? "Confirm in your wallet…" : expired ? "Move to a fresh key" : "Send it again"}
        </Button>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </section>
  );
}
