"use client";

import type { HealthResponse } from "@thyris/core";
import { useEffect, useState } from "react";
import { env } from "@/lib/env";

/** Public status: GET /health from the indexer every 15 s, each check with what it last saw. */
export function StatusBoard() {
  const [h, setH] = useState<HealthResponse | null>(null);
  const [down, setDown] = useState(false);
  const [late, setLate] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch(`${env.apiUrl}/health`, { headers: { accept: "application/json" } })
        // a failing check answers 503 with the same body
        .then((r) => r.json() as Promise<HealthResponse>)
        .then((d) => alive && Array.isArray(d.checks) && (setH(d), setDown(false)))
        .catch(() => alive && setDown(true));
    if (env.apiUrl) void load();
    else setDown(true);
    const t = setInterval(load, 15_000);
    const l = setTimeout(() => setLate(true), 600);
    return () => {
      alive = false;
      clearInterval(t);
      clearTimeout(l);
    };
  }, []);

  if (down && !h) return <p className="status-msg down">The status feed is not reachable right now. Prices and Test funds may be paused until it answers.</p>;
  if (!h) return late ? <p className="status-msg">Reading the checks…</p> : <div className="skel status-skel" aria-hidden="true" />;
  const bad = h.checks.filter((c) => !c.ok).length;
  const at = new Date(h.updatedAt * 1000);
  return (
    <>
      <p className="status-sum" data-ok={bad ? undefined : ""}>
        <span className="dot" aria-hidden="true" />
        {bad === 0 ? "All systems running." : `${bad} of ${h.checks.length} checks need attention.`}
        <span className="label">
          Checked {String(at.getHours()).padStart(2, "0")}:{String(at.getMinutes()).padStart(2, "0")}:{String(at.getSeconds()).padStart(2, "0")}
        </span>
      </p>
      <ul className="status-list">
        {h.checks.map((c) => (
          <li key={c.name}>
            <span className="nm">
              <span className="dot" data-ok={c.ok ? "" : undefined} aria-hidden="true" />
              {c.name}
              <span className="sr-only">{c.ok ? ", running." : ", needs attention."}</span>
            </span>
            <span className="num dt">{c.detail}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
