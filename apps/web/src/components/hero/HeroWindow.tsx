"use client";

import { formatPct, formatPrice } from "@thyris/core";
import { useEffect, useRef, useState } from "react";
import { useTopMarketSeries, type LiveSeries } from "@/lib/useLiveMarkets";
import { MARK_ROTATION, PETALS, easeInOutSine, easeOutCubic, windowRadius } from "./geometry";
import { StaticWindow } from "./StaticWindow";

type Mode = "pending" | "webgl" | "static";

/**
 * The hero "window" (§7.2). Petals open like a diaphragm, the central diamond becomes a window,
 * and the live price line of the most trending market is drawn inside it. Canvas covers the hero;
 * the mark is centred on the `[data-mark-slot]` element so CSS owns the layout.
 */
export function HeroWindow() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const dotRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>("pending");
  const series = useTopMarketSeries(120);
  const seriesRef = useRef<LiveSeries | null>(null);
  const dirty = useRef(true);
  const seriesVersion = useRef(0);
  const kick = useRef<() => void>(() => {});

  useEffect(() => {
    seriesRef.current = series;
    seriesVersion.current++;
    dirty.current = true;
    kick.current();
  }, [series]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const hero = canvas.closest("[data-hero]") as HTMLElement | null;
    const slot = hero?.querySelector("[data-mark-slot]") as HTMLElement | null;
    if (!hero || !slot) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let disposed = false;
    let raf = 0;
    let visible = true;
    let cleanup: (() => void) | undefined;

    (async () => {
      const { WindowScene, webglAvailable } = await import("./scene");
      if (disposed) return;
      // ?webgl forces the scene on software renderers (visual checks in headless browsers)
      if (!webglAvailable(new URLSearchParams(location.search).has("webgl"))) return setMode("static");
      let scene: InstanceType<typeof WindowScene>;
      try {
        const dpr = Math.min(window.devicePixelRatio || 1, window.innerWidth < 768 ? 1.5 : 2);
        scene = new WindowScene(canvas, dpr);
      } catch {
        return setMode("static");
      }
      setMode("webgl");

      const start = performance.now();
      const tilt: [number, number, number, number] = [0, 0, 0, 0];
      const pointer = { x: 0, y: 0 };
      let groupTilt = 0;
      let size = { w: 0, h: 0 };
      let appliedVersion = -1;
      let lastScroll = -1;

      const onResize = () => {
        const r = hero.getBoundingClientRect();
        size = { w: r.width, h: r.height };
        scene.resize(r.width, r.height);
        dirty.current = true;
        loop();
      };
      const onPointer = (e: PointerEvent) => {
        pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
        pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
      };
      const io = new IntersectionObserver(([entry]) => {
        visible = Boolean(entry?.isIntersecting) && document.visibilityState === "visible";
        if (visible) loop();
      });
      const onVisibility = () => {
        visible = document.visibilityState === "visible" && hero.getBoundingClientRect().bottom > 0;
        if (visible) loop();
      };
      io.observe(hero);
      document.addEventListener("visibilitychange", onVisibility);
      window.addEventListener("resize", onResize);
      if (!reduced) window.addEventListener("pointermove", onPointer, { passive: true });

      const frame = (now: number) => {
        raf = 0;
        if (disposed || !visible) return;
        const t = now - start;
        const heroRect = hero.getBoundingClientRect();
        const slotRect = slot.getBoundingClientRect();
        const scroll = reduced ? 0 : Math.min(1, Math.max(0, -heroRect.top / Math.max(1, heroRect.height * 0.9)));

        // intro timeline
        const intro = reduced ? 1 : easeOutCubic((t - 150) / 1550);
        const markAlpha = reduced ? 1 : Math.min(1, t / 400);
        const open = intro + 0.85 * easeInOutSine(scroll);
        const reveal = reduced ? 1 : easeInOutSine((t - 1300) / 1400);
        const captionAlpha = reduced ? 1 : Math.min(1, Math.max(0, (t - 2300) / 500));

        // cursor tilt, 2-3 degrees, eased
        let moving = false;
        if (!reduced) {
          const k = 0.07;
          PETALS.forEach((p, i) => {
            const target = ((2.6 * Math.PI) / 180) * (pointer.x * -p.dir[1] + pointer.y * p.dir[0]);
            const next = tilt[i]! + (target - tilt[i]!) * k;
            if (Math.abs(next - tilt[i]!) > 1e-5) moving = true;
            tilt[i] = next;
          });
          const gTarget = ((0.8 * Math.PI) / 180) * pointer.x;
          groupTilt += (gTarget - groupTilt) * k;
        }

        const animating = !reduced && (t < 2900 || moving);
        const scrollChanged = scroll !== lastScroll;
        lastScroll = scroll;

        if (appliedVersion !== seriesVersion.current) {
          appliedVersion = seriesVersion.current;
          scene.setSeries(seriesRef.current?.values ?? []);
          dirty.current = true;
        }

        if (animating || scrollChanged || dirty.current) {
          dirty.current = false;
          const cx = slotRect.left - heroRect.left + slotRect.width / 2;
          const cy = slotRect.top - heroRect.top + slotRect.height / 2;
          const scale = (Math.min(slotRect.width, slotRect.height) / 1000) * (1 + 0.22 * easeInOutSine(scroll));
          const R = windowRadius(open);
          const box = { cx, cy: cy + R * 0.04 * scale, hx: R * 0.62 * scale, hy: R * 0.27 * scale };
          scene.render({
            width: size.w,
            height: size.h,
            cx,
            cy,
            scale,
            rotation: MARK_ROTATION + groupTilt,
            open,
            tilt,
            windowRadius: R,
            markAlpha,
            windowAlpha: Math.min(1, Math.max(0, (open - 0.25) / 0.45)),
            lineReveal: reveal,
            lineAlpha: 1,
            box,
          });

          // HTML overlays follow the same geometry
          const vals = seriesRef.current?.values;
          if (captionRef.current) {
            captionRef.current.style.transform = `translate(${cx}px, ${box.cy - box.hy - 30}px) translateX(-50%)`;
            captionRef.current.style.opacity = vals ? String(captionAlpha) : "0";
          }
          if (dotRef.current && vals && vals.length > 1) {
            let lo = Infinity;
            let hi = -Infinity;
            for (const v of vals) {
              lo = Math.min(lo, v);
              hi = Math.max(hi, v);
            }
            const last = vals[vals.length - 1]!;
            const ny = ((last - lo) / (hi - lo || Math.abs(hi) || 1)) * 2 - 1;
            dotRef.current.style.transform = `translate(${box.cx + box.hx}px, ${box.cy - ny * box.hy}px)`;
            dotRef.current.style.opacity = reveal >= 0.999 ? "1" : "0";
          }
        }
        if (animating || !reduced) loop();
      };
      function loop() {
        if (!raf && !disposed && visible) raf = requestAnimationFrame(frame);
      }
      kick.current = loop;
      onResize();
      loop();

      cleanup = () => {
        io.disconnect();
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("pointermove", onPointer);
        if (raf) cancelAnimationFrame(raf);
        scene.destroy();
      };
    })();

    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);

  const m = series?.market;
  const first = series?.values[0];
  const last = series?.values[series.values.length - 1];
  const change = first && last ? last / first - 1 : undefined;

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 h-full w-full transition-opacity duration-500 ${mode === "webgl" ? "opacity-100" : "opacity-0"}`}
      />
      {mode === "static" && <StaticWindow values={series?.values ?? []} />}
      <div
        ref={captionRef}
        aria-live="off"
        className="pointer-events-none absolute left-0 top-0 whitespace-nowrap font-mono text-[11px] tracking-wide text-text-2 opacity-0 transition-opacity"
        style={{ display: mode === "webgl" ? "block" : "none" }}
      >
        {m && last !== undefined && (
          <span className="num">
            <span className="text-text">{m.symbol}</span>
            <span className="mx-2 text-text-3">/</span>
            {formatPrice(last)} SOL
            {change !== undefined && (
              <span className={`ml-2 ${change >= 0 ? "text-long" : "text-short"}`}>{formatPct(change)} 2h</span>
            )}
          </span>
        )}
      </div>
      <div
        ref={dotRef}
        aria-hidden="true"
        className="pointer-events-none absolute left-0 top-0 -ml-[3px] -mt-[3px] h-[6px] w-[6px] rounded-full bg-ice opacity-0 transition-opacity duration-300"
        style={{ boxShadow: "0 0 10px 2px rgba(196,228,225,0.35)", display: mode === "webgl" ? "block" : "none" }}
      />
      {m && (
        <p className="sr-only">
          Live price of {m.symbol}: {last !== undefined ? formatPrice(last) : "loading"} SOL.
        </p>
      )}
    </>
  );
}
