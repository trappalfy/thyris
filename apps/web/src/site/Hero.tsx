import { ButtonLink } from "@/ui/Button";
import { HeroLive } from "./HeroLive";
import { HeroPhoto } from "./HeroPhoto";

/** Hero "The arch" (THYRIS-REDO §3.2, reference proto/hero.html). */
export function Hero({ fee }: { fee: string }) {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <HeroPhoto />
      <div className="hero-copy">
        <p className="hero-over rise" style={{ animationDelay: "0ms" }}>
          POST-QUANTUM PERPETUALS ON SOLANA
        </p>
        <h1 id="hero-title" className="hero-h1 display">
          <span className="rise" style={{ animationDelay: "60ms" }}>
            Every token <br className="m-only" />
            that moves,
          </span>
          <em className="rise" style={{ animationDelay: "120ms" }}>
            long or short.
          </em>
        </h1>
        <p className="hero-sub rise" style={{ animationDelay: "260ms" }}>
          Perpetual markets on Solana&apos;s most active tokens, priced live from their own pools. Your margin only leaves with a post-quantum signature.
        </p>
        <div className="hero-ctas rise" style={{ animationDelay: "340ms" }}>
          <ButtonLink variant="light" size="lg" href="/app">
            Open app
          </ButtonLink>
          <ButtonLink variant="dark" size="lg" href="#how">
            How it works
          </ButtonLink>
        </div>
      </div>
      <HeroLive fee={fee} />
    </section>
  );
}
