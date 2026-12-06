"use client";

import { useEffect, useState } from "react";
import { env } from "@/lib/env";
import { useStreamOnline } from "@/lib/stream";
import { useSession } from "./AppProvider";

export function Notices() {
  const { notices, dismiss } = useSession();
  return (
    <div aria-live="polite" className="pointer-events-none fixed bottom-16 right-3 z-[70] flex w-[min(360px,calc(100vw-24px))] flex-col gap-2 lg:bottom-12">
      {notices.map((n) => (
        <div
          key={n.id}
          role={n.tone === "error" ? "alert" : "status"}
          className={`pointer-events-auto flex items-start gap-3 rounded-[6px] border bg-panel px-3.5 py-3 text-[13.5px] leading-snug shadow-[0_12px_32px_rgba(0,0,0,0.45)] ${
            n.tone === "error" ? "border-short/40 text-text" : n.tone === "ok" ? "border-long/30 text-text" : "border-line-strong text-text"
          }`}
        >
          <span className={`mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full ${n.tone === "error" ? "bg-short" : n.tone === "ok" ? "bg-long" : "bg-ice"}`} />
          <span className="flex-1">{n.text}</span>
          <button type="button" onClick={() => dismiss(n.id)} aria-label="Dismiss" className="text-text-3 hover:text-text">
            <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}

/** Shown when the live stream drops for more than a moment (§8.7). */
export function OfflineBanner() {
  const online = useStreamOnline();
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (online) return setShow(false);
    const t = setTimeout(() => setShow(true), 3500);
    return () => clearTimeout(t);
  }, [online]);
  if (!env.apiUrl)
    return <div className="border-b border-warn/30 bg-[#211c10] px-4 py-2 text-center text-[13px] text-warn">Live data is not connected in this build.</div>;
  if (!show) return null;
  return (
    <div role="status" className="border-b border-warn/30 bg-[#211c10] px-4 py-2 text-center text-[13px] text-warn">
      Live prices paused. Reconnecting.
    </div>
  );
}
