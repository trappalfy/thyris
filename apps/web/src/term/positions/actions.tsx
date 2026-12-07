"use client";

import { solPerTokenToPriceX18, type PaperOrder } from "@thyris/core";
import { useId, useState } from "react";
import { toSolPerToken } from "@/lib/fmt";
import { pct, toneOf } from "@/lib/numbers";
import type { PositionView } from "@/lib/positions";
import { useSession } from "@/lib/session";
import { storedSlippageE9 } from "@/lib/trade";
import { Button } from "@/ui/Button";
import { Modal } from "@/ui/Modal";
import { UnitPrice } from "./bits";
import { failText, plainNumber, useClosing } from "./data";

/** `tight` is the compact height used inside table rows; stacked rows keep the 40 px touch size. */
const tightCls = (tight?: boolean) => (tight ? "tp-btn" : undefined);

export function CloseButton({ v, tight }: { v: PositionView; tight?: boolean }) {
  const { trade, refreshAccount, notify } = useSession();
  const closing = useClosing()(v.pos.id);
  const [busy, setBusy] = useState(false);
  const pending = closing || busy;
  return (
    <Button
      variant="quiet"
      size="sm"
      className={tightCls(tight)}
      disabled={pending || !trade}
      onClick={async () => {
        if (!trade) return;
        setBusy(true);
        try {
          await trade.close(v.pos, { refX18: v.markX18 ?? 0n, slippageE9: storedSlippageE9() });
          refreshAccount();
        } catch (e) {
          notify(failText(e, "The close did not go through. Try again."), "error");
        } finally {
          setBusy(false);
        }
      }}
    >
      {pending ? "Closing…" : "Close"}
      <span className="sr-only">
        {" "}
        {v.pos.symbol} {v.pos.side}
      </span>
    </Button>
  );
}

/** Cancel a limit order that has not filled yet. */
export function CancelOrderButton({ o, tight }: { o: PaperOrder; tight?: boolean }) {
  const { trade, refreshAccount, notify } = useSession();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="quiet"
      size="sm"
      className={tightCls(tight)}
      disabled={busy || !trade}
      onClick={async () => {
        if (!trade) return;
        setBusy(true);
        try {
          await trade.cancel(o);
          refreshAccount();
        } catch (e) {
          notify(failText(e, "Could not cancel. Try again."), "error");
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? "Cancelling…" : "Cancel"}
      <span className="sr-only"> {o.symbol} limit order</span>
    </Button>
  );
}

export type Which = "tp" | "sl";

/** Remove one trigger (take profit or stop loss) and keep the other. */
export function CancelTriggerButton({ v, which, tight }: { v: PositionView; which: Which; tight?: boolean }) {
  const { trade, refreshAccount, notify } = useSession();
  const [busy, setBusy] = useState(false);
  const name = which === "tp" ? "Take profit" : "Stop loss";
  return (
    <Button
      variant="quiet"
      size="sm"
      className={tightCls(tight)}
      disabled={busy || !trade}
      onClick={async () => {
        if (!trade) return;
        setBusy(true);
        try {
          const tp = which === "tp" || !v.pos.tp ? null : BigInt(v.pos.tp);
          const sl = which === "sl" || !v.pos.sl ? null : BigInt(v.pos.sl);
          await trade.setTpSl(v.pos, tp, sl);
          refreshAccount();
          notify(`${name} removed.`, "ok");
        } catch (e) {
          notify(failText(e, "Could not cancel. Try again."), "error");
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? "Cancelling…" : "Cancel"}
      <span className="sr-only">
        {" "}
        {v.pos.symbol} {name.toLowerCase()}
      </span>
    </Button>
  );
}

// ---------------------------------------------------------------- TP/SL

export function TpSlEditor({ v, onClose }: { v: PositionView; onClose: () => void }) {
  const { trade, unit, solUsd, refreshAccount, notify } = useSession();
  const uid = useId();
  const usd = unit === "usd";
  const show = (s: number | null) => (s ? plainNumber(usd ? s * solUsd : s) : "");
  const [tp, setTp] = useState(show(v.tpSol));
  const [sl, setSl] = useState(show(v.slSol));
  const [err, setErr] = useState<{ field: "tp" | "sl" | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const long = v.pos.side === "long";
  const ref = v.markSol ?? v.entrySol;
  const toSol = (s: string) => (s ? toSolPerToken(Number(s), unit, solUsd) : null);

  const save = async () => {
    const tpSol = toSol(tp);
    const slSol = toSol(sl);
    if (tp && tpSol === null) return setErr({ field: "tp", text: usd && !solUsd ? "The SOL price is still loading. Try again in a moment." : "Enter a price above zero." });
    if (sl && slSol === null) return setErr({ field: "sl", text: usd && !solUsd ? "The SOL price is still loading. Try again in a moment." : "Enter a price above zero." });
    if (tpSol && (long ? tpSol <= ref : tpSol >= ref)) return setErr({ field: "tp", text: `Take profit must be ${long ? "above" : "below"} the mark price.` });
    if (slSol && (long ? slSol >= ref : slSol <= ref)) return setErr({ field: "sl", text: `Stop loss must be ${long ? "below" : "above"} the mark price.` });
    if (!trade) return;
    setBusy(true);
    try {
      await trade.setTpSl(v.pos, tpSol ? solPerTokenToPriceX18(tpSol, v.pos.decimals) : null, slSol ? solPerTokenToPriceX18(slSol, v.pos.decimals) : null);
      refreshAccount();
      notify("TP/SL saved.", "ok");
      onClose();
    } catch (e) {
      setErr({ field: null, text: failText(e, "Could not save. Try again.") });
    } finally {
      setBusy(false);
    }
  };

  const field = (which: "tp" | "sl", label: string, val: string, set: (s: string) => void) => {
    const id = `${uid}-${which}`;
    const parsed = toSol(val);
    const away = parsed && ref ? parsed / ref - 1 : null;
    const hint = which === "tp" ? (long ? "Above the mark" : "Below the mark") : long ? "Below the mark" : "Above the mark";
    return (
      <div className="tp-fld">
        <label htmlFor={id} className="tp-flabel">
          {label}
        </label>
        <div className="t-field" data-invalid={err?.field === which ? "" : undefined}>
          <input
            id={id}
            inputMode="decimal"
            autoComplete="off"
            value={val}
            onChange={(e) => {
              set(e.target.value.replace(",", ".").replace(/[^0-9.]/g, ""));
              setErr(null);
            }}
            placeholder="None"
            aria-describedby={`${id}-hint`}
          />
          <span className="unit">{usd ? "USD" : "SOL"}</span>
        </div>
        <p id={`${id}-hint`} className="tp-fhint">
          {hint}
          {away !== null && (
            <>
              {" · "}
              <span className={`num ${toneOf(away)}`}>{pct(away, 1)}</span> from it
            </>
          )}
        </p>
      </div>
    );
  };

  return (
    <Modal open onClose={onClose} title={`TP/SL · ${v.pos.symbol} ${long ? "long" : "short"}`} width={400} sheet>
      <form
        className="tp-modal"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <dl className="tp-modal-ref">
          <div>
            <dt className="t-label">Mark</dt>
            <dd>
              <UnitPrice sol={ref} withUnit />
            </dd>
          </div>
          <div>
            <dt className="t-label">Entry</dt>
            <dd>
              <UnitPrice sol={v.entrySol} withUnit />
            </dd>
          </div>
          <div>
            <dt className="t-label">Liq. price</dt>
            <dd>
              <UnitPrice sol={v.liqSol} withUnit />
            </dd>
          </div>
        </dl>
        {field("tp", "Take profit", tp, setTp)}
        {field("sl", "Stop loss", sl, setSl)}
        {err && (
          <p role="alert" className="tp-ferr">
            {err.text}
          </p>
        )}
        <p className="tp-modal-note">Triggers use the pool&apos;s average price and close the whole position. Leave a field empty for none.</p>
        <Button variant="light" type="submit" className="tp-full" disabled={busy || !trade}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </form>
    </Modal>
  );
}

/** The TP/SL table cell: both levels, or "Add". The list renders the editor outside the table. */
export function TpSlCell({ v, onEdit }: { v: PositionView; onEdit: () => void }) {
  const has = v.tpSol !== null || v.slSol !== null;
  return (
    <button type="button" className="tp-trig" onClick={onEdit} aria-label={`Take profit and stop loss for ${v.pos.symbol}: edit`}>
      {has ? (
        <>
          <span>
            <b>TP</b>
            <UnitPrice sol={v.tpSol} />
          </span>
          <span>
            <b>SL</b>
            <UnitPrice sol={v.slSol} />
          </span>
        </>
      ) : (
        <span className="tp-trig-add">Add</span>
      )}
    </button>
  );
}

/** A quiet button that opens the editor. With `onEdit` the caller owns the editor, else it opens its own. */
export function TpSlButton({ v, tight, onEdit }: { v: PositionView; tight?: boolean; onEdit?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="quiet" size="sm" className={tightCls(tight)} onClick={() => (onEdit ? onEdit() : setOpen(true))}>
        TP/SL
        <span className="sr-only"> for {v.pos.symbol}</span>
      </Button>
      {open && <TpSlEditor v={v} onClose={() => setOpen(false)} />}
    </>
  );
}
