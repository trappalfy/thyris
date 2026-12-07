import Link from "next/link";
import { env } from "@/lib/env";

/** Site footer (§3.9). */
export function SiteFooter() {
  return (
    <footer className="site-foot">
      <p className="site-def">
        <b>thyris</b> · <span lang="el">θυρίς</span> · Greek for a small door
      </p>
      <nav aria-label="Footer">
        <Link href="/app/markets">Markets</Link>
        <Link href="/docs">Docs</Link>
        {env.xUrl && (
          <a href={env.xUrl} target="_blank" rel="noopener noreferrer">
            X
          </a>
        )}
        <Link href="/terms">Terms</Link>
        <Link href="/docs/risks">Risks</Link>
      </nav>
      <p className="site-risk">Perpetuals are risky. You can lose all of the margin you put in.</p>
    </footer>
  );
}
