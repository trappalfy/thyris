import type { MarketDetail, ProtocolParams } from "@thyris/core";
import { Reveal } from "@/ui/Reveal";
import { DemoTicket } from "./DemoTicket";
import { timesWord } from "./copy";

/** "How a trade works." (§3.4): three steps and the live demo ticket. */
export function HowItWorks({ details, params }: { details: MarketDetail[]; params: ProtocolParams }) {
  const steps = [
    {
      t: "Pick a token.",
      p: "Any token with a deep enough pool on PumpSwap gets a market. The deeper the pool, the more leverage it allows: 3x, 5x or 10x.",
    },
    {
      t: "Pick a side.",
      p: "Long if you think it keeps going, short if you think it turns. Put in SOL, choose your leverage and see your liquidation price before you sign.",
    },
    {
      t: "Close when you want.",
      p: `Profit or loss settles in SOL. Profit is capped at ${timesWord(params.maxProfitMult)} times your margin. If the price reaches your liquidation level, the position closes: a small reward goes to the keeper that closed it and the rest of the margin goes to the pool.`,
    },
  ];
  return (
    <section id="how" className="sec" aria-labelledby="how-title">
      <div className="sec-in how-grid">
        <Reveal className="how-copy">
          <h2 id="how-title" className="h2 display">
            How a trade works.
          </h2>
          <ol className="how-steps">
            {steps.map((s, i) => (
              <li key={s.t}>
                <span className="how-n display" aria-hidden="true">
                  {i + 1}
                </span>
                <div>
                  <h3>{s.t}</h3>
                  <p>{s.p}</p>
                </div>
              </li>
            ))}
          </ol>
        </Reveal>
        <Reveal className="how-demo" delay={120}>
          <DemoTicket initial={details} params={params} />
        </Reveal>
      </div>
    </section>
  );
}
