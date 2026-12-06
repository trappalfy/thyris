"use client";

import { initials } from "@thyris/core";
import { useState } from "react";

/** Token image through our own proxy (§10). Falls back to initials when missing, hidden or broken. */
export function TokenIcon({ src, symbol, size = 32 }: { src: string | null; symbol: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  const style = { width: size, height: size };
  if (!src || broken)
    return (
      <span
        style={style}
        className="inline-flex shrink-0 items-center justify-center rounded-full border border-line-strong bg-panel-2 font-mono text-[10px] text-text-2"
        aria-hidden="true"
      >
        {initials(symbol)}
      </span>
    );
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      onError={() => setBroken(true)}
      style={style}
      className="shrink-0 rounded-full bg-panel-2 object-cover"
    />
  );
}
