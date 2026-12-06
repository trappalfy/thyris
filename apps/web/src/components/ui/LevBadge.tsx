/** Leverage tier badge, shows L_max of the market. */
export function LevBadge({ lMax }: { lMax: number }) {
  if (!lMax) return null;
  return (
    <span className="num rounded-[3px] border border-line-strong px-1.5 py-px font-mono text-[10.5px] leading-[15px] text-ice">
      {lMax}x
    </span>
  );
}
