/** The four-petal mark (logo and favicon only, THYRIS-REDO §0.1). Flat, no glow. */
export function Mark({ size = 22, color = "#F6EEE6", className }: { size?: number; color?: string; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1000 1000" className={className} aria-hidden="true" focusable="false">
      <g fill={color}>
        <ellipse cx="305" cy="299.6" rx="211.5" ry="87.5" transform="rotate(134.83 305 299.6)" />
        <ellipse cx="695" cy="299.7" rx="211.5" ry="87.5" transform="rotate(45.17 695 299.7)" />
        <ellipse cx="305" cy="700.4" rx="211.5" ry="87.5" transform="rotate(45.16 305 700.4)" />
        <ellipse cx="695" cy="700.4" rx="211.5" ry="87.5" transform="rotate(134.84 695 700.4)" />
      </g>
    </svg>
  );
}
