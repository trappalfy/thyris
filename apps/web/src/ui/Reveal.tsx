"use client";

import { useEffect, useRef, useState, type ElementType, type ReactNode } from "react";

/** Rises 16 px and fades in once when it first enters the viewport (§3.0). */
export function Reveal({ as: Tag = "div", className, children, delay = 0, ...rest }: { as?: ElementType; className?: string; children: ReactNode; delay?: number; id?: string }) {
  const ref = useRef<HTMLElement | null>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") return setShown(true);
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setShown(true);
          io.disconnect();
        }
      },
      { rootMargin: "0px 0px -10% 0px", threshold: 0.05 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <Tag ref={ref} className={`reveal ${className ?? ""}`} data-shown={shown ? "" : undefined} style={delay ? { transitionDelay: `${delay}ms` } : undefined} {...rest}>
      {children}
    </Tag>
  );
}
