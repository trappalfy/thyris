"use client";

import { lamportsToSol } from "@thyris/core";
import Link from "next/link";
import { useState } from "react";
import { pct, toneOf } from "@/lib/numbers";
import type { PositionView } from "@/lib/positions";
import { useSession } from "@/lib/session";
import { Button } from "@/ui/Button";
import { CloseButton, TpSlButton } from "./actions";
import { SideTag, UnitPrice } from "./bits";
import { signedSol, solText, tokensText, usdText, useAccountFigures, usePositionViews, when } from "./data";

// ---------------------------------------------------------------- your position

function PositionItem({ v }: { v: PositionView }) {
  const { solUsd, unit } = useSession();
  const usd = usdText(v.pnlSol, solUsd, true);
  const sfx = unit === "sol";
  return (
    <li className="tpc-item">
      <div className="tpc-top">
        <SideTag side={v.pos.side} leverage={v.pos.leverage} />
        <span className="tpc-when">Opened {when(v.pos.openedAt)}</span>
      </div>
      <div className={`tpc-pnl ${toneOf(v.pnlSol)}`}>
        <span className="t-label">PnL</span>
        <span className="tpc-big">{v.pnlSol === null ? "-" : `${signedSol(v.pnlSol)} SOL`}</span>
        {v.pnlSol !== null && (
          <span className="tpc-sub">
            {usd ?? "-"}
            <span className="tp-pct">{pct(v.pnlFrac, 1)}</span>
          </span>
        )}
      </div>
      <dl className="t-rows tpc-rows">
        <div>
          <dt>Size</dt>
          <dd>
            {v.valueSol !== null ? `${solText(v.valueSol)} SOL` : "-"}
            <span className="tpc-aux">
              {tokensText(v.sizeTokens)} {v.pos.symbol}
            </span>
          </dd>
        </div>
        <div>
          <dt>Entry</dt>
          <dd>
            <UnitPrice sol={v.entrySol} withUnit={sfx} />
          </dd>
        </div>
        <div>
          <dt>Mark</dt>
          <dd>
            <UnitPrice sol={v.markSol} withUnit={sfx} />
          </dd>
        </div>
        <div>
          <dt>Margin</dt>
          <dd>{solText(v.collateralSol)} SOL</dd>
        </div>
        <div>
          <dt>Liq. price</dt>
          <dd>
            <UnitPrice sol={v.liqSol} withUnit={sfx} className="tp-liq" />
          </dd>
        </div>
        <div>
          <dt>Take profit</dt>
          <dd>{v.tpSol !== null ? <UnitPrice sol={v.tpSol} withUnit={sfx} /> : <span className="tp-none">None</span>}</dd>
        </div>
        <div>
          <dt>Stop loss</dt>
          <dd>{v.slSol !== null ? <UnitPrice sol={v.slSol} withUnit={sfx} /> : <span className="tp-none">None</span>}</dd>
        </div>
      </dl>
      <div className="tpc-act">
        <TpSlButton v={v} />
        <CloseButton v={v} />
      </div>
    </li>
  );
}

/** "Your position" in the market being viewed (brief §8.1), under the ticket. Nothing when there is none. */
export function PositionCard({ mint, symbol }: { mint: string; symbol: string }) {
  const views = usePositionViews().filter((v) => v.pos.mint === mint);
  if (!views.length) return null;
  return (
    <section aria-label={`Your ${symbol} position`} className="tpc">
      <div className="t-panel-head">
        <h2 className="t-label">Your position</h2>
        <span className="tpc-sym">{symbol}</span>
      </div>
      <ul className="tpc-list">
        {views.map((v) => (
          <PositionItem key={v.pos.id} v={v} />
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- account

/** "Test funds", or a chip to the vault in Real SOL. */
export function AccountTag() {
  const { mode, vault } = useSession();
  if (mode === "test")
    return (
      <span className="ta-tag" data-tone="warn">
        Test funds
      </span>
    );
  return (
    <Link href="/app/vault" className="ta-tag">
      {vault ? `Vault · epoch ${vault.epoch.toString()}` : "No vault yet"}
    </Link>
  );
}

/**
 * Reset test balance. Resetting clears positions, orders and trade history, so when there is
 * something to lose it asks once, inline.
 */
export function ResetTest() {
  const { mode, paper, resetPaper, notify } = useSession();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (mode !== "test") return null;
  const hasHistory = Boolean(paper && (paper.positions.length || paper.orders.some((o) => o.state === "pending") || paper.trades.length));
  const run = async () => {
    setBusy(true);
    try {
      await resetPaper();
      setAsking(false);
    } catch {
      notify("Reset did not go through. Try again.", "error");
    } finally {
      setBusy(false);
    }
  };
  if (!asking)
    return (
      <button type="button" className="t-link ta-reset" disabled={busy} onClick={() => (hasHistory ? setAsking(true) : void run())}>
        {busy ? "Resetting…" : "Reset test balance"}
      </button>
    );
  return (
    <div className="ta-confirm" role="group" aria-label="Reset test balance">
      <p>This removes your test positions and orders, clears the trade history and restores the starting balance.</p>
      <div className="ta-confirm-act">
        <Button variant="quiet" size="sm" disabled={busy} onClick={() => void run()}>
          {busy ? "Resetting…" : "Reset"}
        </Button>
        <button type="button" className="t-link" onClick={() => setAsking(false)} disabled={busy}>
          Keep it
        </button>
      </div>
    </div>
  );
}

function Row({ k, lamports }: { k: string; lamports: bigint | undefined }) {
  const { solUsd } = useSession();
  const s = lamports === undefined ? null : lamportsToSol(lamports);
  const usd = usdText(s, solUsd);
  return (
    <div>
      <dt>{k}</dt>
      <dd>
        {s === null ? "-" : `${solText(s)} SOL`}
        {usd && <span className="ta-usd">{usd}</span>}
      </dd>
    </div>
  );
}

/** Account card (brief §8.3): equity, available, margin used, and which money this is. */
export function AccountCard() {
  const { mode } = useSession();
  const views = usePositionViews();
  const f = useAccountFigures(views);
  return (
    <section aria-label="Account" className="ta">
      <div className="t-panel-head">
        <h2 className="t-label">Account</h2>
        <AccountTag />
      </div>
      <dl className="t-rows ta-rows">
        <Row k="Equity" lamports={f?.equity} />
        <Row k="Available" lamports={f?.available} />
        <Row k="Margin used" lamports={f?.marginUsed} />
      </dl>
      {mode === "test" && (
        <div className="ta-foot">
          <ResetTest />
        </div>
      )}
    </section>
  );
}
