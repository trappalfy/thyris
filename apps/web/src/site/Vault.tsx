import { CHAINS, SALT_LEN, SIG_LEN, W_MAX, deriveKey, findSalt, sign, verify } from "@thyris/pq";
import { sha256 } from "@noble/hashes/sha2.js";
import { ButtonLink } from "@/ui/Button";
import { Reveal } from "@/ui/Reveal";

const te = new TextEncoder();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/**
 * A real Winternitz signature over a fixed example message, made with the same code the app signs
 * withdrawals with (packages/pq, byte-identical to solana-winternitz 0.3.0). No withdrawal has happened
 * on chain yet, so the plate says EXAMPLE SIGNATURE.
 */
function exampleSignature() {
  const epoch = 6n; // the seventh key
  const key = deriveKey(sha256(te.encode("thyris example secret")), sha256(te.encode("thyris example vault")), epoch);
  const digest = sha256(te.encode("thyris example withdrawal"));
  const sig = sign(key, digest);
  const { x } = findSalt(key, digest);
  return {
    digits: Array.from(x),
    valid: verify(key.pk, digest, sig),
    hex: hex(sig.subarray(SALT_LEN, SALT_LEN + 48)).match(/.{8}/g)!,
    keyNo: Number(epoch) + 1,
  };
}

const CELL_W = 10;
const CELL_H = 12;
const GAP_Y = 4;

function Chains({ digits }: { digits: number[] }) {
  const w = 500;
  const step = (w - CELL_W) / (CHAINS - 1);
  const rows = W_MAX;
  const h = rows * (CELL_H + GAP_Y) - GAP_Y;
  const cells = [];
  for (let c = 0; c < CHAINS; c++) {
    const n = digits[c] ?? 0;
    for (let r = 0; r < rows; r++) {
      const x = c * step;
      const y = h - (r + 1) * CELL_H - r * GAP_Y;
      if (r < n) {
        const top = r === n - 1;
        cells.push(<rect key={`${c}-${r}`} x={x} y={y} width={CELL_W} height={CELL_H} fill={top ? "#C4E4E1" : "#F6EEE6"} fillOpacity={top ? 1 : 0.32 + (r / rows) * 0.62} />);
      } else {
        cells.push(<rect key={`${c}-${r}`} x={x + 0.5} y={y + 0.5} width={CELL_W - 1} height={CELL_H - 1} fill="none" stroke="#1F302C" />);
      }
    }
  }
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label={`${CHAINS} hash chains, each revealed between 0 and ${W_MAX} steps`}>
      {cells}
    </svg>
  );
}

/** "A vault with two keys." (§3.6) on the one tonal change of the page. */
export function Vault() {
  const s = exampleSignature();
  return (
    <section id="vault" className="sec vault-sec" aria-labelledby="vault-title">
      <div className="sec-in vault-grid">
        <Reveal className="vault-copy">
          <h2 id="vault-title" className="h2 display">
            A vault with two keys.
          </h2>
          <p className="lead">
            Your wallet signs trades, so trading feels like any Solana app. Taking margin out of the vault needs a second key: a one-time
            hash-based signature (Winternitz). Hash-based signatures are among the schemes expected to hold up against quantum computers, and
            each key is used only once.
          </p>
          <dl className="vault-honest">
            <div>
              <dt>What it protects</dt>
              <dd>Withdrawals from your vault.</dd>
            </div>
            <div>
              <dt>What it doesn&apos;t</dt>
              <dd>Your wallet, your trades, or Solana&apos;s own signatures. The signature code has not been reviewed by an outside firm yet.</dd>
            </div>
          </dl>
          <ButtonLink variant="quiet" href="/docs/vault">
            How the vault works
          </ButtonLink>
        </Reveal>
        <Reveal className="plate" delay={120}>
          <i className="a" />
          <i className="b" />
          <i className="c" />
          <i className="d" />
          <div className="plate-h label">
            <span>EXAMPLE SIGNATURE</span>
            <span>WINTERNITZ · ONE-TIME KEY</span>
          </div>
          <div className="plate-viz">
            <Chains digits={s.digits} />
          </div>
          <div className="plate-axis label">
            <span>
              {CHAINS} CHAINS · {SIG_LEN} BYTES
            </span>
            <span>BAR = HOW FAR A CHAIN IS REVEALED</span>
          </div>
          <p className="plate-hex num" aria-hidden="true">{s.hex.join(" ")}</p>
          <dl className="plate-rows">
            <div>
              <dt>Signed by</dt>
              <dd className="num">one-time key {s.keyNo}</dd>
            </div>
            <div>
              <dt>Signature check</dt>
              <dd className={`num ${s.valid ? "up" : "down"}`}>{s.valid ? "valid" : "invalid"}</dd>
            </div>
            <div>
              <dt>Next withdrawal</dt>
              <dd className="num">key {s.keyNo + 1}, ready</dd>
            </div>
          </dl>
        </Reveal>
      </div>
    </section>
  );
}
