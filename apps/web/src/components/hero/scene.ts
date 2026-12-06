import { Geometry, Mesh, Program, Renderer, Transform } from "ogl";
import { GRADIENT_R, GRADIENT_STOPS, PETALS, PETAL_RX, PETAL_RY, hexToRgb, petalDistance } from "./geometry";

/**
 * WebGL scene for the hero "window": diamond window, live price line with a soft light, four petals.
 * Everything is positioned in CSS pixels through uniforms; the canvas is opaque (page background).
 */

const COMMON = /* glsl */ `
precision highp float;
uniform vec2 uRes;
uniform vec2 uCenter;
uniform float uScale;
uniform float uRot;
vec2 toMark(vec2 px) {
  vec2 d = (px - uCenter) / uScale;
  float c = cos(-uRot), s = sin(-uRot);
  return vec2(c * d.x - s * d.y, s * d.x + c * d.y);
}
vec4 toClip(vec2 px) {
  vec2 c = (px / uRes) * 2.0 - 1.0;
  return vec4(c.x, -c.y, 0.0, 1.0);
}
`;

// quad covering the mark area: corners in [-1,1], expanded by uHalf px around uCenter
const QUAD_VERT = /* glsl */ `
${COMMON}
attribute vec2 position;
uniform float uHalf;
varying vec2 vPx;
void main() {
  vPx = uCenter + position * uHalf;
  gl_Position = toClip(vPx);
}
`;

const WINDOW_FRAG = /* glsl */ `
${COMMON}
uniform float uR;
uniform vec3 uWin;
uniform float uAlpha;
varying vec2 vPx;
void main() {
  vec2 m = toMark(vPx);
  float d = (abs(m.x) + abs(m.y) - uR) * 0.70710678;
  float aa = 1.0 / uScale;
  float a = 1.0 - smoothstep(-aa, aa, d);
  if (a <= 0.0) discard;
  float t = clamp(length(m) / max(uR, 1.0), 0.0, 1.0);
  vec3 col = mix(uWin * 1.16, uWin, t * t);
  gl_FragColor = vec4(col, a * uAlpha);
}
`;

const PETAL_FRAG = /* glsl */ `
${COMMON}
uniform vec2 uPos[4];
uniform float uPRot[4];
uniform vec2 uRad;
uniform vec3 uStop[7];
uniform float uStopT[7];
uniform float uAlpha;
varying vec2 vPx;
float sdEllipse(vec2 p, vec2 r) {
  float k0 = length(p / r);
  float k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / k1;
}
vec3 gradient(float t) {
  vec3 c = uStop[0];
  for (int i = 1; i < 7; i++) {
    float f = clamp((t - uStopT[i - 1]) / (uStopT[i] - uStopT[i - 1]), 0.0, 1.0);
    c = mix(c, uStop[i], f);
  }
  return c;
}
void main() {
  vec2 m = toMark(vPx);
  float aa = 1.0 / uScale;
  float cov = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 p = m - uPos[i];
    float c = cos(-uPRot[i]), s = sin(-uPRot[i]);
    p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
    cov = max(cov, 1.0 - smoothstep(-aa, aa, sdEllipse(p, uRad)));
  }
  if (cov <= 0.0) discard;
  vec3 col = gradient(clamp(length(m) / ${GRADIENT_R.toFixed(1)}, 0.0, 1.0));
  gl_FragColor = vec4(col, cov * uAlpha);
}
`;

const LINE_VERT = /* glsl */ `
${COMMON}
attribute vec2 position;
attribute vec2 prev;
attribute vec2 next;
attribute float side;
attribute float u;
uniform vec2 uBoxCenter;
uniform vec2 uBoxHalf;
uniform float uWidth;
varying float vSide;
varying float vU;
varying vec2 vPx;
vec2 toPx(vec2 l) { return uBoxCenter + vec2(l.x * uBoxHalf.x, -l.y * uBoxHalf.y); }
void main() {
  vec2 p = toPx(position);
  vec2 d1 = normalize(p - toPx(prev));
  vec2 d2 = normalize(toPx(next) - p);
  vec2 t = normalize(d1 + d2);
  vec2 n = vec2(-t.y, t.x);
  float miter = 1.0 / max(dot(n, vec2(-d1.y, d1.x)), 0.35);
  vPx = p + n * side * uWidth * 0.5 * miter;
  vSide = side;
  vU = u;
  gl_Position = toClip(vPx);
}
`;

const LINE_FRAG = /* glsl */ `
${COMMON}
uniform float uR;
uniform vec3 uColor;
uniform float uAlpha;
uniform float uReveal;
uniform float uGlow;
varying float vSide;
varying float vU;
varying vec2 vPx;
void main() {
  if (vU > uReveal) discard;
  vec2 m = toMark(vPx);
  float d = (abs(m.x) + abs(m.y) - uR) * 0.70710678;
  float clip = 1.0 - smoothstep(-1.5 / uScale, 1.5 / uScale, d);
  float a = uGlow > 0.5 ? exp(-vSide * vSide * 3.2) * 0.16 : 1.0 - smoothstep(0.45, 1.0, abs(vSide));
  gl_FragColor = vec4(uColor, a * clip * uAlpha);
}
`;

export interface SceneState {
  width: number;
  height: number;
  /** mark centre, CSS px */
  cx: number;
  cy: number;
  /** CSS px per mark unit */
  scale: number;
  rotation: number;
  open: number;
  /** per-petal extra rotation from the cursor, radians */
  tilt: [number, number, number, number];
  windowRadius: number;
  markAlpha: number;
  windowAlpha: number;
  lineReveal: number;
  lineAlpha: number;
  /** price line box in CSS px */
  box: { cx: number; cy: number; hx: number; hy: number };
}

export class WindowScene {
  private renderer: Renderer;
  private gl: Renderer["gl"];
  private scene = new Transform();
  private windowMesh: Mesh;
  private petalMesh: Mesh;
  private lineGlow: Mesh | null = null;
  private lineCore: Mesh | null = null;
  private quad: Geometry;
  private programs: Program[] = [];

  constructor(canvas: HTMLCanvasElement, dpr: number) {
    this.renderer = new Renderer({ canvas, dpr, alpha: false, antialias: true, depth: false, powerPreference: "low-power" });
    this.gl = this.renderer.gl;
    const [r, g, b] = hexToRgb("#070B0A");
    this.gl.clearColor(r, g, b, 1);

    this.quad = new Geometry(this.gl, {
      position: { size: 2, data: new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]) },
    });

    const common = () => ({
      uRes: { value: [1, 1] },
      uCenter: { value: [0, 0] },
      uScale: { value: 1 },
      uRot: { value: 0 },
    });

    const winProgram = new Program(this.gl, {
      vertex: QUAD_VERT,
      fragment: WINDOW_FRAG,
      uniforms: { ...common(), uHalf: { value: 1 }, uR: { value: 0 }, uWin: { value: hexToRgb("#112A25") }, uAlpha: { value: 1 } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      cullFace: false,
    });
    this.windowMesh = new Mesh(this.gl, { geometry: this.quad, program: winProgram, renderOrder: 0 });

    const stops = GRADIENT_STOPS.flatMap(([, hex]) => hexToRgb(hex));
    const stopT = GRADIENT_STOPS.map(([t]) => t);
    const petalProgram = new Program(this.gl, {
      vertex: QUAD_VERT,
      fragment: PETAL_FRAG,
      uniforms: {
        ...common(),
        uHalf: { value: 1 },
        uPos: { value: [0, 0, 0, 0, 0, 0, 0, 0] },
        uPRot: { value: [0, 0, 0, 0] },
        uRad: { value: [PETAL_RX, PETAL_RY] },
        uStop: { value: stops },
        uStopT: { value: stopT },
        uAlpha: { value: 1 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      cullFace: false,
    });
    this.petalMesh = new Mesh(this.gl, { geometry: this.quad, program: petalProgram, renderOrder: 10 });
    this.programs.push(winProgram, petalProgram);

    this.windowMesh.setParent(this.scene);
    this.petalMesh.setParent(this.scene);
  }

  /** Points are values in time order; the line is normalised into the box. */
  setSeries(values: number[]) {
    this.lineGlow?.setParent(null);
    this.lineCore?.setParent(null);
    this.lineGlow = this.lineCore = null;
    if (values.length < 2) return;

    let lo = Infinity;
    let hi = -Infinity;
    for (const v of values) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    const span = hi - lo || Math.abs(hi) || 1;
    const n = values.length;
    const pts = values.map((v, i) => [-1 + (2 * i) / (n - 1), ((v - lo) / span) * 2 - 1] as [number, number]);

    const pos: number[] = [];
    const prev: number[] = [];
    const next: number[] = [];
    const side: number[] = [];
    const u: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i]!;
      const a = i > 0 ? pts[i - 1]! : ([2 * p[0] - pts[1]![0], 2 * p[1] - pts[1]![1]] as [number, number]);
      const b = i < n - 1 ? pts[i + 1]! : ([2 * p[0] - pts[n - 2]![0], 2 * p[1] - pts[n - 2]![1]] as [number, number]);
      for (const s of [-1, 1]) {
        pos.push(p[0], p[1]);
        prev.push(a[0], a[1]);
        next.push(b[0], b[1]);
        side.push(s);
        u.push(i / (n - 1));
      }
    }
    const index: number[] = [];
    for (let i = 0; i < n - 1; i++) {
      const k = i * 2;
      index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
    const geometry = new Geometry(this.gl, {
      position: { size: 2, data: new Float32Array(pos) },
      prev: { size: 2, data: new Float32Array(prev) },
      next: { size: 2, data: new Float32Array(next) },
      side: { size: 1, data: new Float32Array(side) },
      u: { size: 1, data: new Float32Array(u) },
      index: { data: new Uint16Array(index) },
    });
    const make = (glow: boolean) => {
      const program = new Program(this.gl, {
        vertex: LINE_VERT,
        fragment: LINE_FRAG,
        uniforms: {
          uRes: { value: [1, 1] },
          uCenter: { value: [0, 0] },
          uScale: { value: 1 },
          uRot: { value: 0 },
          uBoxCenter: { value: [0, 0] },
          uBoxHalf: { value: [1, 1] },
          uWidth: { value: glow ? 22 : 3.2 },
          uR: { value: 0 },
          uColor: { value: hexToRgb("#C4E4E1") },
          uAlpha: { value: 1 },
          uReveal: { value: 0 },
          uGlow: { value: glow ? 1 : 0 },
        },
        transparent: true,
        depthTest: false,
        depthWrite: false,
        cullFace: false,
      });
      const mesh = new Mesh(this.gl, { geometry, program, renderOrder: glow ? 4 : 5 });
      mesh.setParent(this.scene);
      return mesh;
    };
    this.lineGlow = make(true);
    this.lineCore = make(false);
  }

  resize(width: number, height: number) {
    this.renderer.setSize(width, height);
  }

  render(s: SceneState) {
    const setCommon = (p: Program) => {
      p.uniforms.uRes!.value = [s.width, s.height];
      p.uniforms.uCenter!.value = [s.cx, s.cy];
      p.uniforms.uScale!.value = s.scale;
      p.uniforms.uRot!.value = s.rotation;
    };
    const reach = (petalDistance(PETALS[0]!, s.open) + PETAL_RX) * s.scale * 1.08;

    const w = this.windowMesh.program;
    setCommon(w);
    w.uniforms.uHalf!.value = Math.max(reach, s.windowRadius * s.scale * 1.05);
    w.uniforms.uR!.value = s.windowRadius;
    w.uniforms.uAlpha!.value = s.windowAlpha;

    const p = this.petalMesh.program;
    setCommon(p);
    p.uniforms.uHalf!.value = reach;
    const posArr = p.uniforms.uPos!.value as number[];
    const rotArr = p.uniforms.uPRot!.value as number[];
    PETALS.forEach((petal, i) => {
      const d = petalDistance(petal, s.open);
      posArr[i * 2] = petal.dir[0] * d;
      posArr[i * 2 + 1] = petal.dir[1] * d;
      rotArr[i] = petal.rot + (s.tilt[i] ?? 0);
    });
    p.uniforms.uAlpha!.value = s.markAlpha;

    for (const line of [this.lineGlow, this.lineCore]) {
      if (!line) continue;
      const lp = line.program;
      setCommon(lp);
      lp.uniforms.uBoxCenter!.value = [s.box.cx, s.box.cy];
      lp.uniforms.uBoxHalf!.value = [s.box.hx, s.box.hy];
      lp.uniforms.uR!.value = s.windowRadius;
      lp.uniforms.uReveal!.value = s.lineReveal;
      lp.uniforms.uAlpha!.value = s.lineAlpha;
    }

    this.renderer.render({ scene: this.scene, sort: true });
  }

  destroy() {
    const ext = this.gl.getExtension("WEBGL_lose_context");
    ext?.loseContext();
  }
}

/**
 * WebGL with real GPU acceleration. Software renderers (SwiftShader, llvmpipe) would spend whole
 * seconds of main-thread time on the hero, so those get the static mark instead.
 */
export function webglAvailable(allowSoftware = false): boolean {
  try {
    const c = document.createElement("canvas");
    const attrs: WebGLContextAttributes = { failIfMajorPerformanceCaveat: !allowSoftware };
    const gl = (c.getContext("webgl2", attrs) || c.getContext("webgl", attrs)) as WebGLRenderingContext | null;
    if (!gl) return false;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return allowSoftware || !/swiftshader|llvmpipe|software|basic render/i.test(renderer);
  } catch {
    return false;
  }
}
