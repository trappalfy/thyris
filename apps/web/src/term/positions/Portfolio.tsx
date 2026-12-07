"use client";

import { lamportsToSol } from "@thyris/core";
import { toneOf } from "@/lib/numbers";
import { useSession } from "@/lib/session";
import { AccountTag, ResetTest } from "./cards";
import { signedSol, solText, usdText, useAccountFigures, usePositionViews } from "./data";
import { ModeSwitch } from "../shell/ModeSwitch";
import { PositionsTabs } from "./Tabs";

function Figure({ label, sol, signed = false }: { label: string; sol: number | null | undefined; signed?: boolean }) {
  const { solUsd } = useSession();
  const known = sol !== null && sol !== undefined;
  const usd = known ? usdText(sol, solUsd, signed) : null;
  return (
    <div className="pf-fig">
      <dt className="t-label">{label}</dt>
      <dd>
        <span className={`pf-big ${signed ? toneOf(sol) : ""}`}>
          {known ? (signed ? signedSol(sol) : solText(sol)) : "-"}
          {known && <span className="pf-unit">SOL</span>}
        </span>
        <span className="pf-usd">{usd ?? "\u00a0"}</span>
      </dd>
    </div>
  );
}

/** /app/portfolio: the account in figures, then every position, order and trade, full width. */
export function PortfolioView() {
  const { mode } = useSession();
  const views = usePositionViews();
  const f = useAccountFigures(views);
  const test = mode === "test";
  const sol = (x: bigint | undefined) => (x === undefined ? null : lamportsToSol(x));
  return (
    <div className="pf-wrap scroll-quiet">
      <div className="pf">
        {/* phones have no mode switch in the header; the account lives here */}
        <ModeSwitch className="pf-mode" />
        <header className="pf-head">
          <div>
            <p className="t-label">{test ? "Test funds" : "Real SOL"}</p>
            <h1 className="display pf-h1">Portfolio.</h1>
            <p className="pf-lede">{test ? "Prices are live, money isn't." : "Your margin sits in your vault on Solana."}</p>
          </div>
          <div className="pf-aside">{test ? <ResetTest /> : <AccountTag />}</div>
        </header>
        <dl className="pf-figs" aria-label="Account">
          <Figure label="Equity" sol={sol(f?.equity)} />
          <Figure label="Available" sol={sol(f?.available)} />
          <Figure label="Margin used" sol={sol(f?.marginUsed)} />
          <Figure label="Unrealised PnL" sol={f ? f.unrealisedSol : null} signed />
        </dl>
        <PositionsTabs className="pf-tabs" />
      </div>
    </div>
  );
}
