"use client";

import { formatSol, fromE9, lamportsToSol, type MarketDetail, type Side } from "@thyris/core";
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import { pct, sol } from "@/lib/numbers";
import type { Unit } from "@/lib/session";
import { Button, ButtonLink } from "@/ui/Button";
import { Price } from "@/ui/Num";
import { SLIPPAGES, useTicket } from "./useTicket";

/** A token price (SOL per token at the source) in the terminal's display unit. */
function TokenPrice({ sol, unit, solUsd, roll = false, withUnit = true }: { sol: number | null; unit: Unit; solUsd: number; roll?: boolean; withUnit?: boolean }) {
  if (unit === "usd" && solUsd > 0) return <Price value={sol === null ? null : sol * solUsd} prefix="$" roll={roll} />;
  return <Price value={sol} suffix={withUnit ? " SOL" : ""} roll={roll} />;
}

/** SOL amounts: 5.00, 1.2346, 0.00225, 0.000012 */
const solText = (lamports: bigint) => {
  const v = lamportsToSol(lamports);
  return `${v === 0 || Math.abs(v) >= 0.01 ? sol(v, 4) : formatSol(v, 6)} SOL`;
};
const usdText = (lamports: bigint, solUsd: number) =>
  solUsd > 0 ? `$${(lamportsToSol(lamports) * solUsd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null;

function PriceField({
  id,
  label,
  value,
  onChange,
  unit,
  sub,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  unit: Unit;
  sub?: ReactNode;
}) {
  return (
    <div className="otk-pf">
      <label htmlFor={id} className="t-label">
        {label}
      </label>
      <div className="t-field">
        <input id={id} inputMode="decimal" autoComplete="off" spellCheck={false} placeholder="0" value={value} onChange={(e) => onChange(e.target.value)} />
        <span className="unit">{unit === "usd" ? "USD" : "SOL"}</span>
      </div>
      {sub && <div className="otk-sub num">{sub}</div>}
    </div>
  );
}

function Row({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <div>
      <dt title={title}>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The order ticket (BRIEF §8.2, REDO §4.3). Logic lives in useTicket; this file is the markup. */
export function Ticket({ m, side, setSide, onSubmitted }: { m: MarketDetail; side: Side; setSide: (s: Side) => void; onSubmitted?: () => void }) {
  const t = useTicket({ m, side, setSide, onSubmitted });
  const uid = useId();
  const [slipOpen, setSlipOpen] = useState(false);
  const { unit, solUsd } = t;
  const px = (sol: number | null) => <TokenPrice sol={sol} unit={unit} solUsd={solUsd} />;

  // ---------------------------------------------------------------- margin field helpers
  const altText =
    t.collateral > 0n ? (t.marginUnit === "sol" ? (solUsd > 0 ? `≈ ${usdText(t.collateral, solUsd)}` : null) : `≈ ${solText(t.collateral)}`) : null;
  const levFill = t.lMax > 1 ? ((t.leverage - 1) / (t.lMax - 1)) * 100 : 0;
  const fromEntry = (level: number | null) => (level && t.execSol ? pct((level - t.execSol) / t.execSol, 1) : null);

  // ---------------------------------------------------------------- main button
  const opposite: Side = side === "long" ? "short" : "long";
  const label = t.reduceOnly ? `Reduce ${t.reduceTarget?.side ?? opposite}` : `Open ${side} · ${t.leverage}x`;
  const main = (() => {
    const p = { variant: "bezel" as const, size: "lg" as const, className: "otk-go" };
    if (t.notReady)
      return (
        <Button {...p} disabled aria-live="polite">
          {t.notReady.label}
        </Button>
      );
    switch (t.btn.kind) {
      case "connect":
        return (
          <Button variant="ring" size="lg" className="otk-go" onClick={t.openWallet}>
            Connect wallet
          </Button>
        );
      case "createVault":
        return (
          <ButtonLink {...p} href="/app/vault">
            Create your vault
          </ButtonLink>
        );
      case "addMargin":
        return (
          <ButtonLink {...p} href="/app/vault">
            Add margin
          </ButtonLink>
        );
      case "waiting":
        return (
          <Button {...p} disabled aria-live="polite">
            Waiting for fill…
            {t.waitSeconds !== null && (
              <span className="num" aria-hidden="true">
                {t.waitSeconds}s
              </span>
            )}
          </Button>
        );
      case "enterSize":
        return (
          <Button {...p} disabled>
            Enter a size
          </Button>
        );
      case "blocked":
        return (
          <Button {...p} disabled>
            {label}
          </Button>
        );
      case "submit":
        return (
          <Button {...p} onClick={t.press} disabled={t.busy}>
            {t.busy ? (t.test ? "Sending…" : "Confirm in your wallet…") : label}
          </Button>
        );
    }
  })();

  const message = (() => {
    if (t.error)
      return (
        <p role="alert" className="t-note otk-msg" data-tone="error">
          {t.error}
        </p>
      );
    if (t.notReady?.reason)
      return (
        <p className="t-note otk-msg">
          {t.notReady.reason}
          {t.notReady.retry && (
            <button type="button" className="t-link" onClick={t.notReady.retry}>
              Try again
            </button>
          )}
          {t.notReady.useTest && (
            <button type="button" className="t-link" onClick={t.notReady.useTest}>
              Use test funds
            </button>
          )}
        </p>
      );
    if (!t.notReady && t.btn.kind === "blocked")
      return (
        <p className="t-note otk-msg" data-tone="warn">
          {t.btn.reason}
        </p>
      );
    return null;
  })();

  const q = t.quote && !t.reduceOnly ? t.quote : null;

  return (
    <section className="otk" aria-label={`Order ticket, ${t.symbol}`}>
      {/* side, with the expected entry for each */}
      <div role="radiogroup" aria-label="Side" className="t-seg otk-side">
        {(["long", "short"] as const).map((s) => (
          <button key={s} type="button" role="radio" aria-checked={side === s} data-side={s} onClick={() => setSide(s)} title={s === "long" ? "Long (L)" : "Short (S)"}>
            <span>{s === "long" ? "Long" : "Short"}</span>
            <span className="otk-px">
              <TokenPrice sol={t.sidePrice[s]} unit={unit} solUsd={solUsd} withUnit={false} roll />
            </span>
          </button>
        ))}
      </div>

      {/* margin */}
      <div className="otk-sec">
        <div className="otk-head">
          <label htmlFor={`${uid}-margin`} className="t-label">
            Margin
          </label>
          <span className="otk-avail" id={`${uid}-avail`} title={t.hasAccount && t.available > 0n ? (usdText(t.available, solUsd) ?? undefined) : undefined}>
            <span className="t-label">Available</span>
            <span className="num">{t.hasAccount ? solText(t.available) : "-"}</span>
          </span>
        </div>
        <div className="t-field otk-amt">
          <input
            id={`${uid}-margin`}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder="0.00"
            value={t.input}
            onChange={(e) => t.setInput(e.target.value)}
            aria-describedby={`${uid}-avail`}
          />
          {altText && <span className="otk-alt num">{altText}</span>}
          <button
            type="button"
            className="otk-unit"
            disabled={t.marginUnit === "sol" && !t.usdOk}
            onClick={() => t.setMarginUnit(t.marginUnit === "sol" ? "usd" : "sol")}
            aria-label={`Margin in ${t.marginUnit === "sol" ? "SOL" : "USD"}. Switch to ${t.marginUnit === "sol" ? "USD" : "SOL"}`}
            title={`Switch to ${t.marginUnit === "sol" ? "USD" : "SOL"}`}
          >
            {t.marginUnit === "sol" ? "SOL" : "USD"}
          </button>
        </div>
        <div className="t-chips otk-pcts">
          {([10, 25, 50, "max"] as const).map((p) => (
            <button key={p} type="button" className="t-chip" disabled={t.available === 0n} onClick={() => t.setPct(p)}>
              {p === "max" ? "Max" : `${p}%`}
            </button>
          ))}
        </div>
      </div>

      {/* leverage */}
      <div className="otk-sec">
        <div className="otk-head">
          <label htmlFor={`${uid}-lev`} className="t-label">
            Leverage
          </label>
          <span className="num otk-levval">{t.lMax > 0 ? `${t.leverage}x` : "-"}</span>
        </div>
        <div role="radiogroup" aria-label="Leverage" className="t-chips otk-lev">
          {t.levChips.map((x) => (
            <button key={x} type="button" role="radio" className="t-chip" aria-checked={x === t.leverage} disabled={t.lMax === 0} onClick={() => t.setLeverage(x)}>
              {x}x
            </button>
          ))}
        </div>
        <input
          id={`${uid}-lev`}
          type="range"
          className="t-range otk-range"
          min={1}
          max={Math.max(1, t.lMax)}
          step={1}
          value={t.leverage}
          disabled={t.lMax <= 1}
          aria-valuetext={`${t.leverage}x`}
          style={{ "--fill": `${levFill}%` } as CSSProperties}
          onChange={(e) => t.setLeverage(Number(e.target.value))}
        />
      </div>

      {/* order type and slippage */}
      <div className="otk-sec otk-type">
        <div role="radiogroup" aria-label="Order type" className="t-seg">
          {(["market", "limit"] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={t.kind === k} onClick={() => t.setKind(k)}>
              {k === "market" ? "Market" : "Limit"}
            </button>
          ))}
        </div>
        {t.kind === "market" && (
          <button type="button" className="otk-slipbtn" aria-expanded={slipOpen} aria-controls={`${uid}-slip`} onClick={() => setSlipOpen((v) => !v)}>
            Slippage <span className="num">{t.slip}%</span>
          </button>
        )}
      </div>
      {t.kind === "market" && slipOpen && (
        <div id={`${uid}-slip`} className="otk-slip">
          <div className="t-chips" role="group" aria-label="Slippage">
            {SLIPPAGES.map((s) => (
              <button key={s} type="button" className="t-chip" aria-pressed={t.slip === s && !t.slipOwn} onClick={() => t.pickSlip(s)}>
                {s}%
              </button>
            ))}
            <div className="t-field otk-own" data-invalid={t.slipOwnInvalid ? "" : undefined}>
              <input aria-label="Custom slippage, percent" inputMode="decimal" autoComplete="off" placeholder="Custom" value={t.slipOwn} onChange={(e) => t.setSlipOwn(e.target.value)} />
              <span className="unit">%</span>
            </div>
          </div>
          <p className="otk-hint">If the fill price moves past this, the order is cancelled and nothing is charged.</p>
        </div>
      )}
      {t.kind === "limit" && (
        <div className="otk-sec">
          <PriceField
            id={`${uid}-limit`}
            label={side === "long" ? "Buy at or below" : "Sell at or above"}
            value={t.limitIn}
            onChange={t.setLimitIn}
            unit={unit}
            sub={t.refSol ? <>Now {px(t.refSol)}</> : undefined}
          />
        </div>
      )}

      {/* TP/SL and reduce only */}
      <div className="otk-sec otk-checks">
        <label className="t-check">
          <input type="checkbox" checked={t.tpsl} onChange={(e) => t.setTpsl(e.target.checked)} />
          TP/SL
        </label>
        <label className="t-check">
          <input type="checkbox" checked={t.reduceOnly} onChange={(e) => t.setReduceOnly(e.target.checked)} />
          Reduce only
        </label>
      </div>
      {t.tpsl && !t.reduceOnly && (
        <div className="otk-pair">
          <PriceField id={`${uid}-tp`} label="Take profit" value={t.tpIn} onChange={t.setTpIn} unit={unit} sub={fromEntry(t.tpSol) ?? undefined} />
          <PriceField id={`${uid}-sl`} label="Stop loss" value={t.slIn} onChange={t.setSlIn} unit={unit} sub={fromEntry(t.slSol) ?? undefined} />
        </div>
      )}

      {/* summary */}
      <dl className="t-rows otk-sum">
        {t.reduceOnly && t.reduceTarget && t.reduceFractionE9 !== null && (
          <Row label="Closes">
            {(fromE9(t.reduceFractionE9) * 100).toFixed(1)}% of your {t.reduceTarget.side}
          </Row>
        )}
        <Row label="Order value">
          {t.notional > 0n ? solText(t.notional) : "-"}
          {t.notional > 0n && usdText(t.notional, solUsd) && <span className="otk-dim">{usdText(t.notional, solUsd)}</span>}
        </Row>
        <Row label="Margin">{t.collateral > 0n ? solText(t.collateral) : "-"}</Row>
        <Row label="Est. liq. price" title="Where the position would be liquidated, before borrow fees">
          {px(t.liqSol)}
          {t.liqDistance !== null && <span className="down">{pct(t.liqDistance)}</span>}
        </Row>
        <Row label="Price impact">
          {q ? `${(fromE9(q.impactRateE9) * 100).toFixed(3)}%` : "-"}
          {q && q.open.impactFee > 0n && <span className="otk-dim">{solText(q.open.impactFee)}</span>}
        </Row>
        <Row label="Fee">
          {`${(t.feeRate * 100).toFixed(3)}%`}
          {q && <span className="otk-dim">{solText(q.open.openFee)}</span>}
        </Row>
        <Row label="Borrow">
          {q ? `${(fromE9(q.borrowRateHE9) * 100).toFixed(4)}%/h` : "-"}
          {q && q.borrowPerHour > 0n && <span className="otk-dim">{solText(q.borrowPerHour)}</span>}
        </Row>
        <Row label="Max profit" title={`Profit is capped at ${String(t.params.maxProfitMult)} times your margin`}>
          {t.maxProfit !== null ? solText(t.maxProfit) : "-"}
        </Row>
      </dl>

      {/* action */}
      {t.confirming && t.btn.kind === "submit" && !t.notReady ? (
        <div role="group" aria-label="Confirm your first Real SOL trade" className="t-note otk-confirm">
          <p className="otk-lead">This is your first trade with real SOL.</p>
          <p>
            The margin comes from your vault. A leveraged position can lose all of its margin. The order fills a few seconds after you sign, at the pool&apos;s average price
            within your slippage.
          </p>
          <div className="otk-confirm-act">
            <Button variant="quiet" size="sm" onClick={() => t.setConfirming(false)}>
              Back
            </Button>
            <Button variant="bezel" size="sm" disabled={t.busy} onClick={t.confirmFirst}>
              Place order
            </Button>
          </div>
        </div>
      ) : (
        main
      )}
      {message}
      <p className="t-label otk-fine">Settles in SOL · USD is an estimate</p>
    </section>
  );
}
