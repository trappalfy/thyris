/**
 * GeckoTerminal public API client: one shared throttle (<= 8 calls/min) with backoff on 429.
 * Docs: docs/phase0/pumpswap.md §9.
 */
const BASE = "https://api.geckoterminal.com/api/v2";
// Start at <= 8 calls/min; every 429 widens the gap by 0.5 s (up to 15 s), so the client settles just
// under whatever the public limit is that hour.
let gapMs = Number(process.env.GT_GAP_MS || 7600);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let last = 0;
export let gtCalls = 0;

export class GtError extends Error {
  constructor(
    public status: number,
    msg: string,
  ) {
    super(msg);
  }
}

export async function gt<T = any>(path: string): Promise<T> {
  let backoff = 20_000;
  for (let attempt = 0; attempt < 8; attempt++) {
    const wait = last + gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    gtCalls++;
    let res: Response;
    try {
      res = await fetch(BASE + path, { headers: { accept: "application/json;version=20230302" } });
    } catch (e) {
      await sleep(10_000);
      continue;
    }
    if (res.status === 429) {
      gapMs = Math.min(gapMs + 500, 15_000);
      process.stderr.write(`[gt] 429, backing off ${backoff / 1000}s, gap now ${gapMs} ms\n`);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 240_000);
      continue;
    }
    if (res.status >= 500) {
      await sleep(15_000);
      continue;
    }
    const text = await res.text();
    if (!res.ok) throw new GtError(res.status, `${res.status} ${path}: ${text.slice(0, 200)}`);
    return JSON.parse(text) as T;
  }
  throw new GtError(0, `retries exhausted: ${path}`);
}

export type Candle = [number, number, number, number, number, number]; // ts, o, h, l, c, volume(USD)

/**
 * Page backwards through ohlcv/minute until `sinceTs`. Returns candles ascending by ts, deduped.
 * `aggregate` 1 or 5. Prices are in SOL per whole base token (currency=token, token=<base mint>).
 */
export async function fetchCandles(
  pool: string,
  baseMint: string,
  aggregate: 1 | 5,
  sinceTs: number,
  beforeTs: number,
  log?: (s: string) => void,
): Promise<{ candles: Candle[]; calls: number; reachedStart: boolean }> {
  const all = new Map<number, Candle>();
  let before = beforeTs;
  let calls = 0;
  let reachedStart = false;
  for (let page = 0; page < 40; page++) {
    const q = `/networks/solana/pools/${pool}/ohlcv/minute?aggregate=${aggregate}&limit=1000&before_timestamp=${before}&currency=token&token=${baseMint}`;
    let j: any;
    try {
      j = await gt(q);
    } catch (e) {
      if (e instanceof GtError && (e.status === 404 || e.status === 401 || e.status === 400)) {
        log?.(`  ${e.message}`);
        reachedStart = true;
        break;
      }
      throw e;
    }
    calls++;
    const list: Candle[] = j?.data?.attributes?.ohlcv_list ?? [];
    if (list.length === 0) {
      reachedStart = true;
      break;
    }
    let minTs = Infinity;
    for (const c of list) {
      all.set(c[0], c);
      if (c[0] < minTs) minTs = c[0];
    }
    if (minTs <= sinceTs || list.length < 1000) {
      reachedStart = true;
      break;
    }
    before = minTs;
  }
  const candles = [...all.values()].filter((c) => c[0] >= sinceTs).sort((a, b) => a[0] - b[0]);
  return { candles, calls, reachedStart };
}
