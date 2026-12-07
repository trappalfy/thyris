"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { useSession } from "@/lib/session";
import { Button } from "@/ui/Button";
import { Price } from "@/ui/Num";
import { TokenIcon } from "@/ui/TokenIcon";

/** A token price in the unit the trader picked (USD or SOL), zeros in subscript. */
export function UnitPrice({ sol, withUnit = false, className }: { sol: number | null | undefined; withUnit?: boolean; className?: string }) {
  const { unit, solUsd } = useSession();
  const usd = unit === "usd";
  const value = sol === null || sol === undefined ? null : usd ? (solUsd ? sol * solUsd : null) : sol;
  return <Price value={value} prefix={usd ? "$" : ""} suffix={!usd && withUnit ? " SOL" : ""} className={className} />;
}

/** Column label for a price: the unit is named once in the head when prices show in SOL. */
export function usePriceHead(): (label: string) => string {
  const { unit } = useSession();
  return (label: string) => (unit === "sol" ? `${label} · SOL` : label);
}

export function SideTag({ side, leverage }: { side: "long" | "short"; leverage?: number | undefined }) {
  return (
    <span className="t-side" data-side={side}>
      {side === "long" ? "Long" : "Short"}
      {leverage ? ` ${leverage}x` : ""}
    </span>
  );
}

/** Coin icon, symbol (links to its market) and side. */
export function MarketCell({
  mint,
  symbol,
  image,
  side,
  leverage,
}: {
  mint: string;
  symbol: string;
  image: string | null;
  side: "long" | "short";
  leverage?: number | undefined;
}) {
  return (
    <Link href={`/app/${mint}`} className="tp-mkt">
      <TokenIcon mint={mint} image={image} size={22} />
      <span className="tp-mkt-t">
        <span className="tp-sym">{symbol}</span>
        <SideTag side={side} leverage={leverage} />
      </span>
    </Link>
  );
}

export function Empty({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="tp-empty">
      <p>{text}</p>
      {children}
    </div>
  );
}

/** At most 600 ms of skeleton (§4.6), then a calm line of text. Never an endless shimmer. */
export function Loading({ text }: { text: string }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), 600);
    return () => clearTimeout(t);
  }, []);
  if (!late)
    return (
      <div className="tp-skel" aria-hidden="true">
        <span className="skel" />
        <span className="skel" />
        <span className="skel" />
      </div>
    );
  return (
    <p className="tp-empty" role="status">
      {text}
    </p>
  );
}

/** A load that failed: the reason in plain words and a way forward. */
export function Retry({ text, onRetry }: { text: string; onRetry: () => void }) {
  const [trying, setTrying] = useState(false);
  useEffect(() => {
    if (!trying) return;
    const t = setTimeout(() => setTrying(false), 1500);
    return () => clearTimeout(t);
  }, [trying]);
  return (
    <div className="tp-state">
      <div className="t-note" data-tone="warn" role="status">
        <p>{text}</p>
        <div className="act">
          <Button
            variant="quiet"
            size="sm"
            disabled={trying}
            onClick={() => {
              setTrying(true);
              onRetry();
            }}
          >
            {trying ? "Trying…" : "Try again"}
          </Button>
        </div>
      </div>
    </div>
  );
}
