"use client";

import { deriveKey, encryptSecret, newSecret, pickCheckPositions, secretToWords, suggestWords, wipe } from "@thyris/pq";
import { keyStore } from "@thyris/pq/idb";
import { solToLamports } from "@thyris/core";
import { useEffect, useId, useRef, useState } from "react";
import { addressBytes, vaultAddress, vaultChain } from "@/lib/vault";

type Step = "intro" | "words" | "check" | "password" | "open" | "margin";
const ORDER: Step[] = ["intro", "words", "check", "password", "open", "margin"];
const TITLES: Record<Step, string> = {
  intro: "Create your vault",
  words: "Your vault key",
  check: "Check your backup",
  password: "Protect this device",
  open: "Open your vault",
  margin: "Add margin",
};

function Steps({ step }: { step: Step }) {
  const at = ORDER.indexOf(step);
  return (
    <ol className="flex gap-1.5" aria-label="Progress">
      {ORDER.map((s, i) => (
        <li key={s} aria-current={i === at ? "step" : undefined} className={`h-[3px] flex-1 rounded-full ${i <= at ? "bg-ice" : "bg-line-strong"}`}>
          <span className="sr-only">
            {TITLES[s]}
            {i < at ? ", done" : i === at ? ", current" : ""}
          </span>
        </li>
      ))}
    </ol>
  );
}

function WordsGrid({ words, hidden }: { words: string[]; hidden: boolean }) {
  return (
    <ol className={`grid grid-cols-2 gap-x-6 gap-y-2 rounded-[6px] border border-line bg-bg-raise p-4 sm:grid-cols-3 ${hidden ? "select-none blur-[6px]" : ""}`} aria-hidden={hidden}>
      {words.map((w, i) => (
        <li key={i} className="flex items-baseline gap-2 font-mono text-[14px]">
          <span className="num w-5 text-right text-[12px] text-text-3">{i + 1}</span>
          <span className="text-text">{w}</span>
        </li>
      ))}
    </ol>
  );
}

function WordInput({ pos, value, onChange }: { pos: number; value: string; onChange: (v: string) => void }) {
  const id = useId();
  const sugg = value.length >= 2 ? suggestWords(value, 4).filter((w) => w !== value) : [];
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-[13px] text-text-3">
        Word {pos}
      </label>
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value.trim().toLowerCase())}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        className="h-11 w-full rounded-[4px] border border-line bg-bg-raise px-3 font-mono text-[15px] text-text focus:border-line-strong focus:outline-none"
      />
      {sugg.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {sugg.map((s) => (
            <button key={s} type="button" onClick={() => onChange(s)} className="rounded-[4px] border border-line px-2 py-0.5 font-mono text-[12px] text-text-2 hover:border-line-strong">
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * §4.5 "Create vault": secret → 24 words → check 3 words → password for this device → open_vault → add margin.
 * The secret lives only in memory here and in IndexedDB encrypted; it never leaves the browser.
 */
export function CreateVault({ owner, onOpened }: { owner: string; onOpened: () => void }) {
  const [step, setStep] = useState<Step>("intro");
  const secret = useRef<Uint8Array | null>(null);
  const [words, setWords] = useState<string[]>([]);
  const [revealed, setRevealed] = useState(false);
  const [wrote, setWrote] = useState(false);
  const [positions, setPositions] = useState<[number, number, number]>([1, 2, 3]);
  const [check, setCheck] = useState(["", "", ""]);
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const pk = useRef<Uint8Array | null>(null);

  useEffect(
    () => () => {
      wipe(secret.current ?? undefined);
      secret.current = null;
    },
    [],
  );

  const go = (s: Step) => {
    setError(null);
    setStep(s);
  };

  const start = () => {
    secret.current = newSecret();
    setWords(secretToWords(secret.current));
    setPositions(pickCheckPositions());
    setCheck(["", "", ""]);
    go("words");
  };

  const verifyCheck = () => {
    const ok = positions.every((p, i) => words[p - 1] === check[i]);
    if (!ok) return setError("Those words don't match your backup. Check the order and try again.");
    go("password");
  };

  const protect = async () => {
    if (pw.length < 8) return setError("Use a password of at least 8 characters.");
    if (pw !== pw2) return setError("The two passwords don't match.");
    if (!secret.current) return go("intro");
    setBusy(true);
    try {
      const vault = await vaultAddress(owner);
      const blob = await encryptSecret(secret.current, pw, { wallet: owner, vault });
      await keyStore.save(blob);
      pk.current = deriveKey(secret.current, addressBytes(vault), 0n).pk;
      setPw("");
      setPw2("");
      go("open");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not protect the key. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const open = async () => {
    if (!pk.current) return go("password");
    setBusy(true);
    try {
      await vaultChain.open(owner, pk.current);
      wipe(secret.current ?? undefined);
      secret.current = null;
      setWords([]);
      go("margin");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The transaction did not go through.");
    } finally {
      setBusy(false);
    }
  };

  const deposit = async () => {
    const v = Number(amount);
    if (!(v > 0)) return setError("Enter an amount of SOL.");
    setBusy(true);
    try {
      await vaultChain.deposit(owner, solToLamports(v.toFixed(9)));
      onOpened();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The deposit did not go through.");
    } finally {
      setBusy(false);
    }
  };

  const body = "text-[15px] leading-relaxed text-text-2";
  return (
    <section className="flex flex-col gap-6 rounded-[6px] border border-line bg-panel p-5 sm:p-7" aria-labelledby="vault-step">
      <Steps step={step} />
      <h2 id="vault-step" className="text-[22px] font-light tracking-[-0.01em] text-text">
        {TITLES[step]}
      </h2>

      {step === "intro" && (
        <>
          <p className={body}>Your margin lives here. Only your vault key can send it anywhere else.</p>
          <p className="text-[13.5px] leading-relaxed text-text-3">
            The key is made in this browser and shown once as 24 words. Thyris never sees it. Trading still uses your usual wallet.
          </p>
          <button type="button" onClick={start} className="btn-primary h-12 self-start text-[15px]">
            Create your vault
          </button>
        </>
      )}

      {step === "words" && (
        <>
          <p className={body}>Write down these 24 words. They are the only way to withdraw without a 14-day wait. We never see them.</p>
          <div className="relative">
            <WordsGrid words={words} hidden={!revealed} />
            {!revealed && (
              <button type="button" onClick={() => setRevealed(true)} className="btn-quiet absolute left-1/2 top-1/2 h-10 -translate-x-1/2 -translate-y-1/2 bg-panel text-[14px]">
                Show words
              </button>
            )}
          </div>
          <p className="text-[13px] leading-relaxed text-text-3">Write them on paper, in order. Don&apos;t take a screenshot or paste them anywhere online.</p>
          <label className="flex cursor-pointer items-center gap-2.5 text-[14px] text-text-2">
            <input type="checkbox" checked={wrote} onChange={(e) => setWrote(e.target.checked)} className="h-4 w-4 accent-[#c4e4e1]" />I wrote down all 24 words in order.
          </label>
          <button type="button" disabled={!revealed || !wrote} onClick={() => go("check")} className="btn-primary h-12 self-start text-[15px] disabled:opacity-50">
            Continue
          </button>
        </>
      )}

      {step === "check" && (
        <>
          <p className={body}>
            Enter words {positions[0]}, {positions[1]} and {positions[2]}.
          </p>
          <div className="grid gap-4 sm:grid-cols-3">
            {positions.map((p, i) => (
              <WordInput key={p} pos={p} value={check[i]!} onChange={(v) => setCheck((c) => c.map((x, j) => (j === i ? v : x)))} />
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={verifyCheck} disabled={check.some((c) => !c)} className="btn-primary h-12 text-[15px] disabled:opacity-50">
              Check backup
            </button>
            <button type="button" onClick={() => go("words")} className="btn-quiet h-12 text-[15px]">
              Show the words again
            </button>
          </div>
        </>
      )}

      {step === "password" && (
        <>
          <p className={body}>Set a password to keep the key encrypted in this browser.</p>
          <div className="grid gap-4 sm:max-w-[420px]">
            <label className="text-[13px] text-text-3">
              Password
              <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} className="mt-1 h-11 w-full rounded-[4px] border border-line bg-bg-raise px-3 text-[15px] text-text focus:border-line-strong focus:outline-none" />
            </label>
            <label className="text-[13px] text-text-3">
              Repeat password
              <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} className="mt-1 h-11 w-full rounded-[4px] border border-line bg-bg-raise px-3 text-[15px] text-text focus:border-line-strong focus:outline-none" />
            </label>
          </div>
          <p className="text-[13px] leading-relaxed text-text-3">The password unlocks the key on this device only. On a new device you enter the 24 words instead.</p>
          <button type="button" onClick={() => void protect()} disabled={busy} className="btn-primary h-12 self-start text-[15px] disabled:opacity-60">
            {busy ? "Encrypting…" : "Protect this device"}
          </button>
        </>
      )}

      {step === "open" && (
        <>
          <p className={body}>One transaction from your wallet creates the vault and registers the public part of your key. It costs a small rent deposit, returned when the vault closes.</p>
          <button type="button" onClick={() => void open()} disabled={busy} className="btn-primary h-12 self-start text-[15px] disabled:opacity-60">
            {busy ? "Confirm in your wallet…" : "Open vault"}
          </button>
        </>
      )}

      {step === "margin" && (
        <>
          <p className={body}>Send SOL from your wallet to your vault.</p>
          <div className="flex h-12 items-center rounded-[4px] border border-line bg-bg-raise px-3 sm:max-w-[320px]">
            <input
              aria-label="Amount in SOL"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(",", ".").replace(/[^0-9.]/g, ""))}
              placeholder="0"
              className="num w-full bg-transparent font-mono text-[18px] text-text focus:outline-none"
            />
            <span className="text-[13px] text-text-3">SOL</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void deposit()} disabled={busy} className="btn-primary h-12 text-[15px] disabled:opacity-60">
              {busy ? "Confirm in your wallet…" : "Add margin"}
            </button>
            <button type="button" onClick={onOpened} className="btn-quiet h-12 text-[15px]">
              Later
            </button>
          </div>
        </>
      )}

      {error && (
        <p role="alert" className="text-[14px] text-short">
          {error}
        </p>
      )}
    </section>
  );
}
