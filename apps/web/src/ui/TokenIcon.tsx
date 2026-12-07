"use client";

import { useState } from "react";

/** FNV-1a over the mint string: stable, cheap, good enough to spread colours. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * The fallback badge (§4.4): concentric rings in two colours taken from the mint, so the same token
 * always gets the same badge. Muted to sit inside the palette. Never initials.
 */
export function RingBadge({ mint, size }: { mint: string; size: number }) {
  const h = hash(mint);
  const hueA = h % 360;
  const hueB = (hueA + 90 + ((h >>> 9) % 150)) % 360;
  const a = `hsl(${hueA} ${28 + ((h >>> 3) % 20)}% ${58 + ((h >>> 5) % 16)}%)`;
  const b = `hsl(${hueB} ${22 + ((h >>> 7) % 18)}% ${30 + ((h >>> 11) % 14)}%)`;
  const rings = 3 + ((h >>> 13) % 3);
  const step = 16 / rings;
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="shrink-0 rounded-full">
      <circle cx="16" cy="16" r="16" fill={b} />
      {Array.from({ length: rings }, (_, i) => (
        <circle key={i} cx="16" cy="16" r={16 - i * step - step / 2} fill="none" stroke={i % 2 ? b : a} strokeWidth={step * (i === 0 ? 0.55 : 0.8)} opacity={i % 2 ? 1 : 0.9 - i * 0.08} />
      ))}
      <circle cx="16" cy="16" r="15.5" fill="none" stroke="rgba(255,255,255,.08)" />
    </svg>
  );
}

/**
 * Coin icon through the same-origin proxy, 64 or 128 px source depending on the drawn size.
 * Falls back to the ring badge when there is no image or it fails to load.
 */
export function TokenIcon({ mint, image, size = 20, className }: { mint: string; image: string | null | undefined; size?: number; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!image || failed === image) return <span className={className}><RingBadge mint={mint} size={size} /></span>;
  const w = size * 2 > 64 ? 128 : 64;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- already resized and cached by /api/img
    <img
      src={`/api/img?src=${encodeURIComponent(image)}&w=${w}`}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(image)}
      className={`shrink-0 rounded-full bg-bg-2 object-cover ${className ?? ""}`}
      style={{ width: size, height: size }}
    />
  );
}
