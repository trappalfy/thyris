"use client";

import { formatSol, solToLamports } from "@thyris/core";
import { useState } from "react";
import { vaultChain } from "@/lib/vault";
import { Button } from "@/ui/Button";
import { ErrorNote, Field, cleanAmount } from "./shared";

/** §4.5 #2: a plain SOL transfer from the wallet into the vault, signed by the wallet. */
export function Deposit({ owner, onDone }: { owner: string; onDone: () => void }) {
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<number | null>(null);

  const deposit = async () => {
    setError(null);
    setAdded(null);
    const v = Number(amount);
    if (!(v > 0)) return setError("Enter an amount of SOL.");
    setBusy(true);
    try {
      await vaultChain.deposit(owner, solToLamports(v.toFixed(9)));
      setAdded(v);
      setAmount("");
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The deposit did not go through.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tv-form">
      {added !== null && (
        <p role="status" className="t-note" data-tone="ok">
          Added {formatSol(added)} SOL to your vault.
        </p>
      )}
      <p className="tv-text">Send SOL from your wallet to your vault.</p>
      <Field
        className="tv-amount"
        label="Amount"
        unit="SOL"
        inputMode="decimal"
        autoComplete="off"
        placeholder="0"
        value={amount}
        onChange={(e) => setAmount(cleanAmount(e.target.value))}
      />
      <p className="tv-small">
        Your wallet signs this transfer. Thyris can move margin only into your own positions and back.
      </p>
      <div className="tv-actions">
        <Button variant="light" onClick={() => void deposit()} disabled={busy}>
          {busy ? "Confirm in your wallet…" : "Add margin"}
        </Button>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
