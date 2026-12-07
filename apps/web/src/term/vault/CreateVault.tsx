"use client";

import { solToLamports } from "@thyris/core";
import {
  deriveKey,
  encryptSecret,
  newSecret,
  pickCheckPositions,
  secretToWords,
  suggestWords,
  wipe,
} from "@thyris/pq";
import { keyStore } from "@thyris/pq/idb";
import { useEffect, useId, useRef, useState } from "react";
import { addressBytes, vaultAddress, vaultChain } from "@/lib/vault";
import { Button } from "@/ui/Button";
import { ErrorNote, Field, Plate, cleanAmount } from "./shared";

type Step = "intro" | "words" | "check" | "password" | "open" | "margin";
const ORDER: Step[] = ["intro", "words", "check", "password", "open", "margin"];
const STEP: Record<Step, { short: string; title: string }> = {
  intro: { short: "Create", title: "Create your vault" },
  words: { short: "Write down", title: "Your vault key" },
  check: { short: "Check", title: "Check your backup" },
  password: { short: "Protect", title: "Protect this device" },
  open: { short: "Open", title: "Open your vault" },
  margin: { short: "Add margin", title: "Add margin" },
};

function Steps({ step }: { step: Step }) {
  const at = ORDER.indexOf(step);
  return (
    <ol className="tv-steps" aria-label="Progress">
      {ORDER.map((s, i) => (
        <li
          key={s}
          data-state={i < at ? "done" : i === at ? "now" : "next"}
          aria-current={i === at ? "step" : undefined}
        >
          <span className="n">{String(i + 1).padStart(2, "0")}</span>
          <span className="s">{STEP[s].short}</span>
          <span className="sr-only">{i < at ? ", done" : i === at ? ", current" : ""}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The 24 words, numbered, read down each column. Until "Show words" the words are not in the page at
 * all: each place is a blank hairline.
 */
function Words({ words, shown }: { words: string[]; shown: boolean }) {
  return (
    <ol
      className="tv-words"
      aria-label={shown ? "Your 24 words" : undefined}
      aria-hidden={shown ? undefined : true}
    >
      {words.map((w, i) => (
        <li key={i}>
          <span className="i">{String(i + 1).padStart(2, "0")}</span>
          {shown ? <span className="w">{w}</span> : <span className="mask" />}
        </li>
      ))}
    </ol>
  );
}

function WordInput({ pos, value, onChange }: { pos: number; value: string; onChange: (v: string) => void }) {
  const id = useId();
  const sugg = value.length >= 2 ? suggestWords(value, 4).filter((w) => w !== value) : [];
  return (
    <div className="tv-f">
      <label htmlFor={id} className="t-label">
        Word {pos}
      </label>
      <div className="t-field">
        <input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value.trim().toLowerCase())}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>
      {sugg.length > 0 && (
        <div className="tv-sugg">
          {sugg.map((s) => (
            <button key={s} type="button" className="t-chip" onClick={() => onChange(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * §4.5 "Create vault": secret, 24 words, check 3 words, password for this device, open_vault, add margin.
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
  const head = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef<Step>(step);

  useEffect(
    () => () => {
      wipe(secret.current ?? undefined);
      secret.current = null;
    },
    [],
  );

  // keyboard and screen reader users land on the new step's title
  useEffect(() => {
    if (shownStep.current !== step) head.current?.focus();
    shownStep.current = step;
  }, [step]);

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

  const n = ORDER.indexOf(step) + 1;
  return (
    <section className="tv-card tv-create" aria-labelledby="tv-step-title">
      <Steps step={step} />
      <header className="tv-card-head">
        <span className="t-label tv-stepn">
          Step {n} of {ORDER.length}
        </span>
        <h2 id="tv-step-title" ref={head} tabIndex={-1} className="tv-h2 display">
          {STEP[step].title}
        </h2>
      </header>

      {step === "intro" && (
        <>
          <p className="tv-text">Your margin lives here. Only your vault key can send it anywhere else.</p>
          <p className="tv-small">
            The key is made in this browser and shown once as 24 words. Thyris never sees it. Trading still
            uses your usual wallet.
          </p>
          <div className="tv-actions">
            <Button variant="light" onClick={start}>
              Create your vault
            </Button>
          </div>
        </>
      )}

      {step === "words" && (
        <>
          <p className="tv-text">
            Write down these 24 words. They are the only way to withdraw without a 14-day wait. We never see
            them.
          </p>
          <Plate className="tv-words-plate">
            <div className="tv-plate-h t-label">
              <span>Vault key · 24 words</span>
              <span>BIP-39</span>
            </div>
            <div className="tv-words-wrap">
              <Words words={words} shown={revealed} />
              {!revealed && (
                <div className="tv-reveal">
                  <Button variant="quiet" size="sm" onClick={() => setRevealed(true)}>
                    Show words
                  </Button>
                </div>
              )}
            </div>
          </Plate>
          <p className="tv-small">
            Write them on paper, in order. Don&apos;t take a screenshot or paste them anywhere online.
          </p>
          <label className="t-check tv-check">
            <input type="checkbox" checked={wrote} onChange={(e) => setWrote(e.target.checked)} />I wrote down
            all 24 words in order.
          </label>
          <div className="tv-actions">
            <Button variant="light" disabled={!revealed || !wrote} onClick={() => go("check")}>
              Continue
            </Button>
          </div>
        </>
      )}

      {step === "check" && (
        <>
          <p className="tv-text">
            Enter words {positions[0]}, {positions[1]} and {positions[2]}.
          </p>
          <div className="tv-grid3">
            {positions.map((p, i) => (
              <WordInput
                key={p}
                pos={p}
                value={check[i]!}
                onChange={(v) => setCheck((c) => c.map((x, j) => (j === i ? v : x)))}
              />
            ))}
          </div>
          <div className="tv-actions">
            <Button variant="light" onClick={verifyCheck} disabled={check.some((c) => !c)}>
              Check backup
            </Button>
            <Button variant="quiet" onClick={() => go("words")}>
              Show the words again
            </Button>
          </div>
        </>
      )}

      {step === "password" && (
        <>
          <p className="tv-text">Set a password to keep the key encrypted in this browser.</p>
          <div className="tv-grid2">
            <Field
              label="Password"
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
          <p className="tv-small">
            The password unlocks the key on this device only. On a new device you enter the 24 words instead.
          </p>
          <div className="tv-actions">
            <Button variant="light" onClick={() => void protect()} disabled={busy}>
              {busy ? "Encrypting…" : "Protect this device"}
            </Button>
          </div>
        </>
      )}

      {step === "open" && (
        <>
          <p className="tv-text">
            One transaction from your wallet creates the vault and registers the public part of your key. It
            costs a small rent deposit, returned when the vault closes.
          </p>
          <div className="tv-actions">
            <Button variant="light" onClick={() => void open()} disabled={busy}>
              {busy ? "Confirm in your wallet…" : "Open vault"}
            </Button>
          </div>
        </>
      )}

      {step === "margin" && (
        <>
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
          <div className="tv-actions">
            <Button variant="light" onClick={() => void deposit()} disabled={busy}>
              {busy ? "Confirm in your wallet…" : "Add margin"}
            </Button>
            <Button variant="quiet" onClick={onOpened}>
              Later
            </Button>
          </div>
        </>
      )}

      {error && <ErrorNote>{error}</ErrorNote>}
    </section>
  );
}
