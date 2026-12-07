/** 24 h line for market rows (§3.3): thin stroke in the direction colour, faint fill under it. */
export function Sparkline({ points, width = 160, height = 40, className }: { points: number[] | null | undefined; width?: number; height?: number; className?: string }) {
  if (!points || points.length < 2) {
    return (
      <svg width={width} height={height} className={className} aria-hidden="true">
        <line x1="0" x2={width} y1={height / 2} y2={height / 2} stroke="var(--line-2)" strokeDasharray="2 4" />
      </svg>
    );
  }
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || Math.abs(max) || 1;
  const pad = 3;
  const xy = points.map((p, i) => [(i / (points.length - 1)) * width, pad + (1 - (p - min) / span) * (height - pad * 2)] as const);
  const d = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
  const up = points[points.length - 1]! >= points[0]!;
  const color = up ? "var(--long)" : "var(--short)";
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={className} aria-hidden="true">
      <path d={`${d}L${width} ${height}L0 ${height}Z`} fill={color} opacity="0.07" />
      <path d={d} fill="none" stroke={color} strokeWidth="1.25" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
