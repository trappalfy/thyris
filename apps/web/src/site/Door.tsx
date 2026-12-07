"use client";

import Image from "next/image";
import Link from "next/link";
import { useMemo } from "react";
import portal from "@/assets/portal-3200.jpg";
import { pct, toneOf } from "@/lib/numbers";
import { useSlotNow } from "@/lib/slot";
import { ButtonLink } from "@/ui/Button";
import { Price } from "@/ui/Num";
import { TokenIcon } from "@/ui/TokenIcon";
import { activeMarkets, byTab } from "./stats";
import { useHomeMarkets } from "./useHomeMarkets";

/** The closing "door" (§3.9): a slit of light, the leaf, and what is open behind it. */
export function Door() {
  const { items } = useHomeMarkets();
  const five = useMemo(() => (items ? byTab(activeMarkets(items), "trending").slice(0, 5) : []), [items]);
  const slot = useSlotNow(1000);
  return (
    <section className="door" aria-labelledby="door-title">
      <div className="door-slit" aria-hidden="true">
        <Image src={portal} alt="" sizes="(max-width: 767px) 900px, 1714px" className="door-img" />
      </div>
      <div className="door-leaf" aria-hidden="true" />
      <div className="door-copy">
        <h2 id="door-title" className="display">
          A small door
          <br />
          to every token
          <br />
          <em>that moves.</em>
        </h2>
        <ButtonLink variant="light" size="lg" href="/app">
          Open app
        </ButtonLink>
      </div>
      {five.length > 0 && (
        <div className="door-board">
          <div className="door-bh label">
            <span>
              <i />
              OPEN NOW
            </span>
            <span>PRICE · 24H</span>
          </div>
          {five.map((m) => (
            <Link key={m.mint} href={`/app/${m.mint}`} className="door-row">
              <TokenIcon mint={m.mint} image={m.image} size={26} />
              <span className="n">
                {m.symbol}
                <small className="num">{m.lMax}X</small>
              </span>
              <span className="p">
                <Price value={m.priceUsd} prefix="$" />
                <small className={`num ${toneOf(m.change24h)}`}>{pct(m.change24h)}</small>
              </span>
            </Link>
          ))}
          <Link href="/app/markets" className="ul door-more">
            See all markets
          </Link>
        </div>
      )}
      {slot > 0 && <p className="door-slot label num">SLOT {slot.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")}</p>}
    </section>
  );
}
