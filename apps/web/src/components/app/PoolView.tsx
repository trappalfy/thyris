"use client";

import { formatPct, formatSol, fromE9, lamportsToSol, utilizationE9 } from "@thyris/core";
import { env } from "@/lib/env";
import { useSession } from "./AppProvider";

function Metric({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-[6px] border border-line bg-panel px-4 py-3.5">
      <div className="text-[12.5px] text-text-3">{label}</div>
      <div className="num mt-1 font-mono text-[20px] text-text">{value}</div>
      {sub && <div className="num mt-0.5 font-mono text-[12px] text-text-3">{sub}</div>}
    </div>
  );
}

/** The pool (§8.6): size, utilization, return, OI by market, limits. LP flows wait for NEXT_PUBLIC_LP_OPEN. */
export function PoolView() {
  const { pool, params, solUsd } = useSession();
  const live = Boolean(pool?.live);
  const paper = pool?.paper;
  const pct = (e9: bigint) => `${(fromE9(e9) * 100).toFixed(0)}%`;
  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-6 px-3 py-6 sm:px-6">
      <header>
        <h1 className="text-[22px] font-light tracking-[-0.01em] text-text">The other side of every trade.</h1>
        <p className="mt-2 max-w-[620px] text-[14px] leading-relaxed text-text-2">
          Traders trade against one SOL pool. Liquidity providers earn most of the fees and carry the other side of the risk.
        </p>
      </header>

      <section aria-label="Pool" className="flex flex-col gap-3">
        {!live && (
          <p className="rounded-[6px] border border-line-strong bg-panel-2 px-4 py-3 text-[13.5px] leading-relaxed text-text-2">
            The pool opens at launch, seeded by the team. Its numbers appear here once it is on chain.
          </p>
        )}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Metric label="Pool size" value={live && pool ? `${formatSol(pool.tvlSol, 2)} SOL` : "-"} sub={live && pool && solUsd ? `$${(pool.tvlSol * solUsd).toLocaleString("en-US", { maximumFractionDigits: 0 })}` : undefined} />
          <Metric label="Utilization" value={live && pool ? formatPct(pool.utilization, 1, false) : "-"} />
          <Metric label="7d return" value={live && pool?.return7d != null ? formatPct(pool.return7d, 2) : "-"} />
        </div>
        {live && pool && pool.markets.length > 0 && (
          <div className="overflow-x-auto rounded-[6px] border border-line bg-panel">
            <table className="w-full text-[13px]">
              <thead className="border-b border-line">
                <tr className="text-[12px] text-text-3">
                  <th className="px-4 py-2.5 text-left font-normal">Market</th>
                  <th className="px-4 py-2.5 text-right font-normal">Long</th>
                  <th className="px-4 py-2.5 text-right font-normal">Short</th>
                  <th className="px-4 py-2.5 text-right font-normal">Cap per side</th>
                </tr>
              </thead>
              <tbody className="num font-mono">
                {pool.markets.map((m) => (
                  <tr key={m.mint} className="border-b border-line/60 last:border-0">
                    <td className="px-4 py-2.5 font-sans text-text">{m.symbol}</td>
                    <td className="px-4 py-2.5 text-right text-long">{formatSol(m.longSol, 2)}</td>
                    <td className="px-4 py-2.5 text-right text-short">{formatSol(m.shortSol, 2)}</td>
                    <td className="px-4 py-2.5 text-right text-text-2">{formatSol(m.capSol, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {env.lpOpen && live && (
          <div className="flex gap-2">
            <button type="button" disabled className="btn-primary h-11 opacity-60">
              Deposit
            </button>
            <button type="button" disabled className="btn-quiet h-11 opacity-60">
              Withdraw
            </button>
          </div>
        )}
      </section>

      <section aria-label="Limits" className="rounded-[6px] border border-line bg-panel px-4 py-4">
        <h2 className="text-[15px] text-text">Limits</h2>
        <dl className="mt-2 grid gap-x-8 sm:grid-cols-2">
          {[
            ["Open interest per side", `${pct(params.oiDepthFracE9)} of the token's pool depth, and ${pct(params.oiPoolFracE9)} of this pool`],
            ["Net exposure", `${pct(params.maxNetExposureE9)} of this pool across all markets`],
            ["Margin per position", `${formatSol(lamportsToSol(params.minCollateralLamports))} to ${formatSol(lamportsToSol(params.maxCollateralLamports))} SOL`],
            ["Profit per position", `Up to ${params.maxProfitMult}x its margin`],
            ["Fee to the pool", `${pct(params.feeToPoolE9)} of every fee`],
          ].map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-4 border-b border-line/60 py-2 text-[13.5px] last:border-0 sm:[&:nth-last-child(2)]:border-0">
              <dt className="text-text-3">{k}</dt>
              <dd className="text-right text-text-2">{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      {paper && (
        <section aria-label="Test funds pool" className="rounded-[6px] border border-warn/25 bg-panel px-4 py-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] text-text">Test funds pool</h2>
            <span className="rounded-[4px] border border-warn/40 px-2 py-0.5 text-[11.5px] text-warn">Test funds</span>
          </div>
          <p className="mt-1 text-[13px] text-text-3">The virtual pool behind test trades. Same rules, no real money.</p>
          <dl className="num mt-3 grid grid-cols-2 gap-2 font-mono text-[13.5px] sm:grid-cols-4">
            <div>
              <dt className="font-sans text-[12px] text-text-3">Size</dt>
              <dd className="text-text">{formatSol(lamportsToSol(BigInt(paper.equity)), 2)} SOL</dd>
            </div>
            <div>
              <dt className="font-sans text-[12px] text-text-3">Locked</dt>
              <dd className="text-text">{formatSol(lamportsToSol(BigInt(paper.locked)), 2)} SOL</dd>
            </div>
            <div>
              <dt className="font-sans text-[12px] text-text-3">Utilization</dt>
              <dd className="text-text">{(fromE9(utilizationE9(BigInt(paper.locked), BigInt(paper.equity))) * 100).toFixed(2)}%</dd>
            </div>
            <div>
              <dt className="font-sans text-[12px] text-text-3">Borrow</dt>
              <dd className="text-text">{(fromE9(BigInt(paper.borrowRateHE9)) * 100).toFixed(4)}%/h</dd>
            </div>
          </dl>
        </section>
      )}
    </div>
  );
}
