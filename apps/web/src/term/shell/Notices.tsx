"use client";

import { useEffect, useState } from "react";
import { env } from "@/lib/env";
import { useSession } from "@/lib/session";
import { useStreamOnline } from "@/lib/stream";

/** Short confirmations and errors, bottom right above the status line. */
export function Notices() {
  const { notices, dismiss } = useSession();
  return (
    <div aria-live="polite" className="t-notices">
      {notices.map((n) => (
        <div key={n.id} role={n.tone === "error" ? "alert" : "status"} className="t-notice" data-tone={n.tone}>
          <span className="bar" aria-hidden="true" />
          <span className="tx">{n.text}</span>
          <button type="button" onClick={() => dismiss(n.id)} aria-label="Dismiss">
            <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}

/** Thin line under the header when the live stream drops for more than a moment (§4.6). */
export function OfflineBar() {
  const online = useStreamOnline();
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (online) return setShow(false);
    const t = setTimeout(() => setShow(true), 3500);
    return () => clearTimeout(t);
  }, [online]);
  if (!env.apiUrl)
    return (
      <div role="status" className="t-offline">
        Live data is not connected in this build.
      </div>
    );
  if (!show) return null;
  return (
    <div role="status" className="t-offline">
      Live prices paused. Reconnecting. Figures on screen are the last ones received.
    </div>
  );
}
