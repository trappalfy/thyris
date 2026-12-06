import { MARK_ROTATION, PETALS, PETAL_RX, PETAL_RY, GRADIENT_STOPS, windowRadius } from "./geometry";

/**
 * SVG version of the open window: used without WebGL and in <noscript>.
 * Same geometry as the WebGL scene at rest (open = 1). Static sparkline when data exists.
 */
export function StaticWindow({ values, className = "" }: { values: number[]; className?: string }) {
  const R = windowRadius(1);
  const deg = (MARK_ROTATION * 180) / Math.PI;
  const diamond = `M 0 ${-R} L ${R} 0 L 0 ${R} L ${-R} 0 Z`;
  let path = "";
  if (values.length > 1) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of values) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    const span = hi - lo || 1;
    const hx = R * 0.62;
    const hy = R * 0.27;
    path = values
      .map((v, i) => {
        const x = -hx + (2 * hx * i) / (values.length - 1);
        const y = R * 0.04 - (((v - lo) / span) * 2 - 1) * hy;
        return `${i ? "L" : "M"} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ");
  }
  return (
    <div data-static-window className={`pointer-events-none h-full w-full ${className}`} aria-hidden="true">
      <StaticMarkSvg diamond={diamond} deg={deg} path={path} />
    </div>
  );
}

function StaticMarkSvg({ diamond, deg, path }: { diamond: string; deg: number; path: string }) {
  return (
    <svg className="h-full w-full" viewBox="-500 -500 1000 1000">
      <defs>
        <radialGradient id="thyris-lit" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="375">
          {GRADIENT_STOPS.map(([o, c]) => (
            <stop key={o} offset={o} stopColor={c} />
          ))}
        </radialGradient>
        <clipPath id="thyris-window">
          <path d={diamond} transform={`rotate(${deg})`} />
        </clipPath>
      </defs>
      <path d={diamond} transform={`rotate(${deg})`} fill="#112A25" />
      {path && (
        <g clipPath="url(#thyris-window)">
          <path d={path} fill="none" stroke="#C4E4E1" strokeWidth={4} strokeLinejoin="round" strokeLinecap="round" />
        </g>
      )}
      <g transform={`rotate(${deg})`}>
        {PETALS.map((p, i) => (
          <ellipse
            key={i}
            cx={p.dir[0] * p.dist}
            cy={p.dir[1] * p.dist}
            rx={PETAL_RX}
            ry={PETAL_RY}
            transform={`rotate(${(p.rot * 180) / Math.PI} ${p.dir[0] * p.dist} ${p.dir[1] * p.dist})`}
            fill="url(#thyris-lit)"
          />
        ))}
      </g>
    </svg>
  );
}
