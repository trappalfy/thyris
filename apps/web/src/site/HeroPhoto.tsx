"use client";

import Image from "next/image";
import { useEffect, useRef } from "react";
import portal from "@/assets/portal-3200-r.jpg";

/**
 * The light rising from under the screen edge (§3.2): the portal photo, already turned 180°, placed so
 * the centre of the opening stays 40 px above the bottom of the hero at every width. It breathes
 * (CSS, 24 s) and drifts at 0.85 of the scroll speed. Both stop under reduced motion.
 */
export function HeroPhoto() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const y = window.scrollY;
      if (y > window.innerHeight * 1.5) return;
      el.style.setProperty("--par", `${(y * 0.15).toFixed(1)}px`);
    };
    const on = () => {
      if (!frame) frame = requestAnimationFrame(apply);
    };
    apply();
    window.addEventListener("scroll", on, { passive: true });
    return () => {
      window.removeEventListener("scroll", on);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div ref={ref} className="hero-photo" aria-hidden="true">
      <div className="hero-photo-img">
        <Image src={portal} alt="" fill priority sizes="(max-width: 767px) 960px, max(100vw, 1325px)" quality={80} />
      </div>
    </div>
  );
}
