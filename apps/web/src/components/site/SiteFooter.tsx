import Link from "next/link";
import { env } from "@/lib/env";
import { Mark, Wordmark } from "../brand/Mark";

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto grid max-w-[1320px] gap-10 px-5 py-14 sm:px-8 md:grid-cols-[1.3fr_1fr]">
        <div>
          <div className="flex items-center gap-2.5">
            <Mark size={20} />
            <Wordmark />
          </div>
          <p className="mt-6 max-w-[30rem] text-[15px] text-text-2">Thyris is Greek for a small window.</p>
          <p className="mt-1 text-[15px] text-text-2">Built on Solana.</p>
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-x-8 gap-y-3 text-[14px] text-text-2 sm:grid-cols-3 md:justify-self-end">
          <Link href="/docs" className="hover:text-text">Docs</Link>
          <Link href="/docs/risks" className="hover:text-text">Risks</Link>
          <Link href="/status" className="hover:text-text">Status</Link>
          <Link href="/terms" className="hover:text-text">Terms</Link>
          <Link href="/privacy" className="hover:text-text">Privacy</Link>
          {env.xUrl && (
            <a href={env.xUrl} target="_blank" rel="noopener noreferrer" className="hover:text-text">
              X
            </a>
          )}
        </nav>
      </div>
      <div className="border-t border-line">
        <p className="mx-auto max-w-[1320px] px-5 py-6 text-[12.5px] leading-relaxed text-text-3 sm:px-8">
          Thyris is software. Perpetuals carry risk, including the loss of your margin. Not financial advice.
        </p>
      </div>
    </footer>
  );
}
