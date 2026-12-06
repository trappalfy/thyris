export const FAQ: { q: string; a: string }[] = [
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
    a: "0.045% to open and to close, a small price impact fee on large orders, and an hourly borrow fee that depends on how busy the pool is. Solana network fees apply too.",
  },
  {
    q: "Why does my order take a moment?",
    a: "Orders fill a few slots after you send them, at the pool's average price. It keeps one big trade from setting the price for everyone.",
  },
  {
    q: "What happens if a token rugs?",
    a: "The market stops opening new positions and settles open ones at the pool's average price. Profits are capped at nine times your margin.",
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

export function Faq() {
  return (
    <section id="faq" aria-labelledby="faq-title" className="scroll-mt-16 border-t border-line">
      <div className="mx-auto grid max-w-[1320px] gap-12 px-5 py-24 sm:px-8 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] md:gap-20 md:py-32">
        <h2 id="faq-title" className="text-[clamp(2rem,4vw,3.2rem)] font-light leading-[1.05] tracking-[-0.02em]">
          Questions
        </h2>
        <div className="border-t border-line">
          {FAQ.map((f) => (
            <details key={f.q} className="group border-b border-line">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-[16px] text-text marker:hidden [&::-webkit-details-marker]:hidden">
                {f.q}
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0 text-text-3 transition-transform group-open:rotate-45">
                  <path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.2" />
                </svg>
              </summary>
              <p className="max-w-[40rem] pb-6 text-[15px] leading-[1.6] text-text-2">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
      <script
        type="application/ld+json"
        // static, our own copy only
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: FAQ.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
          }),
        }}
      />
    </section>
  );
}
