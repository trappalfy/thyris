"use client";

import { useEffect, useRef, useState } from "react";
import { priceParts, priceText } from "@/lib/numbers";

/**
 * Text whose changed characters roll in (300 ms, §3.0). Direction follows the numeric change.
 * With reduced motion the CSS turns the animation off and the text simply changes.
 */
export function Roll({ text, value, className }: { text: string; value?: number; className?: string }) {
  const prev = useRef<{ text: string; value?: number } | null>(null);
  const gen = useRef(0);
  const [state, setState] = useState<{ chars: { ch: string; key: string; dir?: "up" | "down" }[] }>(() => ({
    chars: [...text].map((ch, i) => ({ ch, key: `0-${i}` })),
  }));
  useEffect(() => {
    const p = prev.current;
    prev.current = { text, value };
    if (!p || p.text === text) {
      if (!p) setState({ chars: [...text].map((ch, i) => ({ ch, key: `0-${i}` })) });
      return;
    }
    gen.current += 1;
    const g = gen.current;
    const dir: "up" | "down" = value !== undefined && p.value !== undefined ? (value >= p.value ? "up" : "down") : "up";
    const old = [...p.text];
    // align from the right so digits keep their places when the length changes
    const off = old.length - text.length;
    setState({
      chars: [...text].map((ch, i) => {
        const was = old[i + off];
        return was === ch ? { ch, key: `s-${i}-${ch}` } : { ch, key: `${g}-${i}`, dir };
      }),
    });
  }, [text, value]);
  return (
    <span className={`roll ${className ?? ""}`} aria-label={text}>
      {state.chars.map((c) => (
        <span key={c.key} className="roll-ch" data-moving={c.dir} aria-hidden="true">
          {c.ch === " " ? " " : c.ch}
        </span>
      ))}
    </span>
  );
}

/** A price with the zero subscript: $0.0₄5031. Rolls when `roll` is set. */
export function Price({ value, prefix = "", suffix = "", roll = false, className }: { value: number | null | undefined; prefix?: string; suffix?: string; roll?: boolean; className?: string }) {
  const p = priceParts(value);
  if (!p) return <span className={`num ${className ?? ""}`}>-</span>;
  const head = `${p.sign}${prefix}${p.head}`;
  const text = priceText(value, prefix);
  return (
    <span className={`num ${className ?? ""}`} title={text}>
      <span className="sr-only">
        {text}
        {suffix}
      </span>
      <span aria-hidden="true">
        {roll ? <Roll text={head} value={value ?? undefined} /> : head}
        {p.zeros !== null && <sub>{p.zeros}</sub>}
        {roll ? <Roll text={p.tail} value={value ?? undefined} /> : p.tail}
        {suffix}
      </span>
    </span>
  );
}
