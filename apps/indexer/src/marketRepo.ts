import type { MarketStatus } from "@thyris/core";
import type { Db } from "./db";
import type { GtStats, MarketMeta, MarketState } from "./state";

export interface StoredMarket {
  meta: MarketMeta;
  status: MarketStatus;
  backfilledAt: number | null;
  /** last GeckoTerminal stats, restored so a restart does not show zero volume */
  gt?: GtStats | null;
}

export interface MarketRepo {
  upsert(meta: MarketMeta, status: MarketStatus): Promise<void>;
  loadActive(extraMints?: string[]): Promise<StoredMarket[]>;
  deactivate(mint: string): Promise<void>;
  saveStatus(mint: string, status: MarketStatus, reason: string): Promise<void>;
  saveSnapshots(markets: MarketState[]): Promise<void>;
  markBackfilled(mint: string, at: number): Promise<void>;
}

export class PgMarketRepo implements MarketRepo {
  constructor(private readonly db: Db) {}

  async upsert(m: MarketMeta, status: MarketStatus) {
    await this.db.query(
      `INSERT INTO markets (mint, pool, base_vault, quote_vault, base_token_program, decimals, supply, symbol, name,
         image_source, metadata_uri, image_hidden, migrated_at, status, active, added_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,TRUE,$15,$15)
       ON CONFLICT (mint) DO UPDATE SET pool = EXCLUDED.pool, base_vault = EXCLUDED.base_vault,
         quote_vault = EXCLUDED.quote_vault, base_token_program = EXCLUDED.base_token_program,
         decimals = EXCLUDED.decimals, supply = EXCLUDED.supply, symbol = EXCLUDED.symbol, name = EXCLUDED.name,
         image_source = EXCLUDED.image_source, metadata_uri = EXCLUDED.metadata_uri, image_hidden = EXCLUDED.image_hidden,
         migrated_at = GREATEST(markets.migrated_at, EXCLUDED.migrated_at), status = EXCLUDED.status, active = TRUE,
         updated_at = EXCLUDED.updated_at`,
      [
        m.mint,
        m.pool,
        m.baseVault,
        m.quoteVault,
        m.baseTokenProgram,
        m.decimals,
        m.supply.toString(),
        m.symbol,
        m.name,
        m.imageSource,
        m.metadataUri,
        m.imageHidden,
        m.migratedAt,
        status,
        m.addedAt,
      ],
    );
  }

  async loadActive(extraMints: string[] = []): Promise<StoredMarket[]> {
    const r = await this.db.query("SELECT * FROM markets WHERE active OR mint = ANY($1::text[])", [extraMints]);
    return r.rows.map((x) => ({
      meta: {
        mint: x.mint,
        pool: x.pool,
        baseVault: x.base_vault,
        quoteVault: x.quote_vault,
        baseTokenProgram: x.base_token_program,
        decimals: Number(x.decimals),
        supply: BigInt(x.supply),
        symbol: x.symbol,
        name: x.name,
        imageSource: x.image_source,
        metadataUri: x.metadata_uri,
        imageHidden: Boolean(x.image_hidden),
        migratedAt: Number(x.migrated_at),
        addedAt: Number(x.added_at),
      },
      status: x.status as MarketStatus,
      backfilledAt: x.backfilled_at == null ? null : Number(x.backfilled_at),
      gt: parseGt(x.gt_stats),
    }));
  }

  async deactivate(mint: string) {
    await this.db.query("UPDATE markets SET active = FALSE, updated_at = $2 WHERE mint = $1", [mint, Math.floor(Date.now() / 1000)]);
  }

  async saveStatus(mint: string, status: MarketStatus, reason: string) {
    await this.db.query("UPDATE markets SET status = $2, status_reason = $3, updated_at = $4 WHERE mint = $1", [
      mint,
      status,
      reason,
      Math.floor(Date.now() / 1000),
    ]);
  }

  async saveSnapshots(markets: MarketState[]) {
    const rows = markets.filter((m) => m.spot);
    if (!rows.length) return;
    const values: unknown[] = [];
    const tuples = rows.map((m, i) => {
      const b = i * 7;
      values.push(
        m.mint,
        m.spot!.slot.toString(),
        m.spot!.priceX18.toString(),
        m.spot!.qEff.toString(),
        m.spot!.depth.toString(),
        m.meta.supply.toString(),
        m.gt ? JSON.stringify(m.gt) : null,
      );
      return `($${b + 1},$${b + 2}::bigint,$${b + 3}::numeric,$${b + 4}::numeric,$${b + 5}::numeric,$${b + 6}::numeric,$${b + 7}::jsonb)`;
    });
    await this.db.query(
      `UPDATE markets AS m SET last_slot = v.slot, last_price_x18 = v.price, last_q_eff = v.qeff, last_depth = v.depth,
         supply = v.supply, gt_stats = COALESCE(v.gt, m.gt_stats), updated_at = ${Math.floor(Date.now() / 1000)}
       FROM (VALUES ${tuples.join(",")}) AS v(mint, slot, price, qeff, depth, supply, gt) WHERE m.mint = v.mint`,
      values,
    );
  }

  async markBackfilled(mint: string, at: number) {
    await this.db.query("UPDATE markets SET backfilled_at = $2 WHERE mint = $1", [mint, at]);
  }
}

const GT_KEYS = ["priceSol", "volume1hUsd", "volume24hUsd", "trades1h", "trades24h", "change1h", "change24h", "quoteUsd", "at"] as const;

/** Validate a stored gt_stats blob; anything malformed is dropped (GeckoTerminal refills it). */
export function parseGt(v: unknown): GtStats | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  for (const k of GT_KEYS) if (typeof o[k] !== "number" || !Number.isFinite(o[k])) return null;
  return Object.fromEntries(GT_KEYS.map((k) => [k, o[k]])) as unknown as GtStats;
}

export class MemoryMarketRepo implements MarketRepo {
  rows = new Map<string, StoredMarket & { active: boolean }>();
  async upsert(meta: MarketMeta, status: MarketStatus) {
    this.rows.set(meta.mint, { meta, status, backfilledAt: this.rows.get(meta.mint)?.backfilledAt ?? null, active: true });
  }
  async loadActive(extra: string[] = []) {
    return [...this.rows.values()].filter((r) => r.active || extra.includes(r.meta.mint));
  }
  async deactivate(mint: string) {
    const r = this.rows.get(mint);
    if (r) r.active = false;
  }
  async saveStatus(mint: string, status: MarketStatus) {
    const r = this.rows.get(mint);
    if (r) r.status = status;
  }
  async saveSnapshots(markets: MarketState[]) {
    for (const m of markets) {
      const r = this.rows.get(m.mint);
      if (r && m.gt) r.gt = m.gt;
    }
  }
  async markBackfilled(mint: string, at: number) {
    const r = this.rows.get(mint);
    if (r) r.backfilledAt = at;
  }
}
