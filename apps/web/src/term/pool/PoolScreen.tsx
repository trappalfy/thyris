"use client";

import {
  formatSol,
  fromE9,
  lamportsToSol,
  utilizationE9,
  type PoolStats,
  type ProtocolParams,
} from "@thyris/core";
import { useEffect, useId, useState, type ReactNode } from "react";
import { env } from "@/lib/env";
import { pct, sol, usdCompact } from "@/lib/numbers";
import { useSession } from "@/lib/session";
import { Button } from "@/ui/Button";

/** True once `ms` have passed since mount: skeletons show for at most 600 ms (§4.6). */
function useAfter(ms: number): boolean {
  const [done, setDone] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDone(true), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return done;
}

const timeText = (unixSecs: number) =>
  new Date(unixSecs * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const N = ({ children }: { children: ReactNode }) => <span className="num">{children}</span>;
const pct0 = (f: number) => `${+(f * 100).toFixed(2)}%`;

function Stat({
  label,
  value,
  sub,
  loading,
  tone,
}: {
  label: string;
  value: string | null;
  sub?: string | null;
  loading: boolean;
  tone?: string;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {loading ? (
          <span className="tpool-skel skel" aria-hidden="true" />
        ) : value !== null ? (
          <span className={`num ${tone ?? ""}`}>{value}</span>
        ) : (
          <span className="num tpool-na" aria-label="Not available yet">
            -
          </span>
        )}
        <span className="sub num">{!loading && sub ? sub : null}</span>
      </dd>
    </div>
  );
}

/** Limits the program enforces: from GET /pool when it answers, else the protocol params. */
function Limits({ pool, params }: { pool: PoolStats | null; params: ProtocolParams }) {
  const l = pool?.limits;
  const oiDepth = l?.oiDepthFrac ?? fromE9(params.oiDepthFracE9);
  const oiPool = l?.oiPoolFrac ?? fromE9(params.oiPoolFracE9);
  const net = l?.maxNetExposure ?? fromE9(params.maxNetExposureE9);
  const maxMargin = l?.maxCollateralSol ?? lamportsToSol(params.maxCollateralLamports);
  const rows: [string, ReactNode][] = [
    [
      "Open interest per side",
      <>
        <N>{pct0(oiDepth)}</N> of the token&apos;s pool depth, and <N>{pct0(oiPool)}</N> of this pool
      </>,
    ],
    [
      "Net exposure",
      <>
        <N>{pct0(net)}</N> of this pool across all markets
      </>,
    ],
    [
      "Margin per position",
      <>
        <N>{formatSol(lamportsToSol(params.minCollateralLamports))}</N> to <N>{formatSol(maxMargin)}</N> SOL
      </>,
    ],
    [
      "Profit per position",
      <>
        Up to <N>{params.maxProfitMult.toString()}x</N> its margin
      </>,
    ],
    [
      "Fee to open or close",
      <>
        <N>{+(Number(params.feeBpsX10) / 1000).toFixed(4)}%</N> of the position size
      </>,
    ],
    ["Share of fees to the pool", <N>{pct0(fromE9(params.feeToPoolE9))}</N>],
  ];
  return (
    <section className="tpool-sec" aria-labelledby="tpool-limits">
      <header className="tpool-sec-h">
        <h2 id="tpool-limits">Limits</h2>
        <span className="t-label">Protocol parameters</span>
      </header>
      <dl className="tpool-rows">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The virtual pool behind Test funds: same rules, no real money. */
function TestPool({ paper }: { paper: NonNullable<PoolStats["paper"]> }) {
  const equity = BigInt(paper.equity);
  const locked = BigInt(paper.locked);
  const cells: [string, string][] = [
    ["Size", `${formatSol(lamportsToSol(equity), 2)} SOL`],
    ["Locked", `${formatSol(lamportsToSol(locked), 2)} SOL`],
    ["Utilization", `${(fromE9(utilizationE9(locked, equity)) * 100).toFixed(2)}%`],
    ["Borrow", `${(fromE9(BigInt(paper.borrowRateHE9)) * 100).toFixed(4)}%/h`],
  ];
  return (
    <section className="tpool-sec" aria-labelledby="tpool-test">
      <header className="tpool-sec-h">
        <h2 id="tpool-test">Test funds pool</h2>
        <span className="tpool-tag">Test funds</span>
      </header>
      <p className="tpool-small">The virtual pool behind test trades. Same rules, no real money.</p>
      <dl className="tpool-test">
        {cells.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="num">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/**
 * LP deposit and withdraw, shown only with NEXT_PUBLIC_LP_OPEN. There is no LP transaction helper in
 * src/lib yet (lp_deposit needs the LP token account and every market with open interest as remaining
 * accounts), so the action stays disabled.
 */
function Liquidity({ live }: { live: boolean }) {
  const [side, setSide] = useState<"deposit" | "withdraw">("deposit");
  const [amount, setAmount] = useState("");
  const id = useId();
  return (
    <section className="tpool-sec tpool-lp" aria-labelledby="tpool-lp">
      <header className="tpool-sec-h">
        <h2 id="tpool-lp">Provide liquidity</h2>
        <span className="t-label">LP shares</span>
      </header>
      <div className="t-seg tpool-lp-seg" role="radiogroup" aria-label="Deposit or withdraw">
        <button
          type="button"
          role="radio"
          aria-checked={side === "deposit"}
          onClick={() => setSide("deposit")}
        >
          Deposit
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={side === "withdraw"}
          onClick={() => setSide("withdraw")}
        >
          Withdraw
        </button>
      </div>
      <div className="tpool-f">
        <label htmlFor={id} className="t-label">
          {side === "deposit" ? "Amount" : "Shares"}
        </label>
        <div className="t-field">
          <input
            id={id}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(",", ".").replace(/[^0-9.]/g, ""))}
          />
          <span className="unit">{side === "deposit" ? "SOL" : "LP"}</span>
        </div>
      </div>
      <p className="tpool-small">
        {live
          ? "Deposits and withdrawals from this page are not available yet."
          : "The pool is not live yet. Deposits open here once it is."}
      </p>
      <div>
        <Button variant="quiet" disabled>
          {side === "deposit" ? "Deposit" : "Withdraw"}
        </Button>
      </div>
    </section>
  );
}

/** The pool (§8.6): size, utilization, return, fees, LP share value, OI by market, limits. */
export function PoolScreen() {
  const { pool, params, solUsd } = useSession();
  const live = Boolean(pool?.live);
  const waited = useAfter(600);
  const loading = pool === null && !waited;
  const p = live ? pool : null;

  return (
    <div className="tpool-scroll scroll-quiet">
      <div className="tpool-page">
        <header className="tpool-head">
          <div>
            <span className="t-label">Pool · SOL</span>
            <h1 className="tpool-h1 display">
              The other side <em>of every trade.</em>
            </h1>
          </div>
          <p className="tpool-lead">
            Every trade is against one SOL pool. Liquidity providers earn trading and borrow fees and take the
            other side of traders&apos; profit and loss.
          </p>
        </header>

        <section className="tpool-sec" aria-labelledby="tpool-figures">
          <header className="tpool-sec-h">
            <h2 id="tpool-figures">Figures</h2>
            <span className="t-label">
              {pool
                ? `${live ? "On chain" : "Not live"} · as of ${timeText(pool.updatedAt)}`
                : loading
                  ? ""
                  : "Not loaded"}
            </span>
          </header>
          {!live && !loading && (
            <p className="t-note tpool-note" role="status">
              {pool
                ? "The pool is not live yet. These figures come from the chain once it is."
                : "Pool figures are not available right now."}
            </p>
          )}
          <dl className="tpool-stats">
            <Stat
              label="Pool size"
              loading={loading}
              value={p ? `${sol(p.tvlSol)} SOL` : null}
              sub={p && solUsd ? usdCompact(p.tvlSol * solUsd) : null}
            />
            <Stat
              label="Utilization"
              loading={loading}
              value={p ? pct(p.utilization, 1, false) : null}
              sub={p ? `${sol(p.lockedSol)} SOL in use` : null}
            />
            <Stat
              label="7d return"
              loading={loading}
              value={p && p.return7d !== null ? pct(p.return7d, 2) : null}
              tone={p && p.return7d ? (p.return7d > 0 ? "up" : "down") : undefined}
              sub={p && p.return7d === null ? "Needs a week of history" : null}
            />
            <Stat
              label="Fees, last 7 days"
              loading={loading}
              value={p && p.fees7dSol !== null ? `${sol(p.fees7dSol)} SOL` : null}
            />
            <Stat
              label="LP share value"
              loading={loading}
              value={p && p.lpShareValueSol !== null ? `${sol(p.lpShareValueSol, 4)} SOL` : null}
            />
          </dl>
        </section>

        <section className="tpool-sec" aria-labelledby="tpool-oi">
          <header className="tpool-sec-h">
            <h2 id="tpool-oi">Open interest by market</h2>
            <span className="t-label">SOL</span>
          </header>
          {p && p.markets.length > 0 ? (
            <div className="tpool-table scroll-quiet">
              <table className="t-table">
                <thead>
                  <tr>
                    <th scope="col">Market</th>
                    <th scope="col">Long</th>
                    <th scope="col">Short</th>
                    <th scope="col">Cap per side</th>
                  </tr>
                </thead>
                <tbody>
                  {p.markets.map((m) => (
                    <tr key={m.mint}>
                      <td className="tpool-sym">{m.symbol}</td>
                      <td className="up">{formatSol(m.longSol, 2)}</td>
                      <td className="down">{formatSol(m.shortSol, 2)}</td>
                      <td>{formatSol(m.capSol, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="t-empty tpool-empty">
              {live
                ? "No open positions right now."
                : "Open interest by market shows here once the pool is live."}
            </p>
          )}
        </section>

        <div className="tpool-two">
          <Limits pool={pool} params={params} />
          {pool?.paper ? <TestPool paper={pool.paper} /> : <div />}
        </div>

        {env.lpOpen && <Liquidity live={live} />}
      </div>
    </div>
  );
}
