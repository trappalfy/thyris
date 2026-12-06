import { DEFAULT_PARAMS as P, SLOT_SECONDS_EST, fromE9, lamportsToSol } from "@thyris/core";
import { Mark } from "../brand/Mark";

function SectionHead({ id, lines }: { id: string; lines: [string, string] }) {
  return (
    <h2 id={id} className="text-[clamp(2rem,4vw,3.2rem)] font-light leading-[1.05] tracking-[-0.02em]">
      {lines[0]}
      <br />
      <span className="text-text-2">{lines[1]}</span>
    </h2>
  );
}

const STEPS = [
  "Connect a Solana wallet and open your vault.",
  "Move SOL into the vault. That is your margin.",
  "Pick a token, a side and a size. A keeper fills your order at the live average price a moment later.",
  "Close whenever you like. Your margin and any profit return to the vault.",
];

/** S3 How it works: a real sequence, so it is numbered. */
export function HowItWorks() {
  return (
    <section id="how" aria-labelledby="how-title" className="scroll-mt-16 border-t border-line">
      <div className="mx-auto max-w-[1320px] px-5 py-24 sm:px-8 md:py-32">
        <SectionHead id="how-title" lines={["Four steps,", "nothing hidden."]} />
        <ol className="mt-14 grid gap-0 md:grid-cols-4">
          {STEPS.map((s, i) => (
            <li key={i} className="relative border-t border-line-strong pt-6 md:pr-8">
              <span aria-hidden="true" className="absolute -top-[3px] left-0 h-[5px] w-[5px] rounded-full bg-ice" />
              <span className="num font-mono text-[12px] text-text-3">{String(i + 1).padStart(2, "0")}</span>
              <p className="mt-3 max-w-[22rem] pb-10 text-[16px] leading-[1.55] text-text md:pb-0">{s}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/** S4 The vault: wallet trades, the way out needs a Winternitz signature. Honest caveat included. */
export function VaultSection() {
  return (
    <section id="vault" aria-labelledby="vault-title" className="scroll-mt-16 border-t border-line">
      <div className="mx-auto grid max-w-[1320px] gap-14 px-5 py-24 sm:px-8 md:grid-cols-2 md:gap-20 md:py-32">
        <div>
          <SectionHead id="vault-title" lines={["A door that only", "opens one way."]} />
          <div className="mt-8 max-w-[34rem] space-y-5 text-[16px] leading-[1.6] text-text-2">
            <p>
              Your margin lives in a vault on Solana. You trade with your usual wallet, but money can only leave the vault
              with a Winternitz signature, a hash-based scheme that quantum computers are not known to break.
            </p>
            <p>Each signature is used once. After every withdrawal the vault moves to a fresh key.</p>
            <p className="border-l border-line-strong pl-4 text-text-3">
              Solana and the tokens you trade still rely on today&apos;s cryptography. The vault protects the way out.
            </p>
          </div>
        </div>
        <VaultDiagram />
      </div>
    </section>
  );
}

function VaultDiagram() {
  return (
    <figure className="self-center" aria-labelledby="vault-fig">
      <VaultDiagramWide />
      <VaultDiagramTall />
      <figcaption id="vault-fig" className="sr-only">
        Your wallet can move margin between the vault and your positions. Money leaves the vault only with a Winternitz
        signature, and each signature moves the vault to a fresh key.
      </figcaption>
    </figure>
  );
}

/** Desktop: wallet, vault and positions in a row, the way out below. */
function VaultDiagramWide() {
  return (
    <svg viewBox="0 0 520 380" className="hidden h-auto w-full lg:block" role="img" aria-labelledby="vault-fig">
      <g fill="none" stroke="#27403B" strokeWidth="1">
        {/* wallet -> vault (trading) */}
        <path d="M120 96 H220" />
        {/* vault <-> positions */}
        <path d="M300 96 H400" />
        {/* vault -> out, only through the signature gate */}
        <path d="M260 136 V214" />
        <path d="M260 266 V316" />
      </g>
      <g fill="#C4E4E1">
        <circle cx="220" cy="96" r="2.5" />
        <circle cx="300" cy="96" r="2.5" />
        <circle cx="400" cy="96" r="2.5" />
        <circle cx="260" cy="316" r="2.5" />
      </g>
      <g fontFamily="var(--font-geist-sans)" fontSize="13">
        <rect x="10" y="72" width="110" height="48" rx="6" fill="#0E1816" stroke="#1B2A27" />
        <text x="65" y="101" textAnchor="middle" fill="#E7F0ED">Your wallet</text>
        <text x="170" y="86" textAnchor="middle" fill="#6B7D78" fontSize="11">trades</text>

        <rect x="220" y="56" width="80" height="80" rx="6" fill="#12201D" stroke="#27403B" />

        <rect x="400" y="72" width="110" height="48" rx="6" fill="#0E1816" stroke="#1B2A27" />
        <text x="455" y="101" textAnchor="middle" fill="#E7F0ED">Positions</text>
        <text x="350" y="86" textAnchor="middle" fill="#6B7D78" fontSize="11">margin, profit</text>

        <rect x="160" y="214" width="200" height="52" rx="6" fill="#0E1816" stroke="#C4E4E1" strokeOpacity="0.5" />
        <text x="260" y="237" textAnchor="middle" fill="#C4E4E1">Winternitz signature</text>
        <text x="260" y="255" textAnchor="middle" fill="#6B7D78" fontSize="11">one key, one use</text>

        <text x="260" y="342" textAnchor="middle" fill="#E7F0ED">Withdraw to any address</text>
        <text x="260" y="360" textAnchor="middle" fill="#6B7D78" fontSize="11">the vault moves to a fresh key</text>
      </g>
      <g transform="translate(236 72)">
        <Mark size={48} />
      </g>
    </svg>
  );
}

/** Phones and tablets: wallet and positions on top, the vault between them, the way out straight down. Drawn at 320 wide so text stays at size. */
function VaultDiagramTall() {
  return (
    <svg viewBox="0 0 320 410" className="mx-auto h-auto w-full max-w-[400px] lg:hidden" role="img" aria-labelledby="vault-fig">
      <g fill="none" stroke="#27403B" strokeWidth="1">
        <path d="M70 54 V152 H120" />
        <path d="M250 54 V152 H200" />
        <path d="M160 192 V250" />
        <path d="M160 302 V352" />
      </g>
      <g fill="#C4E4E1">
        <circle cx="120" cy="152" r="2.5" />
        <circle cx="200" cy="152" r="2.5" />
        <circle cx="250" cy="54" r="2.5" />
        <circle cx="160" cy="352" r="2.5" />
      </g>
      <g fontFamily="var(--font-geist-sans)" fontSize="13">
        <rect x="10" y="10" width="120" height="44" rx="6" fill="#0E1816" stroke="#1B2A27" />
        <text x="70" y="37" textAnchor="middle" fill="#E7F0ED">Your wallet</text>
        <text x="78" y="92" fill="#6B7D78" fontSize="11">trades</text>

        <rect x="190" y="10" width="120" height="44" rx="6" fill="#0E1816" stroke="#1B2A27" />
        <text x="250" y="37" textAnchor="middle" fill="#E7F0ED">Positions</text>
        <text x="242" y="92" textAnchor="end" fill="#6B7D78" fontSize="11">margin, profit</text>

        <rect x="120" y="112" width="80" height="80" rx="6" fill="#12201D" stroke="#27403B" />

        <rect x="60" y="250" width="200" height="52" rx="6" fill="#0E1816" stroke="#C4E4E1" strokeOpacity="0.5" />
        <text x="160" y="273" textAnchor="middle" fill="#C4E4E1">Winternitz signature</text>
        <text x="160" y="291" textAnchor="middle" fill="#6B7D78" fontSize="11">one key, one use</text>

        <text x="160" y="378" textAnchor="middle" fill="#E7F0ED">Withdraw to any address</text>
        <text x="160" y="396" textAnchor="middle" fill="#6B7D78" fontSize="11">the vault moves to a fresh key</text>
      </g>
      <g transform="translate(136 128)">
        <Mark size={48} />
      </g>
    </svg>
  );
}

const twapSecs = Math.round((Number(P.twapWindowSlots) * SLOT_SECONDS_EST) / 5) * 5;
const RULES: { text: string; value: string }[] = [
  { text: "Prices come from each token's own pool, averaged over the last half minute.", value: `${twapSecs} s average` },
  { text: "Orders fill a moment after you send them, so a single trade can't set your price.", value: `${P.minDelaySlots} slots later` },
  { text: "Open interest is capped by how deep each pool is.", value: `${Math.round(fromE9(P.oiDepthFracE9) * 100)}% of pool depth` },
  {
    text: "If a pool collapses, the market stops taking new positions and open ones settle at the pool's average price.",
    value: `${Math.round(fromE9(P.settlePriceDropE9) * 100)}% drop in 5 min`,
  },
];

/** S5 Thin markets, careful rules. The value column states the actual default parameter. */
export function ThinMarkets() {
  return (
    <section aria-labelledby="rules-title" className="border-t border-line">
      <div className="mx-auto grid max-w-[1320px] gap-12 px-5 py-24 sm:px-8 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] md:gap-20 md:py-32">
        <SectionHead id="rules-title" lines={["Thin markets,", "careful rules."]} />
        <dl>
          {RULES.map((r) => (
            <div key={r.value} className="grid grid-cols-1 gap-2 border-b border-line py-6 first:border-t sm:grid-cols-[1fr_11rem] sm:gap-8">
              <dt className="text-[16px] leading-[1.55] text-text">{r.text}</dt>
              <dd className="num font-mono text-[13px] text-ice sm:pt-1 sm:text-right">{r.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

export const LIMIT_FACTS = {
  maxCollateralSol: lamportsToSol(P.maxCollateralLamports),
};
