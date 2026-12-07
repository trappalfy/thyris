"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { REAL_AVAILABLE, useSession } from "@/lib/session";
import { vaultChain, type VaultState } from "@/lib/vault";
import { useWallet } from "@/lib/wallet";
import { Button, ButtonLink } from "@/ui/Button";
import { CreateVault } from "./CreateVault";
import { VaultDashboard } from "./VaultDashboard";
import { Honest, useAfter } from "./shared";

/** The onboarding lines of §11, in order: the sequence a new vault goes through. */
const ONBOARDING: [string, string][] = [
  ["Create your vault", "Your margin lives here. Only your vault key can send it anywhere else."],
  [
    "Your vault key",
    "Write down these 24 words. They are the only way to withdraw without a 14-day wait. We never see them.",
  ],
  ["Check your backup", "Enter three of the words to confirm you have them."],
  ["Protect this device", "Set a password to keep the key encrypted in this browser."],
  ["Add margin", "Send SOL from your wallet to your vault."],
];

function Page({ title, lead, children }: { title: ReactNode; lead?: ReactNode; children: ReactNode }) {
  return (
    <div className="tv-scroll scroll-quiet">
      <div className="tv-page">
        <header className="tv-head">
          <span className="t-label">Vault · Real SOL</span>
          <h1 className="tv-h1 display">{title}</h1>
          {lead}
        </header>
        {children}
      </div>
    </div>
  );
}

/** Real SOL is not on yet: what the vault is, and that Test funds need none. */
function BeforeLaunch() {
  return (
    <Page
      title={
        <>
          Your vault <em>opens at launch.</em>
        </>
      }
      lead={
        <>
          <p className="tv-lead">
            Your margin lives in a vault on Solana. You trade with your usual wallet, but money can only leave
            the vault with a Winternitz signature, a hash-based scheme that quantum computers are not known to
            break.
          </p>
          <p className="tv-lead">
            Each signature is used once. After every withdrawal the vault moves to a fresh key.
          </p>
        </>
      }
    >
      <section className="tv-card tv-launch" aria-label="Until launch">
        <p className="tv-text">
          The vault opens with Real SOL at launch. Test funds need no vault: live prices, no real money.
        </p>
        <div className="tv-actions">
          <ButtonLink variant="light" href="/app">
            Trade with test funds
          </ButtonLink>
          <ButtonLink variant="quiet" href="/docs/vault">
            How the vault works
          </ButtonLink>
        </div>
      </section>

      <section className="tv-sec" aria-labelledby="tv-steps-title">
        <header className="tv-sec-h">
          <h2 id="tv-steps-title" className="tv-h3">
            Opening a vault
          </h2>
          <span className="t-label">Five steps</span>
        </header>
        <ol className="tv-seq">
          {ONBOARDING.map(([t, body], i) => (
            <li key={t}>
              <span className="n">{String(i + 1).padStart(2, "0")}</span>
              <div>
                <h3>{t}</h3>
                <p>{body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <Honest />

      <p className="tv-small">
        Lost your vault key? Start recovery from your wallet. After 14 days the funds unlock to that wallet,
        unless someone with the vault key cancels it.
      </p>
    </Page>
  );
}

function Connect() {
  const { setWalletOpen } = useSession();
  return (
    <Page
      title="Your vault."
      lead={
        <p className="tv-lead">
          Connect the wallet you trade with. The vault belongs to that wallet; only your vault key can send
          money anywhere else.
        </p>
      }
    >
      <div className="tv-actions">
        <Button variant="ring" onClick={() => setWalletOpen(true)}>
          Connect wallet
        </Button>
        <ButtonLink variant="quiet" href="/docs/vault">
          How the vault works
        </ButtonLink>
      </div>
      <Honest />
    </Page>
  );
}

/** Reads the wallet's current vault from the chain: none yet means the create flow, else the dashboard. */
function ForWallet({ owner }: { owner: string }) {
  const { mode, refreshAccount } = useSession();
  const [state, setState] = useState<{ v: VaultState | null } | { error: string } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const load = useCallback(() => {
    vaultChain
      .fetch(owner)
      .then((v) => setState({ v }))
      .catch((e: Error) => setState({ error: e.message || "Your vault did not load." }))
      .finally(() => setRetrying(false));
  }, [owner]);
  useEffect(() => {
    setState(null);
    load();
  }, [load]);
  // the header's balance chip follows the vault in Real SOL mode
  const refresh = useCallback(() => {
    load();
    if (mode === "real") refreshAccount();
  }, [load, mode, refreshAccount]);
  const slow = useAfter(600);

  const lead = (
    <p className="tv-lead">Your margin lives here. Only your vault key can send it anywhere else.</p>
  );

  if (!state)
    return (
      <Page title="Your vault." lead={lead}>
        {slow ? (
          <p className="tv-small" role="status">
            Reading your vault from the chain…
          </p>
        ) : (
          <div className="tv-load skel" aria-hidden="true" />
        )}
      </Page>
    );
  if ("error" in state)
    return (
      <Page title="Your vault." lead={lead}>
        <div className="t-note" data-tone="error" role="alert">
          <p>Your vault did not load. {state.error}</p>
          <div className="act">
            <Button
              variant="quiet"
              size="sm"
              disabled={retrying}
              onClick={() => {
                setRetrying(true);
                load();
              }}
            >
              Try again
            </Button>
          </div>
        </div>
      </Page>
    );
  if (!state.v)
    return (
      <Page
        title="Your vault."
        lead={
          <p className="tv-lead">
            Trading uses your usual wallet. Taking margin out of the vault needs a second key, made in this
            browser.
          </p>
        }
      >
        <CreateVault owner={owner} onOpened={refresh} />
        <Honest />
      </Page>
    );
  return (
    <Page title="Your vault." lead={lead}>
      <VaultDashboard v={state.v} owner={owner} refresh={refresh} />
      <Honest />
    </Page>
  );
}

/** The vault screen (§8.4): create and back up, add margin, withdraw with the vault key, key history, recovery. */
export function VaultScreen() {
  const { account } = useWallet();
  if (!REAL_AVAILABLE) return <BeforeLaunch />;
  if (!account) return <Connect />;
  return <ForWallet key={account.address} owner={account.address} />;
}
