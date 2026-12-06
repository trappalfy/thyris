/**
 * Phase 0 backtest data fetch (read-only). Resume-safe: every phase caches to tools/backtest/data/.
 *
 *   tsx src/fetch.ts            # all phases: discover -> verify -> select -> candles
 *   tsx src/fetch.ts discover   # GeckoTerminal candidate lists + on-chain verification
 *   tsx src/fetch.ts select     # choose the universe (data/universe.json)
 *   tsx src/fetch.ts candles    # 5m x 30 d and 1m x 3 d per pool (data/candles/<pool>.json)
 *
 * Env: GT_GAP_MS (default 7600 ms between GeckoTerminal calls, i.e. <= 8/min),
 *      CALL_BUDGET (candle calls, default 700), SOLANA_RPC_URL.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchCandles, gt, gtCalls } from "./lib/gt";
import {
  PUMPSWAP,
  WSOL,
  canonicalPool,
  decodePool,
  getMultipleAccounts,
  mintDecimals,
  poolAuthority,
  tokenAmount,
} from "./lib/solana";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DATA = join(ROOT, "data");
const CANDLES = join(DATA, "candles");
mkdirSync(CANDLES, { recursive: true });

const log = (s: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
const readJson = <T>(f: string): T => JSON.parse(readFileSync(f, "utf8"));
function writeJson(f: string, v: unknown) {
  const tmp = f + ".tmp";
  writeFileSync(tmp, JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
  renameSync(tmp, f);
}

// ------------------------------------------------------------------ discover

export interface Candidate {
  pool: string;
  baseMint: string;
  quoteMint: string;
  name: string;
  createdAt: number; // unix s
  reserveUsd: number;
  volH24Usd: number;
  txH24: number;
  chgH24: number;
  chgH6: number;
  priceNative: number;
  sources: string[];
}

function toCandidate(item: any, source: string): Candidate | null {
  const a = item?.attributes;
  const r = item?.relationships;
  if (!a || !r) return null;
  const dex = r.dex?.data?.id;
  if (dex !== "pumpswap") return null;
  const id = (x: any) => String(x?.data?.id ?? "").replace(/^solana_/, "");
  return {
    pool: a.address,
    baseMint: id(r.base_token),
    quoteMint: id(r.quote_token),
    name: a.name ?? "",
    createdAt: Math.floor(Date.parse(a.pool_created_at) / 1000) || 0,
    reserveUsd: Number(a.reserve_in_usd ?? 0),
    volH24Usd: Number(a.volume_usd?.h24 ?? 0),
    txH24: Number(a.transactions?.h24?.buys ?? 0) + Number(a.transactions?.h24?.sells ?? 0),
    chgH24: Number(a.price_change_percentage?.h24 ?? 0),
    chgH6: Number(a.price_change_percentage?.h6 ?? 0),
    priceNative: Number(a.base_token_price_native_currency ?? 0),
    sources: [source],
  };
}

async function discover() {
  const f = join(DATA, "candidates.json");
  if (existsSync(f)) {
    log(`candidates cached (${f})`);
    return readJson<Candidate[]>(f);
  }
  const lists: [string, string][] = [];
  for (let pg = 1; pg <= 10; pg++) lists.push([`vol${pg}`, `/networks/solana/dexes/pumpswap/pools?page=${pg}&sort=h24_volume_usd_desc`]);
  for (let pg = 1; pg <= 4; pg++) lists.push([`tx${pg}`, `/networks/solana/dexes/pumpswap/pools?page=${pg}&sort=h24_tx_count_desc`]);
  for (let pg = 1; pg <= 4; pg++) lists.push([`tr24h${pg}`, `/networks/solana/trending_pools?page=${pg}&duration=24h`]);
  for (let pg = 1; pg <= 2; pg++) lists.push([`tr6h${pg}`, `/networks/solana/trending_pools?page=${pg}&duration=6h`]);
  const byPool = new Map<string, Candidate>();
  const gtCache = join(DATA, "gt-lists.json");
  const cachedGt: Candidate[] | null = existsSync(gtCache) ? readJson<Candidate[]>(gtCache) : null;
  if (cachedGt) for (const c of cachedGt) byPool.set(c.pool, c);
  else for (const [tag, path] of lists) {
    try {
      const j = await gt<any>(path);
      let n = 0;
      for (const it of j?.data ?? []) {
        const c = toCandidate(it, tag);
        if (!c) continue;
        n++;
        const prev = byPool.get(c.pool);
        if (prev) prev.sources.push(tag);
        else byPool.set(c.pool, c);
      }
      log(`discover ${tag}: ${n} pumpswap pools (total ${byPool.size})`);
    } catch (e) {
      log(`discover ${tag} failed: ${(e as Error).message}`);
    }
  }
  if (!cachedGt) writeJson(gtCache, [...byPool.values()]);
  // Second source: DexPaprika keyless pool search (first page only, pools >= 1 h old). The liquidity sort
  // surfaces older deep pools the GT volume lists miss. Liquidity figures there are unreliable; we
  // only take addresses and re-verify everything on chain.
  for (const order of ["liquidity_usd", "volume_usd_24h", "txns_24h"]) {
    try {
      const res = await fetch(
        `https://api.dexpaprika.com/networks/solana/pools/search?dex_name=PumpSwap&order_by=${order}&sort=desc&limit=100`,
      );
      const j: any = await res.json();
      let n = 0;
      for (const it of j?.results ?? []) {
        if (it.dex_id !== "pumpswap") continue;
        const toks: string[] = (it.tokens ?? []).map((t: any) => t.id);
        const tag = `dp_${order}`;
        const prev = byPool.get(it.id);
        if (prev) {
          prev.sources.push(tag);
          continue;
        }
        n++;
        byPool.set(it.id, {
          pool: it.id,
          baseMint: "", // filled from chain
          quoteMint: toks.includes(WSOL) ? WSOL : (toks[1] ?? ""),
          name: "",
          createdAt: Math.floor(Date.parse(it.created_at) / 1000) || 0,
          reserveUsd: Number(it.liquidity_usd ?? 0),
          volH24Usd: Number(it.volume_usd_24h ?? 0),
          txH24: Number(it.transactions_24h ?? 0),
          chgH24: Number(it.price_change_percentage_24h ?? 0),
          chgH6: Number(it.price_change_percentage_6h ?? 0),
          priceNative: 0,
          sources: [tag],
        });
      }
      log(`discover dexpaprika ${order}: ${n} new pumpswap pools (total ${byPool.size})`);
      await new Promise((r) => setTimeout(r, 7000));
    } catch (e) {
      log(`discover dexpaprika ${order} failed: ${(e as Error).message}`);
    }
  }
  const out = [...byPool.values()];
  writeJson(f, out);
  return out;
}

// ------------------------------------------------------------------ verify

export interface VerifiedPool extends Candidate {
  ok: boolean;
  reject?: string;
  slot?: number;
  snapshotTs?: number;
  decimals?: number;
  baseRaw?: string;
  quoteVaultLamports?: string;
  vqrLamports?: string;
  feesWaitingLamports?: string;
  qEffSol?: number;
  qRealSol?: number;
  boostSol?: number;
  /** spot SOL per whole token from Q_eff/B */
  pNow?: number;
  accountLen?: number;
}

async function verify(cands: Candidate[]): Promise<VerifiedPool[]> {
  const f = join(DATA, "verified.json");
  if (existsSync(f)) {
    log(`verified cached (${f})`);
    return readJson<VerifiedPool[]>(f);
  }
  const { accounts } = await getMultipleAccounts(cands.map((c) => c.pool));
  const out: VerifiedPool[] = [];
  const need: { v: VerifiedPool; base: string; quote: string; mint: string }[] = [];
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i]!;
    const a = accounts[i];
    const v: VerifiedPool = { ...c, ok: false };
    out.push(v);
    if (!a) { v.reject = "missing"; continue; }
    if (a.owner !== PUMPSWAP) { v.reject = "owner"; continue; }
    const p = decodePool(a.data);
    if (!p) { v.reject = "discriminator"; continue; }
    v.accountLen = p.len;
    if (p.quoteMint !== WSOL) { v.reject = "quoteNotWsol"; continue; }
    if (p.isMayhem) { v.reject = "mayhem"; continue; }
    if (p.index !== 0 || p.creator !== poolAuthority(p.baseMint)) { v.reject = "nonCanonical"; continue; }
    if (canonicalPool(p.baseMint) !== c.pool) { v.reject = "pdaMismatch"; continue; }
    if (c.baseMint && c.baseMint !== p.baseMint) { v.reject = "gtBaseMismatch"; continue; }
    v.baseMint = p.baseMint;
    v.vqrLamports = p.vqr.toString();
    v.feesWaitingLamports = (p.protocolFees + p.creatorFees).toString();
    need.push({ v, base: p.baseVault, quote: p.quoteVault, mint: p.baseMint });
  }
  const keys = need.flatMap((n) => [n.base, n.quote, n.mint]);
  const { slot, accounts: acc } = await getMultipleAccounts(keys);
  const ts = Math.floor(Date.now() / 1000);
  for (let i = 0; i < need.length; i++) {
    const { v } = need[i]!;
    const b = acc[3 * i], q = acc[3 * i + 1], m = acc[3 * i + 2];
    if (!b || !q || !m) { v.reject = "vaultMissing"; continue; }
    const B = tokenAmount(b.data);
    const Q = tokenAmount(q.data);
    const dec = mintDecimals(m.data);
    const vqr = BigInt(v.vqrLamports!);
    const fees = BigInt(v.feesWaitingLamports!);
    const qEff = Q + vqr;
    const qReal = Q - fees;
    v.slot = slot;
    v.snapshotTs = ts;
    v.decimals = dec;
    v.baseRaw = B.toString();
    v.quoteVaultLamports = Q.toString();
    v.qEffSol = Number(qEff) / 1e9;
    v.qRealSol = Number(qReal) / 1e9;
    v.boostSol = Number(qEff - qReal) / 1e9;
    v.pNow = B > 0n ? (Number(qEff) / 1e9) / (Number(B) / 10 ** dec) : 0;
    v.ok = true;
  }
  writeJson(f, out);
  const rej = new Map<string, number>();
  for (const v of out) if (!v.ok) rej.set(v.reject ?? "?", (rej.get(v.reject ?? "?") ?? 0) + 1);
  log(`verified: ${out.filter((v) => v.ok).length}/${out.length} ok; rejects ${JSON.stringify(Object.fromEntries(rej))}`);
  return out;
}

// ------------------------------------------------------------------ select

export interface UniversePool extends VerifiedPool {
  group: "established" | "young" | "collapsing";
  estCalls: number;
}
export interface Universe {
  nowTs: number;
  since5m: number;
  since1m: number;
  pools: UniversePool[];
}

const DAY = 86400;
function estCalls(ageS: number): number {
  const a5 = Math.min(ageS, 30 * DAY);
  const a1 = Math.min(ageS, 3 * DAY);
  return Math.max(1, Math.ceil(a5 / (1000 * 300))) + Math.max(1, Math.ceil(a1 / (1000 * 60)));
}

function select(ver: VerifiedPool[]): Universe {
  const f = join(DATA, "universe.json");
  if (existsSync(f)) {
    log(`universe cached (${f})`);
    return readJson<Universe>(f);
  }
  const nowTs = Math.max(...ver.filter((v) => v.ok).map((v) => v.snapshotTs!));
  const budget = Number(process.env.CALL_BUDGET || 700);
  const ok = ver.filter((v) => v.ok);
  const age = (v: VerifiedPool) => nowTs - v.createdAt;
  // wash-trading filter: canonical pools only (done), plus volume must be plausible against depth
  const score = (v: VerifiedPool) => Math.log1p(v.volH24Usd) + 0.5 * Math.log1p(v.txH24);
  const established = ok.filter((v) => age(v) >= 7 * DAY && v.qRealSol! >= 120).sort((a, b) => score(b) - score(a));
  const young = ok.filter((v) => age(v) < 7 * DAY && age(v) >= 3600 && v.qRealSol! >= 120).sort((a, b) => score(b) - score(a));
  // Pools trending in the lists but now thin or falling hard: the closest we get to dead/rugged pools.
  // Rank by implied Q_real 24 h ago (constant product: Q_eff ~ sqrt(p)), so we prefer pools that were
  // plausibly listable (>= 120 SOL) before collapsing. A few never-listable post-migration dumps are kept as controls.
  const pastQReal = (v: VerifiedPool) => v.qEffSol! / Math.sqrt(Math.max(1e-4, 1 + v.chgH24 / 100)) - v.boostSol!;
  const collapsingAll = ok.filter(
    (v) => age(v) >= 3600 && !established.includes(v) && !young.includes(v) && (v.qRealSol! < 120 || v.chgH24 <= -50),
  );
  const collapsing = collapsingAll.filter((v) => pastQReal(v) >= 120).sort((a, b) => pastQReal(b) - pastQReal(a));
  const controls = collapsingAll.filter((v) => pastQReal(v) < 120).sort((a, b) => score(b) - score(a));
  // young pools that collapsed today also count as "collapsing" for reporting, but they are already in `young`
  const picked = new Map<string, UniversePool>();
  let calls = 0;
  const queue: [VerifiedPool, UniversePool["group"]][] = [];
  const groups: [VerifiedPool[], UniversePool["group"], number][] = [
    [established, "established", 26],
    [young, "young", 30],
    [collapsing, "collapsing", 16],
    [controls, "collapsing", 3],
  ];
  // interleave so a cut budget still leaves a mix
  const idx = groups.map(() => 0);
  const cnt = groups.map(() => 0);
  for (let round = 0; round < 40; round++)
    groups.forEach(([arr, g, n], gi) => {
      if (cnt[gi]! < n && idx[gi]! < arr.length) {
        queue.push([arr[idx[gi]!]!, g]);
        idx[gi]!++;
        cnt[gi]!++;
      }
    });
  for (const [v, group] of queue) {
    if (picked.has(v.pool)) continue;
    const c = estCalls(age(v));
    if (calls + c > budget) continue;
    picked.set(v.pool, { ...v, group, estCalls: c });
    calls += c;
  }
  const pools = [...picked.values()];
  const u: Universe = { nowTs, since5m: nowTs - 30 * DAY, since1m: nowTs - 3 * DAY, pools };
  writeJson(f, u);
  const g = (x: string) => pools.filter((p) => p.group === x).length;
  log(`universe: ${pools.length} pools (established ${g("established")}, young ${g("young")}, collapsing ${g("collapsing")}), est. ${calls} candle calls`);
  log(`  available: established ${established.length}, young ${young.length}, collapsing ${collapsing.length}, controls ${controls.length}`);
  return u;
}

// ------------------------------------------------------------------ candles

export interface PoolCandles {
  pool: string;
  baseMint: string;
  m5: number[][];
  m1: number[][];
  m5Done: boolean;
  m1Done: boolean;
  calls: number;
}

async function candles(u: Universe) {
  let i = 0;
  const t0 = Date.now();
  // FETCH_PRIORITY=1: cheap and meme-like pools first (collapsing, young, then established by age), so a
  // time cut drops the oldest low-activity pools. FETCH_DEADLINE (unix s): start no new pool after it.
  const rank = { collapsing: 0, young: 1, established: 2 } as const;
  const order = process.env.FETCH_PRIORITY
    ? [...u.pools].sort((a, b) => rank[a.group] - rank[b.group] || b.createdAt - a.createdAt)
    : u.pools;
  const deadline = Number(process.env.FETCH_DEADLINE || 0);
  for (const p of order) {
    i++;
    if (deadline && Date.now() / 1000 > deadline) {
      log(`deadline reached: stopping before ${p.pool.slice(0, 4)}… (${u.pools.length - i + 1} pools not started)`);
      break;
    }
    const f = join(CANDLES, `${p.pool}.json`);
    const cur: PoolCandles = existsSync(f)
      ? readJson<PoolCandles>(f)
      : { pool: p.pool, baseMint: p.baseMint, m5: [], m1: [], m5Done: false, m1Done: false, calls: 0 };
    if (cur.m5Done && cur.m1Done) continue;
    const since5 = Math.max(u.since5m, p.createdAt - 300);
    const since1 = Math.max(u.since1m, p.createdAt - 60);
    if (!cur.m5Done) {
      const r = await fetchCandles(p.pool, p.baseMint, 5, since5, u.nowTs, log);
      cur.m5 = r.candles;
      cur.m5Done = true;
      cur.calls += r.calls;
      writeJson(f, cur);
    }
    if (!cur.m1Done) {
      const r = await fetchCandles(p.pool, p.baseMint, 1, since1, u.nowTs, log);
      cur.m1 = r.candles;
      cur.m1Done = true;
      cur.calls += r.calls;
      writeJson(f, cur);
    }
    const mins = ((Date.now() - t0) / 60000).toFixed(1);
    log(`${i}/${u.pools.length} ${p.pool.slice(0, 4)}… [${p.group}] 5m=${cur.m5.length} 1m=${cur.m1.length} calls=${cur.calls} (gt total ${gtCalls}, ${mins} min)`);
  }
  log("candles done");
}

// ------------------------------------------------------------------ PumpSwap fee tiers (pump_fees FeeConfig)

export interface FeeTier {
  mcapSol: number;
  lpBps: number;
  protocolBps: number;
  creatorBps: number;
  totalBps: number;
}

/** FeeConfig PDA ["fee_config", pAMM] under pfee…: disc, bump, admin, flat_fees, vec<FeeTier>, … (idl/pump_fees.json) */
async function feeTiers() {
  const f = join(DATA, "fee-tiers.json");
  if (existsSync(f)) return readJson<{ slot: number; flatBps: number; tiers: FeeTier[] }>(f);
  const { slot, accounts } = await getMultipleAccounts(["5PHirr8joyTMp9JMm6nW7hNDVyEYdkzDqazxPD7RaTjx"]);
  const d = accounts[0]!.data;
  let o = 8 + 1 + 32;
  const flat = [d.readBigUInt64LE(o), d.readBigUInt64LE(o + 8), d.readBigUInt64LE(o + 16)].map(Number);
  o += 24;
  const n = d.readUInt32LE(o);
  o += 4;
  const tiers: FeeTier[] = [];
  for (let i = 0; i < n; i++) {
    const lo = d.readBigUInt64LE(o), hi = d.readBigUInt64LE(o + 8);
    const thr = (hi << 64n) + lo;
    const lp = Number(d.readBigUInt64LE(o + 16)), pr = Number(d.readBigUInt64LE(o + 24)), cr = Number(d.readBigUInt64LE(o + 32));
    tiers.push({ mcapSol: Number(thr) / 1e9, lpBps: lp, protocolBps: pr, creatorBps: cr, totalBps: lp + pr + cr });
    o += 40;
  }
  const out = { slot, flatBps: flat[0]! + flat[1]! + flat[2]!, tiers };
  writeJson(f, out);
  log(`fee tiers: ${tiers.length} (flat ${out.flatBps} bps) ${tiers.map((t) => `${t.mcapSol}:${t.totalBps}`).join(" ")}`);
  return out;
}

// ------------------------------------------------------------------ main

const phase = process.argv[2] ?? "all";
if (phase === "fees") {
  await feeTiers();
  process.exit(0);
}
const cands = await discover();
if (phase === "discover") {
  await verify(cands);
  process.exit(0);
}
const ver = await verify(cands);
const u = select(ver);
await feeTiers();
if (phase === "select") process.exit(0);
await candles(u);
