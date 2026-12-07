"use client";

import { quoteOpen, type MarketDetail, type ProtocolParams, type Side } from "@thyris/core";
import Image from "next/image";
import { useEffect, useMemo, useState } from "react";
import portal from "@/assets/portal-3200.jpg";
import { api } from "@/lib/api";
import { pct, sol } from "@/lib/numbers";
import { ButtonLink } from "@/ui/Button";
import { Price } from "@/ui/Num";
import { TokenIcon } from "@/ui/TokenIcon";

const LEVS = [2, 3, 5, 10];
const x18ToSol = (x: bigint, decimals: number) => (Number(x) * 10 ** decimals) / 1e27;

/**
 * The live demo ticket (§3.4): real prices and the same quote math the app uses (packages/core),
 * no wallet, nothing signed. "Open in app" carries the choices over.
 */
export function DemoTicket({ initial, params }: { initial: MarketDetail[]; params: ProtocolParams }) {
  const [details, setDetails] = useState(initial);
  const [mint, setMint] = useState(initial[0]?.mint ?? "");
  const [side, setSide] = useState<Side>("long");
  const [margin, setMargin] = useState("1.00");
  const [levPick, setLevPick] = useState(5);
  const d = details.find((x) => x.mint === mint) ?? details[0];

  // keep the selected market's oracle fresh
  useEffect(() => {
    if (!mint) return;
    let on = true;
    const t = setInterval(() => {
      api
        .market(mint)
        .then((x) => on && setDetails((prev) => prev.map((p) => (p.mint === x.mint ? x : p))))
        .catch(() => {});
    }, 10_000);
    return () => {
      on = false;
      clearInterval(t);
    };
  }, [mint]);

  const lMax = d?.lMax ?? 0;
  const levs = LEVS.filter((l) => l <= lMax);
  const lev = levs.includes(levPick) ? levPick : (levs[levs.length - 1] ?? 0);
  const marginSol = Number(margin);
  const validMargin = Number.isFinite(marginSol) && marginSol > 0;

  const q = useMemo(() => {
    if (!d?.oracle || !validMargin || !lev) return null;
    try {
      const collateral = BigInt(Math.round(marginSol * 1e9));
      const r = quoteOpen(
        { side, collateral, leverage: BigInt(lev) },
        {
          twapX18: BigInt(d.oracle.twapX18),
          spotX18: d.oracle.stale ? undefined : BigInt(d.oracle.spotX18),
          depthSafe: BigInt(d.oracle.depthSafe),
          oi: { longNotional: BigInt(d.oi.longNotional), shortNotional: BigInt(d.oi.shortNotional) },
        },
        { equity: 1_000_000_000_000n, locked: 0n, absNetExposure: 0n },
        params,
      );
      const entry = x18ToSol(r.fillX18, d.decimals);
      const liq = r.liqPriceX18 > 0n ? x18ToSol(r.liqPriceX18, d.decimals) : null;
      return {
        size: Number(r.open.notional) / 1e9,
        entry,
        liq,
        liqPct: liq !== null ? liq / entry - 1 : null,
        fee: Number(r.open.openFee + r.open.impactFee) / 1e9,
        maxProfit: marginSol * Number(params.maxProfitMult),
      };
    } catch {
      return null;
    }
  }, [d, side, marginSol, validMargin, lev, params]);

  const href = d ? `/app/${d.mint}?side=${side}&lev=${lev}&margin=${validMargin ? marginSol : 1}` : "/app";

  return (
    <div className="tk-wrap">
      {details.length > 1 && (
        <div className="tk-tabs" role="tablist" aria-label="Demo market">
          {details.map((x) => (
            <button key={x.mint} type="button" role="tab" aria-selected={x.mint === d?.mint} onClick={() => setMint(x.mint)} className="tk-tab">
              <TokenIcon mint={x.mint} image={x.image} size={18} />
              {x.symbol}
            </button>
          ))}
        </div>
      )}
      <div className="tk-stack">
        <div className="tk-layer tk-l3" aria-hidden="true">
          <Image src={portal} alt="" fill sizes="(max-width: 767px) 380px, 560px" className="tk-l3-img" />
        </div>
        <div className="tk-layer tk-l2" aria-hidden="true" />
        <div className="tk-card">
          <div className="tk-top">
            <div className="tk-coin">
              {d ? <TokenIcon mint={d.mint} image={d.image} size={34} /> : <span className="tk-av" />}
              <div>
                <b>{d?.symbol ?? "No market"}</b>
                <small>PUMPSWAP · UP TO {lMax || "-"}X</small>
              </div>
            </div>
            <div className="tk-px">
              {d ? <Price value={d.priceSol} suffix=" SOL" /> : "-"}
              <small>LIVE</small>
            </div>
          </div>

          <div className="tk-seg" role="radiogroup" aria-label="Side">
            {(["long", "short"] as const).map((s) => (
              <button key={s} type="button" role="radio" aria-checked={side === s} data-side={s} onClick={() => setSide(s)}>
                {s === "long" ? "Long" : "Short"}
              </button>
            ))}
          </div>

          <label className="tk-lbl" htmlFor="tk-margin">
            <span>YOU PUT IN</span>
            <span>MARGIN IN SOL</span>
          </label>
          <div className="tk-amt">
            <input
              id="tk-margin"
              inputMode="decimal"
              autoComplete="off"
              value={margin}
              onChange={(e) => setMargin(e.target.value.replace(/[^\d.]/g, "").slice(0, 8))}
              aria-invalid={!validMargin}
            />
            <span>SOL</span>
          </div>

          <div className="tk-lbl">
            <span>LEVERAGE</span>
            <span>{lev ? `${lev}X` : "-"}</span>
          </div>
          <div className="tk-lev" role="radiogroup" aria-label="Leverage">
            {LEVS.map((l) => (
              <button key={l} type="button" role="radio" aria-checked={l === lev} disabled={l > lMax} onClick={() => setLevPick(l)}>
                {l}x
              </button>
            ))}
          </div>

          <dl className="tk-sum">
            <div>
              <dt>Position size</dt>
              <dd className="num">{q ? `${sol(q.size)} SOL` : "-"}</dd>
            </div>
            <div>
              <dt>Entry price</dt>
              <dd>{q ? <Price value={q.entry} /> : "-"}</dd>
            </div>
            <div>
              <dt>Liquidation price</dt>
              <dd>
                {q && q.liq !== null ? (
                  <>
                    <Price value={q.liq} />
                    <i className="num">{pct(q.liqPct)}</i>
                  </>
                ) : (
                  "-"
                )}
              </dd>
            </div>
            <div>
              <dt>Fee</dt>
              <dd className="num">{q ? `${sol(q.fee)} SOL` : "-"}</dd>
            </div>
            <div>
              <dt>Max profit</dt>
              <dd className="num">{q ? `${sol(q.maxProfit)} SOL` : "-"}</dd>
            </div>
          </dl>

          <ButtonLink variant="bezel" size="lg" href={href} className="tk-go">
            Open in app
          </ButtonLink>
          <p className="tk-fine">LIVE PRICE · DEMO ONLY · NOTHING IS SIGNED HERE</p>
        </div>
      </div>
    </div>
  );
}
