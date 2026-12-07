/**
 * Market discovery. Every ~3 min: pull PumpSwap candidates from GeckoTerminal (trending, top by
 * tx count / volume, new pools), then verify each one on chain. Volume-sorted lists are full of
 * wash-traded non-canonical pools, so a candidate only becomes a market if it is the canonical
 * migration pool (PDA check), WSOL-quoted, not mayhem, has sane vaults and mint, and has real
 * depth (Q_real) >= REDUCE_ONLY_QUOTE_SOL.
 */
import { maxLeverage, trendScore, type MarketStatus, type ProtocolParams } from "@thyris/core";
import type { Config } from "./config";
import { GtPriority, parseGtPools, type GeckoClient, type GtPool } from "./gecko";
import type { Logger } from "./log";
import type { MarketRepo, StoredMarket } from "./marketRepo";
import { cleanText, isOffensive } from "./offensive";
import { WSOL_MINT, canonicalPoolAddress, decodePool, validatePool, type ValidationOk } from "./pumpswap";
import type { RawAccount, Rpc } from "./rpc";
import { MarketState, type GtStats, type MarketMeta, type MarketStore } from "./state";
import { errMsg, isSolanaAddress, nowSec } from "./util";

const LISTS = {
  trending: "/networks/solana/trending_pools?include=base_token&duration=1h&page=1",
  txCount: "/networks/solana/dexes/pumpswap/pools?include=base_token&sort=h24_tx_count_desc&page=1",
  txCount2: "/networks/solana/dexes/pumpswap/pools?include=base_token&sort=h24_tx_count_desc&page=2",
  volume: "/networks/solana/dexes/pumpswap/pools?include=base_token&sort=h24_volume_usd_desc&page=1",
  newPools: "/networks/solana/new_pools?include=base_token&page=1",
} as const;

/** a market added this recently is not evicted for a better candidate */
const MIN_TENURE_SECS = 15 * 60;
/** a market below the ReduceOnly threshold this long (and unused) is dropped */
const LOW_DEPTH_DROP_SECS = 15 * 60;

export interface DiscoveryDeps {
  cfg: Config;
  params: ProtocolParams;
  rpc: Rpc;
  gecko: GeckoClient;
  store: MarketStore;
  repo: MarketRepo;
  log: Logger;
  /** mints that must stay (open Test funds positions / orders) */
  pinned: () => Set<string>;
  onAdded: (m: MarketState) => void;
  onRemoved: (mint: string) => void;
}

export function gtStatsFrom(p: GtPool): GtStats {
  return {
    priceSol: p.priceNative,
    volume1hUsd: p.volume1hUsd,
    volume24hUsd: p.volume24hUsd,
    trades1h: p.trades1h,
    trades24h: p.trades24h,
    change1h: p.change1h,
    change24h: p.change24h,
    quoteUsd: p.quoteUsd,
    at: nowSec(),
  };
}

function gtScore(p: GtPool): number {
  const usd = p.quoteUsd > 0 ? p.quoteUsd : 1;
  return trendScore(p.volume1hUsd / usd, p.trades1h, p.change1h);
}

const httpsOrNull = (u: string | null | undefined): string | null => (u && /^https:\/\/[^\s]+$/.test(u) && u.length < 1000 ? u : null);
/** Metaplex metadata links may be ipfs://; the image proxy rewrites those to the configured gateway. */
const metadataUriOrNull = (u: string | null | undefined): string | null =>
  u && /^ipfs:\/\/[^\s]+$/.test(u) && u.length < 1000 ? u : httpsOrNull(u);

export class Discovery {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private busy = false;
  /** pool address -> retry-after (unix s) and reason */
  private readonly rejected = new Map<string, { until: number; reason: string }>();
  lastRunAt = 0;
  lastOkAt = 0;
  lastErr: string | null = null;
  lastCandidates = 0;
  lastAdded = 0;
  rejectedCounts: Record<string, number> = {};

  constructor(private readonly d: DiscoveryDeps) {}

  start() {
    if (this.running) return;
    this.running = true;
    const loop = async () => {
      if (!this.running) return;
      await this.runOnce();
      if (this.running) this.timer = setTimeout(loop, this.d.cfg.discoveryMs);
    };
    void loop();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
  }

  /** Re-validate markets saved in Postgres (plus pinned ones) and bring them back without GeckoTerminal. */
  async restore(): Promise<number> {
    const pinned = [...this.d.pinned()];
    const stored = await this.d.repo.loadActive(pinned);
    let restored = 0;
    for (let i = 0; i < stored.length; i += 25) {
      const chunk = stored.slice(i, i + 25);
      const keys = chunk.flatMap((s) => [s.meta.pool, s.meta.baseVault, s.meta.quoteVault, s.meta.mint]);
      let accounts: (RawAccount | null)[];
      let slot: bigint;
      try {
        const r = await this.d.rpc.getMultipleAccounts(keys);
        accounts = r.accounts;
        slot = r.slot;
      } catch (e) {
        this.d.log.warn({ err: errMsg(e) }, "restore: rpc failed, markets come back on the next discovery run");
        continue;
      }
      for (let j = 0; j < chunk.length; j++) {
        const s = chunk[j]!;
        const v = validatePool({
          poolAddress: s.meta.pool,
          pool: accounts[j * 4] ?? null,
          baseVault: accounts[j * 4 + 1] ?? null,
          quoteVault: accounts[j * 4 + 2] ?? null,
          mint: accounts[j * 4 + 3] ?? null,
          canonicalAddress: await canonicalPoolAddress(s.meta.mint),
          expected: { baseMint: s.meta.mint, baseVault: s.meta.baseVault, quoteVault: s.meta.quoteVault },
          programId: this.d.cfg.pumpswapProgramId,
        });
        if (!v.ok) {
          if (pinned.includes(s.meta.mint)) {
            // keep it so open Test funds positions can settle; it will go to Settling as invalid
            const m = this.makeState(s.meta, "reduceOnly");
            m.poolValid = false;
            m.invalidReason = v.reason;
            this.d.store.add(m);
            this.d.onAdded(m);
            restored++;
          } else await this.d.repo.deactivate(s.meta.mint).catch(() => {});
          continue;
        }
        if (s.status === "delisted" && !pinned.includes(s.meta.mint)) continue;
        const meta: MarketMeta = { ...s.meta, supply: v.mint?.supply ?? s.meta.supply };
        const m = this.makeState(meta, this.initialStatus(v, s));
        m.backfilledAt = s.backfilledAt;
        // last known GeckoTerminal stats until the next discovery round refreshes them
        if (s.gt && !m.gt) m.gt = s.gt;
        this.seed(m, v, slot);
        this.d.store.add(m);
        this.d.onAdded(m);
        restored++;
      }
    }
    this.d.log.info({ restored, stored: stored.length }, "markets restored from database");
    return restored;
  }

  private initialStatus(v: ValidationOk, s?: StoredMarket): MarketStatus {
    if (s?.status === "settling") return "settling";
    return v.reserves.depth >= this.d.params.listMinQuoteLamports ? "active" : "reduceOnly";
  }

  private makeState(meta: MarketMeta, status: MarketStatus): MarketState {
    return new MarketState(meta, status);
  }

  private seed(m: MarketState, v: ValidationOk, slot: bigint) {
    const now = nowSec();
    m.spot = { slot, priceX18: v.reserves.priceX18, depth: v.reserves.depth, qEff: v.reserves.qEff, at: now };
    m.buf.push({ slot, priceX18: v.reserves.priceX18, depth: v.reserves.depth });
    m.layoutUnclear = v.layoutUnclear;
    m.lMax = maxLeverage(v.reserves.depth, this.d.params);
  }

  async runOnce(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.lastRunAt = nowSec();
    try {
      const pools = await this.fetchCandidates();
      this.applyStats(pools);
      await this.refreshStats(pools);
      const added = await this.admit(pools);
      await this.refreshSupply();
      this.evictStale();
      await this.d.repo.saveSnapshots(this.d.store.list()).catch((e: unknown) => this.d.log.warn({ err: errMsg(e) }, "snapshot save failed"));
      this.lastAdded = added;
      this.lastOkAt = nowSec();
      this.lastErr = null;
      this.d.log.info(
        { candidates: pools.length, added, markets: this.d.store.markets.size, rejected: this.rejectedCounts },
        "discovery run",
      );
    } catch (e) {
      this.lastErr = errMsg(e);
      this.d.log.warn({ err: this.lastErr }, "discovery run failed");
    } finally {
      this.busy = false;
    }
  }

  private async fetchCandidates(): Promise<GtPool[]> {
    const paths: string[] = [LISTS.trending, LISTS.txCount, LISTS.volume, LISTS.newPools];
    if (this.d.store.markets.size < this.d.cfg.maxMarkets / 2) paths.push(LISTS.txCount2);
    const results = await Promise.allSettled(paths.map((p) => this.d.gecko.get<unknown>(p, GtPriority.Discovery, 120_000)));
    const byAddr = new Map<string, GtPool>();
    let failures = 0;
    for (const r of results) {
      if (r.status === "rejected") {
        failures++;
        continue;
      }
      for (const p of parseGtPools(r.value)) if (!byAddr.has(p.address)) byAddr.set(p.address, p);
    }
    if (failures === results.length) throw new Error("all GeckoTerminal lists failed");
    const pools = [...byAddr.values()].filter(
      (p) => p.dex === "pumpswap" && p.quoteMint === WSOL_MINT && isSolanaAddress(p.address) && isSolanaAddress(p.baseMint),
    );
    this.lastCandidates = pools.length;
    return pools;
  }

  private applyStats(pools: GtPool[]) {
    const byPool = new Map(pools.map((p) => [p.address, p]));
    for (const m of this.d.store.list()) {
      const p = byPool.get(m.meta.pool);
      if (p) m.gt = gtStatsFrom(p);
    }
  }

  /** GeckoTerminal stats for markets that were not in any list this run (pools/multi, 30 per call). */
  private async refreshStats(seen: GtPool[]) {
    const seenSet = new Set(seen.map((p) => p.address));
    const stale = this.d.store.list().filter((m) => !seenSet.has(m.meta.pool) && (!m.gt || nowSec() - m.gt.at > 120));
    for (let i = 0; i < stale.length; i += 30) {
      const chunk = stale.slice(i, i + 30);
      try {
        const json = await this.d.gecko.get<unknown>(
          `/networks/solana/pools/multi/${chunk.map((m) => m.meta.pool).join(",")}?include=base_token`,
          GtPriority.Stats,
          120_000,
        );
        const byPool = new Map(parseGtPools(json).map((p) => [p.address, p]));
        for (const m of chunk) {
          const p = byPool.get(m.meta.pool);
          if (p) {
            m.gt = gtStatsFrom(p);
            if (!m.meta.imageSource && httpsOrNull(p.imageUrl)) m.meta.imageSource = httpsOrNull(p.imageUrl);
            if (!m.meta.migratedAt && p.createdAt) m.meta.migratedAt = p.createdAt;
          }
        }
      } catch (e) {
        this.d.log.debug({ err: errMsg(e) }, "stats refresh failed");
      }
    }
  }

  private reject(pool: string, reason: string, permanent: boolean) {
    const ttl = permanent ? 6 * 3600 : 10 * 60;
    this.rejected.set(pool, { until: nowSec() + ttl, reason });
    this.rejectedCounts[reason] = (this.rejectedCounts[reason] ?? 0) + 1;
    if (this.rejected.size > 20_000) {
      const now = nowSec();
      for (const [k, v] of this.rejected) if (v.until < now) this.rejected.delete(k);
    }
  }

  private async admit(pools: GtPool[]): Promise<number> {
    const now = nowSec();
    this.rejectedCounts = {};
    const fresh: GtPool[] = [];
    for (const p of pools) {
      if (this.d.store.get(p.baseMint)) continue;
      const r = this.rejected.get(p.address);
      if (r && r.until > now) continue;
      const canonical = await canonicalPoolAddress(p.baseMint);
      if (canonical !== p.address) {
        this.reject(p.address, "notCanonical", true);
        continue;
      }
      fresh.push(p);
    }
    if (!fresh.length) return 0;

    // step 1: pool + mint accounts; step 2: the vaults named in the pool
    const validated: { p: GtPool; v: ValidationOk; slot: bigint }[] = [];
    for (let i = 0; i < fresh.length; i += 50) {
      const chunk = fresh.slice(i, i + 50);
      const first = await this.d.rpc.getMultipleAccounts(chunk.flatMap((p) => [p.address, p.baseMint]));
      const vaultKeys: string[] = [];
      const decoded: ({ baseVault: string; quoteVault: string } | null)[] = chunk.map((_, j) => {
        const acc = first.accounts[j * 2];
        if (!acc || acc.owner !== this.d.cfg.pumpswapProgramId) return null;
        try {
          const pool = decodePool(acc.data);
          vaultKeys.push(pool.baseVault, pool.quoteVault);
          return { baseVault: pool.baseVault, quoteVault: pool.quoteVault };
        } catch {
          return null;
        }
      });
      const second = vaultKeys.length ? await this.d.rpc.getMultipleAccounts(vaultKeys) : { slot: first.slot, accounts: [] };
      let k = 0;
      for (let j = 0; j < chunk.length; j++) {
        const p = chunk[j]!;
        const dv = decoded[j];
        const baseVault = dv ? (second.accounts[k++] ?? null) : null;
        const quoteVault = dv ? (second.accounts[k++] ?? null) : null;
        const v = validatePool({
          poolAddress: p.address,
          pool: first.accounts[j * 2] ?? null,
          baseVault,
          quoteVault,
          mint: first.accounts[j * 2 + 1] ?? null,
          canonicalAddress: p.address,
          expected: dv ? { baseMint: p.baseMint, ...dv } : undefined,
          programId: this.d.cfg.pumpswapProgramId,
        });
        if (!v.ok) {
          this.reject(p.address, v.reason, v.permanent);
          continue;
        }
        if (v.reserves.depth < this.d.params.reduceOnlyQuoteLamports) {
          this.reject(p.address, "lowDepth", false);
          continue;
        }
        validated.push({ p, v, slot: second.slot < first.slot ? first.slot : second.slot });
      }
    }

    validated.sort((a, b) => gtScore(b.p) - gtScore(a.p));
    let added = 0;
    for (const { p, v, slot } of validated) {
      if (this.d.store.markets.size >= this.d.cfg.maxMarkets && !this.evictFor(gtScore(p))) break;
      const meta = this.buildMeta(p, v);
      const status = this.initialStatus(v);
      const m = this.makeState(meta, status);
      this.seed(m, v, slot);
      m.gt = gtStatsFrom(p);
      this.d.store.add(m);
      await this.d.repo.upsert(meta, status).catch((e: unknown) => this.d.log.warn({ err: errMsg(e) }, "market upsert failed"));
      this.d.onAdded(m);
      added++;
      this.d.log.info({ mint: meta.mint, symbol: meta.symbol, depthSol: Number(v.reserves.depth) / 1e9, status }, "market added");
    }
    return added;
  }

  private buildMeta(p: GtPool, v: ValidationOk): MarketMeta {
    const onchain = v.mint?.metadata ?? null;
    const name = cleanText(onchain?.name || p.name || "", 64) || p.baseMint.slice(0, 6);
    const symbol = cleanText(onchain?.symbol || p.symbol || "", 16) || name.slice(0, 8);
    return {
      mint: p.baseMint,
      pool: p.address,
      baseVault: v.pool.baseVault,
      quoteVault: v.pool.quoteVault,
      baseTokenProgram: v.mint?.program ?? "",
      decimals: v.mint?.decimals ?? 6,
      supply: v.mint?.supply ?? 0n,
      symbol,
      name,
      imageSource: httpsOrNull(p.imageUrl),
      metadataUri: metadataUriOrNull(onchain?.uri),
      imageHidden: this.d.cfg.hideOffensive && isOffensive(name, symbol, p.name, p.symbol),
      migratedAt: p.createdAt,
      addedAt: nowSec(),
    };
  }

  /** Drop the weakest unpinned market if `score` beats it. */
  private evictFor(score: number): boolean {
    const pinned = this.d.pinned();
    const now = nowSec();
    let weakest: MarketState | null = null;
    for (const m of this.d.store.list()) {
      if (pinned.has(m.mint) || now - m.meta.addedAt < MIN_TENURE_SECS) continue;
      if (!weakest || m.score < weakest.score) weakest = m;
    }
    if (!weakest || weakest.score * 1.2 >= score) return false;
    this.remove(weakest.mint, "evicted");
    return true;
  }

  private remove(mint: string, why: string) {
    this.d.store.remove(mint);
    this.d.onRemoved(mint);
    void this.d.repo.deactivate(mint).catch(() => {});
    this.d.log.info({ mint, why }, "market removed");
  }

  /** delisted markets and markets stuck below the ReduceOnly threshold leave the set */
  private evictStale() {
    const pinned = this.d.pinned();
    const now = nowSec();
    for (const m of this.d.store.list()) {
      if (pinned.has(m.mint)) continue;
      if (m.status === "delisted") this.remove(m.mint, "delisted");
      else if (m.lowDepthSince !== null && now - m.lowDepthSince > LOW_DEPTH_DROP_SECS) this.remove(m.mint, "lowDepth");
    }
  }

  /** burns (boost buy-and-burn) shrink supply; keep market caps honest */
  private async refreshSupply() {
    const ms = this.d.store.list();
    for (let i = 0; i < ms.length; i += 100) {
      const chunk = ms.slice(i, i + 100);
      try {
        const r = await this.d.rpc.getMultipleAccounts(chunk.map((m) => m.mint));
        chunk.forEach((m, j) => {
          const a = r.accounts[j];
          if (a && a.data.length >= 82) m.meta.supply = a.data.readBigUInt64LE(36);
        });
      } catch (e) {
        this.d.log.debug({ err: errMsg(e) }, "supply refresh failed");
      }
    }
  }
}
