import { useId } from "react";
import { GRADIENT_STOPS, PETALS, PETAL_RX, PETAL_RY } from "../hero/geometry";

/** The Thyris mark as inline SVG (brand/thyris-mark.svg). No glow, shadow or outline (§9.5). */
export function Mark({ size = 20, tone = "lit", className = "" }: { size?: number; tone?: "lit" | "white"; className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg width={size} height={size} viewBox="0 0 1000 1000" className={className} aria-hidden="true" focusable="false">
      {tone === "lit" && (
        <defs>
          <radialGradient id={`lit-${id}`} gradientUnits="userSpaceOnUse" cx="500" cy="500" r="375">
            {GRADIENT_STOPS.map(([o, c]) => (
              <stop key={o} offset={o} stopColor={c} />
            ))}
          </radialGradient>
        </defs>
      )}
      {PETALS.map((p, i) => {
        const cx = 500 + p.dir[0] * p.dist;
        const cy = 500 + p.dir[1] * p.dist;
        return (
          <ellipse
            key={i}
            cx={cx}
            cy={cy}
            rx={PETAL_RX}
            ry={PETAL_RY}
            transform={`rotate(${(p.rot * 180) / Math.PI} ${cx} ${cy})`}
            fill={tone === "lit" ? `url(#lit-${id})` : "#ECECEC"}
          />
        );
      })}
    </svg>
  );
}

export function Wordmark({ className = "" }: { className?: string }) {
  return <span className={`wordmark text-[13px] ${className}`}>Thyris</span>;
}
