"use client";

import { useEffect, useId, useRef } from "react";

/**
 * Dialog for the app: Esc closes (§8.7), focus moves in and returns on close, the page behind
 * does not scroll. `sheet` slides from the bottom on small screens (mobile ticket, §8.5).
 */
export function Modal({
  open,
  onClose,
  title,
  children,
  sheet = false,
  width = 420,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  sheet?: boolean;
  width?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close.current();
      }
      if (e.key === "Tab" && box.current) {
        const f = box.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])');
        if (!f.length) return;
        const first = f[0]!;
        const last = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>("[data-autofocus], input, button")?.focus());
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className={`fixed inset-0 z-[60] flex ${sheet ? "items-end sm:items-center" : "items-center"} justify-center`}>
      <div className="absolute inset-0 bg-[#030605]/70" onClick={onClose} aria-hidden="true" />
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{ maxWidth: width }}
        className={`relative w-full border border-line-strong bg-panel ${
          sheet
            ? "max-h-[88dvh] overflow-y-auto rounded-t-[10px] pb-[max(16px,env(safe-area-inset-bottom))] sm:rounded-[6px] sm:pb-0"
            : "mx-4 max-h-[90dvh] overflow-y-auto rounded-[6px]"
        }`}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-panel px-5 py-3.5">
          <h2 id={titleId} className="text-[15px] text-text">
            {title}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-1.5 rounded-[4px] p-1.5 text-text-3 hover:text-text">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
