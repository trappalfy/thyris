import { TF_SECONDS, TIMEFRAMES, type Candle, type Timeframe } from "@thyris/core";
import type { Db } from "./db";

export const bucketStart = (t: number, tf: Timeframe): number => Math.floor(t / TF_SECONDS[tf]) * TF_SECONDS[tf];

/**
 * Live OHLC for one market across all timeframes, built from spot ticks (price in SOL per whole
 * token) plus swap volume in SOL. Each bucket opens at the previous close while ticks are continuous.
 */
export class CandleBook {
  readonly current = new Map<Timeframe, Candle>();
  readonly dirty = new Set<Timeframe>();
  /** candles that closed since the last flush */
  readonly closed: { tf: Timeframe; candle: Candle }[] = [];

  /** returns the timeframes whose current candle changed */
  onPrice(t: number, price: number): Timeframe[] {
    if (!(price > 0) || !Number.isFinite(price)) return [];
    const changed: Timeframe[] = [];
    for (const tf of TIMEFRAMES) {
      const start = bucketStart(t, tf);
      const cur = this.current.get(tf);
      if (!cur || cur.t !== start) {
        if (cur && start < cur.t) continue; // clock went backwards; ignore
        if (cur) this.closed.push({ tf, candle: { ...cur } });
        // continuity only across adjacent buckets
        const open = cur && start - cur.t === TF_SECONDS[tf] ? cur.c : price;
        this.current.set(tf, { t: start, o: open, h: Math.max(open, price), l: Math.min(open, price), c: price, v: 0 });
      } else {
        if (price > cur.h) cur.h = price;
        if (price < cur.l) cur.l = price;
        cur.c = price;
      }
      this.dirty.add(tf);
      changed.push(tf);
    }
    return changed;
  }

  onVolume(t: number, sol: number): Timeframe[] {
    if (!(sol > 0)) return [];
    // a swap can land before the first tick of a new bucket: roll over at the last close
    const c1 = this.current.get("1m");
    if (c1 && c1.t < bucketStart(t, "1m")) this.onPrice(t, c1.c);
    const changed: Timeframe[] = [];
    for (const tf of TIMEFRAMES) {
      const cur = this.current.get(tf);
      if (!cur || cur.t !== bucketStart(t, tf)) continue;
      cur.v += sol;
      this.dirty.add(tf);
      changed.push(tf);
    }
    return changed;
  }

  /** take everything that needs persisting */
  drain(): { tf: Timeframe; candle: Candle }[] {
    const out = this.closed.splice(0);
    for (const tf of this.dirty) {
      const c = this.current.get(tf);
      if (c) out.push({ tf, candle: { ...c } });
    }
    this.dirty.clear();
    return out;
  }
}

/** Aggregate candles of a smaller timeframe into `tf` buckets (input any order). */
export function aggregate(candles: Candle[], tf: Timeframe): Candle[] {
  const sorted = [...candles].sort((a, b) => a.t - b.t);
  const out: Candle[] = [];
  for (const c of sorted) {
    const t = bucketStart(c.t, tf);
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, c.h);
      last.l = Math.min(last.l, c.l);
      last.c = c.c;
      last.v += c.v;
    } else out.push({ t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v });
  }
  return out;
}

/** Merge a live candle over a stored one for the same bucket. */
export function mergeCandle(stored: Candle, live: Candle): Candle {
  return {
    t: stored.t,
    o: stored.o,
    h: Math.max(stored.h, live.h),
    l: Math.min(stored.l, live.l),
    c: live.c,
    v: Math.max(stored.v, live.v),
  };
}

export interface CandleRow {
  mint: string;
  tf: Timeframe;
  candle: Candle;
}

export interface CandleRepo {
  /** newest `limit` candles, ascending by t */
  list(mint: string, tf: Timeframe, limit: number): Promise<Candle[]>;
  /** live upsert: keep stored open, extend high/low, latest close, max volume */
  upsertLive(rows: CandleRow[]): Promise<void>;
  /** backfill upsert: external history; never shrinks what we already have */
  upsertBackfill(rows: CandleRow[]): Promise<void>;
  latestT(mint: string, tf: Timeframe): Promise<number | null>;
  /** close of the latest candle at or before `t` (within `window` seconds), per mint */
  closesAt(tf: Timeframe, t: number, window: number): Promise<Map<string, number>>;
}

const num = (v: unknown) => Number(v);

export class PgCandleRepo implements CandleRepo {
  constructor(private readonly db: Db) {}

  async list(mint: string, tf: Timeframe, limit: number): Promise<Candle[]> {
    const r = await this.db.query(
      "SELECT t, o, h, l, c, v FROM candles WHERE mint = $1 AND tf = $2 ORDER BY t DESC LIMIT $3",
      [mint, tf, limit],
    );
    return r.rows.map((x) => ({ t: num(x.t), o: num(x.o), h: num(x.h), l: num(x.l), c: num(x.c), v: num(x.v) })).reverse();
  }

  private async upsert(rows: CandleRow[], conflictSql: string) {
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const values: unknown[] = [];
      const tuples = chunk.map((r, j) => {
        const b = j * 8;
        values.push(r.mint, r.tf, r.candle.t, r.candle.o, r.candle.h, r.candle.l, r.candle.c, r.candle.v);
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8})`;
      });
      await this.db.query(`INSERT INTO candles (mint, tf, t, o, h, l, c, v) VALUES ${tuples.join(",")} ${conflictSql}`, values);
    }
  }

  async upsertLive(rows: CandleRow[]) {
    if (!rows.length) return;
    // dedupe (mint, tf, t): a single INSERT cannot touch the same row twice
    const m = new Map<string, CandleRow>();
    for (const r of rows) m.set(`${r.mint}|${r.tf}|${r.candle.t}`, r);
    await this.upsert(
      [...m.values()],
      `ON CONFLICT (mint, tf, t) DO UPDATE SET h = GREATEST(candles.h, EXCLUDED.h), l = LEAST(candles.l, EXCLUDED.l),
       c = EXCLUDED.c, v = GREATEST(candles.v, EXCLUDED.v)`,
    );
  }

  async upsertBackfill(rows: CandleRow[]) {
    if (!rows.length) return;
    const m = new Map<string, CandleRow>();
    for (const r of rows) m.set(`${r.mint}|${r.tf}|${r.candle.t}`, r);
    await this.upsert(
      [...m.values()],
      `ON CONFLICT (mint, tf, t) DO UPDATE SET o = EXCLUDED.o, h = GREATEST(candles.h, EXCLUDED.h),
       l = LEAST(candles.l, EXCLUDED.l), v = GREATEST(candles.v, EXCLUDED.v)`,
    );
  }

  async latestT(mint: string, tf: Timeframe): Promise<number | null> {
    const r = await this.db.query("SELECT max(t) AS t FROM candles WHERE mint = $1 AND tf = $2", [mint, tf]);
    return r.rows[0]?.t == null ? null : num(r.rows[0].t);
  }

  async closesAt(tf: Timeframe, t: number, window: number): Promise<Map<string, number>> {
    const r = await this.db.query(
      "SELECT DISTINCT ON (mint) mint, c FROM candles WHERE tf = $1 AND t <= $2 AND t > $3 ORDER BY mint, t DESC",
      [tf, t, t - window],
    );
    return new Map(r.rows.map((x) => [String(x.mint), num(x.c)]));
  }
}

/** In-memory repo for tests and for running without Postgres. */
export class MemoryCandleRepo implements CandleRepo {
  readonly rows = new Map<string, Candle>();
  private key = (mint: string, tf: Timeframe, t: number) => `${mint}|${tf}|${t}`;

  async list(mint: string, tf: Timeframe, limit: number) {
    const out: Candle[] = [];
    for (const [k, c] of this.rows) if (k.startsWith(`${mint}|${tf}|`)) out.push({ ...c });
    return out.sort((a, b) => a.t - b.t).slice(-limit);
  }
  async upsertLive(rows: CandleRow[]) {
    for (const r of rows) {
      const k = this.key(r.mint, r.tf, r.candle.t);
      const s = this.rows.get(k);
      this.rows.set(k, s ? mergeCandle(s, r.candle) : { ...r.candle });
    }
  }
  async upsertBackfill(rows: CandleRow[]) {
    for (const r of rows) {
      const k = this.key(r.mint, r.tf, r.candle.t);
      const s = this.rows.get(k);
      this.rows.set(
        k,
        s
          ? { ...s, o: r.candle.o, h: Math.max(s.h, r.candle.h), l: Math.min(s.l, r.candle.l), v: Math.max(s.v, r.candle.v) }
          : { ...r.candle },
      );
    }
  }
  async latestT(mint: string, tf: Timeframe) {
    const l = await this.list(mint, tf, 1);
    return l[0]?.t ?? null;
  }
  async closesAt(tf: Timeframe, t: number, window: number) {
    const best = new Map<string, Candle>();
    for (const [k, c] of this.rows) {
      const [mint, ktf] = k.split("|");
      if (ktf !== tf || c.t > t || c.t <= t - window) continue;
      const b = best.get(mint!);
      if (!b || c.t > b.t) best.set(mint!, c);
    }
    return new Map([...best].map(([m, c]) => [m, c.c]));
  }
}
