/**
 * Geometry of the Thyris mark, taken from brand/thyris-mark.svg (viewBox 1000, centre 500,500).
 * Four tangential ellipses sit on the diagonals around an empty centre: the window.
 * Coordinates here are "mark units" relative to the centre, y down (SVG convention).
 */

export interface Petal {
  /** unit diagonal direction from the centre */
  dir: [number, number];
  /** rest distance from the centre */
  dist: number;
  /** rotation of the long axis, radians (SVG rotate is clockwise with y down) */
  rot: number;
}

export const PETAL_RX = 211.513;
export const PETAL_RY = 87.516;
/** radial gradient radius (userSpaceOnUse r=375) */
export const GRADIENT_R = 375;
export const GRADIENT_STOPS: [number, string][] = [
  [0, "#f6eee6"],
  [0.15, "#ecece5"],
  [0.3, "#e2eae4"],
  [0.45, "#dae8e3"],
  [0.6, "#d2e7e2"],
  [0.8, "#c9e5e2"],
  [1, "#c4e4e1"],
];

const raw: [number, number, number][] = [
  [305.003, 299.591, 134.83],
  [694.964, 299.69, 45.17],
  [304.97, 700.376, 45.16],
  [695.03, 700.409, 134.84],
];

export const PETALS: Petal[] = raw.map(([x, y, deg]) => {
  const dx = x - 500;
  const dy = y - 500;
  const d = Math.hypot(dx, dy);
  return { dir: [dx / d, dy / d], dist: d, rot: (deg * Math.PI) / 180 };
});

/**
 * Aperture state. `open` = 0: petals pulled in, closed bloom. 1: the mark at rest (as in the SVG).
 * >1: the window widens on scroll.
 */
export function petalDistance(p: Petal, open: number): number {
  const k = 0.3 + 0.7 * open;
  return p.dist * k;
}

/** Window diamond "radius" (centre to corner) in mark units for a given aperture. Tucks under the petals. */
export function windowRadius(open: number): number {
  const d = PETALS[0]!.dist * (0.3 + 0.7 * open);
  const inradius = Math.max(0, d - PETAL_RY * 0.88);
  return inradius * Math.SQRT2;
}

/** Ease for the intro: slow out, like a diaphragm settling. */
export const easeOutCubic = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
export const easeInOutSine = (t: number) => -(Math.cos(Math.PI * Math.min(1, Math.max(0, t))) - 1) / 2;

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Mark rotation at rest, a few degrees (§7.2). */
export const MARK_ROTATION = (-7 * Math.PI) / 180;
