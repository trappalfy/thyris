"use client";

import { clusterId, decryptSecret } from "@thyris/pq";
import { keyStore } from "@thyris/pq/idb";
import { useEffect, useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { env } from "@/lib/env";

/** Slots a signed request stays valid: ~2 minutes at ~0.21 s per slot. */
export const EXPIRY_SLOTS = 560n;

export const cluster = () => clusterId(env.cluster === "localnet" ? "localnet" : "mainnet-beta");

/** Decrypt this device's vault secret. The caller wipes it as soon as it is done. */
export async function unlock(owner: string, password: string): Promise<Uint8Array> {
  const blob = await keyStore.load(owner);
  if (!blob) throw new Error("No vault key on this device. Import it with your 24 words first.");
  return decryptSecret(blob, password);
}

/** Typed SOL amounts: comma as decimal point, digits and one dot only. */
export const cleanAmount = (s: string) => s.replace(",", ".").replace(/[^0-9.]/g, "");

/** Exact decimal text of a lamport amount, trailing zeros trimmed: 1500000000n -> "1.5". */
export function lamportsText(l: bigint): string {
  const neg = l < 0n;
  const a = neg ? -l : l;
  const frac = (a % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${a / 1_000_000_000n}${frac ? `.${frac}` : ""}`;
}

export const shortAddr = (a: string, n = 4) => (a.length > n * 2 + 1 ? `${a.slice(0, n)}…${a.slice(-n)}` : a);

export const dateText = (ms: number) =>
  new Date(ms).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
export const shortDate = (ms: number) =>
  new Date(ms).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });

/** True once `ms` have passed since mount: skeletons show for at most 600 ms (§4.6). */
export function useAfter(ms: number): boolean {
  const [done, setDone] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDone(true), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return done;
}

/** Frame with ice corner brackets, the site's signature plate in terminal size. */
export function Plate({
  children,
  className,
  label,
}: {
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <div className={`tv-plate ${className ?? ""}`} role={label ? "group" : undefined} aria-label={label}>
      <i className="a" aria-hidden="true" />
      <i className="b" aria-hidden="true" />
      <i className="c" aria-hidden="true" />
      <i className="d" aria-hidden="true" />
      {children}
    </div>
  );
}

/** Label above a terminal field. `after` sits inside the frame, right of the input (Max, a unit). */
export function Field({
  label,
  unit,
  after,
  invalid,
  className,
  ...input
}: {
  label: string;
  unit?: string;
  after?: ReactNode;
  invalid?: boolean;
  className?: string;
} & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className={`tv-f ${className ?? ""}`}>
      <label htmlFor={id} className="t-label">
        {label}
      </label>
      <div className="t-field" data-invalid={invalid ? "" : undefined}>
        <input id={id} {...input} />
        {unit && <span className="unit">{unit}</span>}
        {after}
      </div>
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="t-note" data-tone="error">
      {children}
    </p>
  );
}

/** What the vault key does and does not protect (THYRIS-REDO §3.6, same words). */
export function Honest() {
  return (
    <dl className="tv-honest">
      <div>
        <dt>What the vault key protects</dt>
        <dd>Withdrawals from your vault.</dd>
      </div>
      <div>
        <dt>What it doesn&apos;t</dt>
        <dd>
          Your wallet, your trades, or Solana&apos;s own signatures. The signature code has not been reviewed
          by an outside firm yet.
        </dd>
      </div>
    </dl>
  );
}
