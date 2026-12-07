import type { ProtocolParams } from "@thyris/core";
import { Reveal } from "@/ui/Reveal";
import { timesWord } from "./copy";

export function faqItems(p: ProtocolParams): { q: string; a: string }[] {
  return [
    {
      q: "What is Thyris?",
      a: "Perpetual futures on Solana's most active tokens. You go long or short with leverage, priced live from each token's own pool, against a shared SOL pool.",
    },
    {
      q: "What does post-quantum mean here?",
      a: "Money can only leave your margin vault with a Winternitz signature, a hash-based scheme that quantum computers are not known to break. Trading itself, Solana and the tokens use today's cryptography.",
    },
    {
      q: "What can I lose?",
      a: "The margin in a position. If losses bring it close to the maintenance level, the position is liquidated. In a very fast collapse a position can close at a worse price than shown.",
    },
    {
      q: "Where is my money?",
      a: "In your own vault on Solana. Thyris can move it only into your own positions and back.",
    },
    {
      q: "What does it cost?",
      a: `${(Number(p.feeBpsX10) / 1000).toFixed(3)}% to open and to close, a small price impact fee on large orders, and an hourly borrow fee that depends on how busy the pool is. Solana network fees apply too.`,
    },
    {
      q: "Why does my order take a moment?",
      a: "Orders fill a few slots after you send them, at the worse of the live price and the pool's average. It keeps one big trade from setting the price for everyone.",
    },
    {
      q: "What happens if a token rugs?",
      a: `The market stops opening new positions and settles open ones at the pool's average price. Profits are capped at ${timesWord(p.maxProfitMult)} times your margin.`,
    },
    {
      q: "Which tokens can I trade?",
      a: "Tokens that moved from the pump.fun curve to a PumpSwap pool and hold enough liquidity. Leverage is 3x, 5x or 10x depending on pool depth.",
    },
    {
      q: "What if I lose my vault key?",
      a: "Start recovery from your wallet. After 14 days the funds unlock to that wallet, unless someone with the vault key cancels it.",
    },
    {
      q: "Has an outside firm reviewed the code?",
      a: "No. There has been no external audit so far. Start with sizes you are comfortable with.",
    },
  ];
}

/** "Before you trade." (§3.8): editorial FAQ, questions in the display face. */
export function Faq({ params }: { params: ProtocolParams }) {
  const items = faqItems(params);
  return (
    <section id="faq" className="sec" aria-labelledby="faq-title">
      <Reveal className="sec-in faq-grid">
        <h2 id="faq-title" className="h2 display faq-title">
          Before you trade.
        </h2>
        <div className="faq-list">
          {items.map((f) => (
            <details key={f.q}>
              <summary>
                <span className="display">{f.q}</span>
                <i aria-hidden="true" />
              </summary>
              <p>{f.a}</p>
            </details>
          ))}
        </div>
      </Reveal>
      <script
        type="application/ld+json"
        // static, our own copy only
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: items.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
          }),
        }}
      />
    </section>
  );
}
