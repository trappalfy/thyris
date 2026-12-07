"use client";

import { lamportsToSol, priceX18ToSolPerToken, type PaperOrder, type PaperTrade } from "@thyris/core";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { pct, toneOf } from "@/lib/numbers";
import type { PositionView } from "@/lib/positions";
import { useSession } from "@/lib/session";
import { ButtonLink } from "@/ui/Button";
import { CancelOrderButton, CancelTriggerButton, CloseButton, TpSlButton, TpSlCell, TpSlEditor, type Which } from "./actions";
import { Empty, MarketCell, UnitPrice, usePriceHead } from "./bits";
import { signedSol, solText, tokensText, tradeLabel, usdText, useImageOf, when } from "./data";

/**
 * Each list renders a table (`.tp-wide`) and stacked rows (`.tp-narrow`); a container query on `.tp`
 * shows one of them, so the same list works under the chart, full width on the portfolio page and on phones.
 */

// ---------------------------------------------------------------- positions

function PnlStack({ v }: { v: PositionView }) {
  const { solUsd } = useSession();
  const usd = usdText(v.pnlSol, solUsd, true);
  if (v.pnlSol === null) return <span className="tp-dim">-</span>;
  return (
    <span className={toneOf(v.pnlSol)}>
      <span className="tp-l1">{signedSol(v.pnlSol)} SOL</span>
      <span className="tp-l2 tp-l2-tone">
        {usd ?? "-"}
        <span className="tp-pct">{pct(v.pnlFrac, 1)}</span>
      </span>
    </span>
  );
}

function PositionsTable({ views, onEdit }: { views: PositionView[]; onEdit: (id: string) => void }) {
  const image = useImageOf();
  const head = usePriceHead();
  return (
    <table className="t-table tp-table tp-table-act" aria-label="Open positions">
      <thead>
        <tr>
          <th scope="col">Market</th>
          <th scope="col">Size</th>
          <th scope="col" className="tp-sep">
            {head("Entry")}
          </th>
          <th scope="col" className="tp-sep">
            {head("Mark")}
          </th>
          <th scope="col" className="tp-comb">
            {head("Entry / Mark")}
          </th>
          <th scope="col">PnL</th>
          <th scope="col" className="tp-sep">
            Margin
          </th>
          <th scope="col" className="tp-sep">
            {head("Liq. price")}
          </th>
          <th scope="col" className="tp-comb">
            Margin / Liq.
          </th>
          <th scope="col">TP / SL</th>
          <th scope="col">
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {views.map((v) => (
          <tr key={v.pos.id}>
            <td>
              <MarketCell mint={v.pos.mint} symbol={v.pos.symbol} image={image(v.pos.mint)} side={v.pos.side} leverage={v.pos.leverage} />
            </td>
            <td>
              <span className="tp-l1">{v.valueSol !== null ? `${solText(v.valueSol)} SOL` : "-"}</span>
              <span className="tp-l2" title={`${v.sizeTokens.toLocaleString("en-US")} ${v.pos.symbol}`}>
                {tokensText(v.sizeTokens)} {v.pos.symbol}
              </span>
            </td>
            <td className="tp-sep">
              <UnitPrice sol={v.entrySol} />
            </td>
            <td className="tp-sep">
              <UnitPrice sol={v.markSol} />
            </td>
            <td className="tp-comb">
              <span className="tp-l1">
                <UnitPrice sol={v.entrySol} />
              </span>
              <span className="tp-l2">
                <UnitPrice sol={v.markSol} />
              </span>
            </td>
            <td>
              <PnlStack v={v} />
            </td>
            <td className="tp-sep">{solText(v.collateralSol)} SOL</td>
            <td className="tp-sep">
              <UnitPrice sol={v.liqSol} className="tp-liq" />
            </td>
            <td className="tp-comb">
              <span className="tp-l1">{solText(v.collateralSol)} SOL</span>
              <span className="tp-l2">
                <UnitPrice sol={v.liqSol} className="tp-liq" />
              </span>
            </td>
            <td>
              <TpSlCell v={v} onEdit={() => onEdit(v.pos.id)} />
            </td>
            <td>
              <CloseButton v={v} tight />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PositionRow({ v, onEdit }: { v: PositionView; onEdit: (id: string) => void }) {
  const image = useImageOf();
  const { unit } = useSession();
  const sfx = unit === "sol";
  return (
    <>
      <div className="tp-card-head">
        <MarketCell mint={v.pos.mint} symbol={v.pos.symbol} image={image(v.pos.mint)} side={v.pos.side} leverage={v.pos.leverage} />
        <div className="tp-card-num">
          <PnlStack v={v} />
        </div>
      </div>
      <dl className="tp-kv">
        <div>
          <dt>Size</dt>
          <dd>{v.valueSol !== null ? `${solText(v.valueSol)} SOL` : "-"}</dd>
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
          <dt>TP / SL</dt>
          <dd>
            {v.tpSol === null && v.slSol === null ? (
              <span className="tp-none">None</span>
            ) : (
              <>
                <span className="tp-kv-l">
                  <b>TP</b>
                  <UnitPrice sol={v.tpSol} />
                </span>
                <span className="tp-kv-l">
                  <b>SL</b>
                  <UnitPrice sol={v.slSol} />
                </span>
              </>
            )}
          </dd>
        </div>
      </dl>
      <div className="tp-card-act">
        <TpSlButton v={v} onEdit={() => onEdit(v.pos.id)} />
        <CloseButton v={v} />
      </div>
    </>
  );
}

export function PositionsList({ views }: { views: PositionView[] }) {
  const onPortfolio = usePathname()?.startsWith("/app/portfolio") ?? false;
  // one editor for the list, outside the table, so it does not inherit table-cell styles;
  // it follows the live position and closes on its own when the position is gone
  const [editing, setEditing] = useState<string | null>(null);
  const edited = editing ? views.find((v) => v.pos.id === editing) : undefined;
  if (!views.length)
    return (
      <Empty text="No open positions. Pick a market and a side to open one.">
        {onPortfolio && (
          <ButtonLink variant="quiet" size="sm" href="/app/markets">
            See markets
          </ButtonLink>
        )}
      </Empty>
    );
  return (
    <>
      <div className="tp-wide">
        <PositionsTable views={views} onEdit={setEditing} />
      </div>
      <ul className="tp-narrow tp-list" aria-label="Open positions">
        {views.map((v) => (
          <li key={v.pos.id} className="tp-card">
            <PositionRow v={v} onEdit={setEditing} />
          </li>
        ))}
      </ul>
      {edited && <TpSlEditor key={edited.pos.id} v={edited} onClose={() => setEditing(null)} />}
    </>
  );
}

// ---------------------------------------------------------------- open orders and triggers

export interface Trigger {
  v: PositionView;
  which: Which;
}

/** TP and SL levels set on open positions, listed with the orders. */
export function triggersOf(views: PositionView[]): Trigger[] {
  return views.flatMap((v) => [...(v.tpSol !== null ? [{ v, which: "tp" as const }] : []), ...(v.slSol !== null ? [{ v, which: "sl" as const }] : [])]);
}

interface OrderLine {
  key: string;
  mint: string;
  symbol: string;
  side: "long" | "short";
  leverage: number | undefined;
  type: string;
  /** null: fills at the pool's average price */
  priceSol: number | null;
  marginSol: number | null;
  placed: number | null;
  action: ReactNode;
  tightAction: ReactNode;
}

function useOrderLines(orders: PaperOrder[], triggers: Trigger[]): OrderLine[] {
  const { known } = useSession();
  const lines: OrderLine[] = orders.map((o) => {
    const decimals = known.get(o.mint)?.decimals ?? 6;
    const priceSol = o.kind === "limit" && o.priceX18 && o.priceX18 !== "0" ? priceX18ToSolPerToken(BigInt(o.priceX18), decimals) : null;
    const reducePct = o.kind === "decrease" && o.fractionE9 ? ` ${Math.round(Number(o.fractionE9) / 1e7)}%` : "";
    const type = o.kind === "limit" ? "Limit" : o.kind === "market" ? "Market" : o.kind === "close" ? "Close" : `Reduce${reducePct}`;
    const filling = <span className="tp-filling">Filling…</span>;
    return {
      key: o.id,
      mint: o.mint,
      symbol: o.symbol,
      side: o.side,
      leverage: o.kind === "limit" || o.kind === "market" ? o.leverage : undefined,
      type,
      priceSol,
      marginSol: o.collateral !== "0" ? lamportsToSol(BigInt(o.collateral)) : null,
      placed: o.createdAt,
      action: o.kind === "limit" ? <CancelOrderButton o={o} /> : filling,
      tightAction: o.kind === "limit" ? <CancelOrderButton o={o} tight /> : filling,
    };
  });
  for (const t of triggers) {
    lines.push({
      key: `${t.v.pos.id}-${t.which}`,
      mint: t.v.pos.mint,
      symbol: t.v.pos.symbol,
      side: t.v.pos.side,
      leverage: t.v.pos.leverage,
      type: t.which === "tp" ? "Take profit" : "Stop loss",
      priceSol: t.which === "tp" ? t.v.tpSol : t.v.slSol,
      marginSol: t.v.collateralSol,
      placed: null,
      action: <CancelTriggerButton v={t.v} which={t.which} />,
      tightAction: <CancelTriggerButton v={t.v} which={t.which} tight />,
    });
  }
  return lines;
}

export function OrdersList({ orders, triggers }: { orders: PaperOrder[]; triggers: Trigger[] }) {
  const image = useImageOf();
  const head = usePriceHead();
  const { unit } = useSession();
  const lines = useOrderLines(orders, triggers);
  if (!lines.length) return <Empty text="No open orders. Limit orders and TP/SL levels wait here until they fill." />;
  const price = (l: OrderLine, withUnit = false) => (l.priceSol === null ? <span className="tp-dim">Average</span> : <UnitPrice sol={l.priceSol} withUnit={withUnit} />);
  return (
    <>
      <div className="tp-wide">
        <table className="t-table tp-table tp-table-act" aria-label="Open orders">
          <thead>
            <tr>
              <th scope="col">Market</th>
              <th scope="col" className="tp-tl">
                Type
              </th>
              <th scope="col">{head("Price")}</th>
              <th scope="col">Margin</th>
              <th scope="col">Placed</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.key}>
                <td>
                  <MarketCell mint={l.mint} symbol={l.symbol} image={image(l.mint)} side={l.side} leverage={l.leverage} />
                </td>
                <td className="tp-tl tp-text">{l.type}</td>
                <td>{price(l)}</td>
                <td>{l.marginSol !== null ? `${solText(l.marginSol)} SOL` : "-"}</td>
                <td className="tp-dim">{l.placed ? when(l.placed) : "-"}</td>
                <td>{l.tightAction}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="tp-narrow tp-list" aria-label="Open orders">
        {lines.map((l) => (
          <li key={l.key} className="tp-card">
            <div className="tp-card-head">
              <MarketCell mint={l.mint} symbol={l.symbol} image={image(l.mint)} side={l.side} leverage={l.leverage} />
              <div className="tp-card-act tp-card-act-top">{l.action}</div>
            </div>
            <p className="tp-line">
              <span className="tp-text">{l.type}</span>
              <span className="tp-dot" aria-hidden="true">
                ·
              </span>
              {price(l, unit === "sol")}
              {l.marginSol !== null && (
                <>
                  <span className="tp-dot" aria-hidden="true">
                    ·
                  </span>
                  {solText(l.marginSol)} SOL
                </>
              )}
              {l.placed && (
                <>
                  <span className="tp-dot" aria-hidden="true">
                    ·
                  </span>
                  <span className="tp-dim">{when(l.placed)}</span>
                </>
              )}
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---------------------------------------------------------------- trades

const eventTone = (t: PaperTrade) => (t.action === "liquidation" || t.reason === "Liquidated" ? "down" : "");

export function TradesList({ trades }: { trades: PaperTrade[] }) {
  const image = useImageOf();
  const head = usePriceHead();
  const { unit } = useSession();
  if (!trades.length) return <Empty text="No trades yet. Your fills and closes are listed here." />;
  return (
    <>
      <div className="tp-wide">
        <table className="t-table tp-table" aria-label="Trade history">
          <thead>
            <tr>
              <th scope="col">Market</th>
              <th scope="col" className="tp-tl">
                Event
              </th>
              <th scope="col">{head("Price")}</th>
              <th scope="col">Size</th>
              <th scope="col">PnL</th>
              <th scope="col">Fees · SOL</th>
              <th scope="col">Time</th>
            </tr>
          </thead>
          <tbody>
            {trades.map((t) => (
              <tr key={t.id}>
                <td>
                  <MarketCell mint={t.mint} symbol={t.symbol} image={image(t.mint)} side={t.side} />
                </td>
                <td className={`tp-tl tp-text ${eventTone(t)}`}>{tradeLabel(t)}</td>
                <td>
                  <UnitPrice sol={t.priceSol} />
                </td>
                <td title={`${t.sizeTokens.toLocaleString("en-US")} ${t.symbol}`}>{tokensText(t.sizeTokens)}</td>
                <td className={toneOf(t.pnlSol)}>{t.pnlSol === null ? "-" : `${signedSol(t.pnlSol)} SOL`}</td>
                <td className="tp-dim">{solText(t.feesSol, 5)}</td>
                <td className="tp-dim">{when(t.at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="tp-narrow tp-list" aria-label="Trade history">
        {trades.map((t) => (
          <li key={t.id} className="tp-card tp-card-trade">
            <div className="tp-card-head">
              <MarketCell mint={t.mint} symbol={t.symbol} image={image(t.mint)} side={t.side} />
              <div className="tp-card-num">
                <span className={`tp-l1 ${toneOf(t.pnlSol)}`}>{t.pnlSol === null ? "-" : `${signedSol(t.pnlSol)} SOL`}</span>
                <span className="tp-l2">
                  <UnitPrice sol={t.priceSol} withUnit={unit === "sol"} />
                </span>
              </div>
            </div>
            <p className="tp-line">
              <span className={`tp-text ${eventTone(t)}`}>{tradeLabel(t)}</span>
              <span className="tp-dot" aria-hidden="true">
                ·
              </span>
              <span className="tp-dim">{when(t.at)}</span>
              <span className="tp-dot" aria-hidden="true">
                ·
              </span>
              <span className="tp-dim">Fees {solText(t.feesSol, 5)} SOL</span>
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}
