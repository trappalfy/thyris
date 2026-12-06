import Link from "next/link";
import { HeroWindow } from "../hero/HeroWindow";
import { StaticWindow } from "../hero/StaticWindow";
import { HeroMetrics } from "./HeroMetrics";
import { OpenAppButton } from "./SiteHeader";

/** S1 "The window" (§7.2, copy §11). Text left, the mark right; canvas behind both. */
export function Hero() {
  return (
    <section data-hero className="grain relative isolate overflow-hidden bg-bg">
      <div className="mx-auto grid min-h-[100svh] max-w-[1320px] grid-cols-1 items-center gap-6 px-5 pb-14 pt-28 sm:px-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] md:pb-20">
        <div className="relative z-10 max-w-[600px]">
          <p className="font-mono text-[11px] tracking-[0.22em] text-text-3">POST-QUANTUM PERPETUALS</p>
          <h1 className="mt-6 text-[clamp(2.55rem,6.2vw,5.4rem)] font-light leading-[1.02] tracking-[-0.02em] text-text [text-wrap:balance]">
            Every token that moves,
            <br />
            <span className="text-ice">long or short.</span>
          </h1>
          <p className="mt-7 max-w-[35rem] text-[17px] leading-[1.6] text-text-2">
            Perpetual markets for Solana&apos;s most active tokens, priced live from their own pools. Your margin sits in a
            vault that only opens with a post-quantum signature.
          </p>
          <div className="mt-9 flex flex-wrap gap-3">
            <OpenAppButton />
            <Link href="/#how" className="btn-quiet">
              How it works
            </Link>
          </div>
          <HeroMetrics />
        </div>
        <div data-mark-slot className="mx-auto aspect-square w-full max-w-[min(680px,88svh)] md:mx-0 md:justify-self-end">
          <HeroWindow />
          <noscript>
            <StaticWindow values={[]} />
          </noscript>
        </div>
      </div>
    </section>
  );
}
