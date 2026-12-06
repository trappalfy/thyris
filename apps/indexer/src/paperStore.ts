import type { PaperTrade } from "@thyris/core";
import type { Db } from "./db";
import type { Logger } from "./log";
import type { LoadedAccount, Order, PaperStore, PaperWrite, Pos } from "./paper";
import { errMsg, sleep } from "./util";

const big = (v: unknown): bigint => BigInt(String(v));
const bigOrNull = (v: unknown): bigint | null => (v === null || v === undefined ? null : BigInt(String(v)));
const n = (v: unknown): number => Number(v);

/**
 * Postgres write-through store for Test funds. Writes are queued and applied in order, one
 * transaction per batch; a failed batch is retried with back-off so the DB converges with memory.
 */
export class PgPaperStore implements PaperStore {
  private queue: PaperWrite[] = [];
  private running = false;
  private idle: Promise<void> = Promise.resolve();
  lastErr: string | null = null;
  lastOkAt = 0;

  constructor(
    private readonly db: Db,
    private readonly log: Logger,
  ) {}

  get backlog() {
    return this.queue.length;
  }

  write(ops: PaperWrite[]) {
    this.queue.push(...ops);
    if (!this.running) this.idle = this.run();
  }

  /** resolves when everything queued so far is written (or gave up) */
  async drain() {
    await this.idle;
  }

  private async run() {
    this.running = true;
    let attempt = 0;
    try {
      while (this.queue.length) {
        const batch = this.queue.slice(0, 500);
        try {
          await this.apply(batch);
          this.queue.splice(0, batch.length);
          this.lastErr = null;
          this.lastOkAt = Math.floor(Date.now() / 1000);
          attempt = 0;
        } catch (e) {
          this.lastErr = errMsg(e);
          attempt++;
          this.log.error({ err: this.lastErr, attempt, backlog: this.queue.length }, "paper store write failed");
          if (attempt >= 20) {
            this.log.error({ dropped: batch.length }, "paper store giving up on batch");
            this.queue.splice(0, batch.length);
            attempt = 0;
          } else await sleep(Math.min(30_000, 500 * 2 ** attempt));
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async apply(ops: PaperWrite[]) {
    const c = await this.db.connect();
    try {
      await c.query("BEGIN");
      for (const op of ops) {
        switch (op.t) {
          case "account":
            await c.query(
              `INSERT INTO paper_accounts (owner, balance, created_at, updated_at) VALUES ($1,$2,$3,$4)
               ON CONFLICT (owner) DO UPDATE SET balance = EXCLUDED.balance, updated_at = EXCLUDED.updated_at`,
              [op.owner, op.balance.toString(), op.createdAt, op.now],
            );
            break;
          case "reset":
            await c.query("DELETE FROM paper_positions WHERE owner = $1", [op.owner]);
            await c.query("DELETE FROM paper_orders WHERE owner = $1", [op.owner]);
            await c.query("DELETE FROM paper_trades WHERE owner = $1", [op.owner]);
            await c.query(
              `INSERT INTO paper_accounts (owner, balance, created_at, updated_at) VALUES ($1,$2,$3,$3)
               ON CONFLICT (owner) DO UPDATE SET balance = EXCLUDED.balance, updated_at = EXCLUDED.updated_at`,
              [op.owner, op.balance.toString(), op.now],
            );
            break;
          case "position": {
            const p = op.pos;
            await c.query(
              `INSERT INTO paper_positions (id, owner, mint, symbol, side, leverage, size, entry_price_x18, collateral,
                 initial_collateral, entry_notional, borrow_index_x18, l_max, decimals, tp, sl, opened_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
               ON CONFLICT (id) DO UPDATE SET leverage = EXCLUDED.leverage, size = EXCLUDED.size,
                 entry_price_x18 = EXCLUDED.entry_price_x18, collateral = EXCLUDED.collateral,
                 initial_collateral = EXCLUDED.initial_collateral, entry_notional = EXCLUDED.entry_notional,
                 borrow_index_x18 = EXCLUDED.borrow_index_x18, l_max = EXCLUDED.l_max, tp = EXCLUDED.tp, sl = EXCLUDED.sl`,
              [
                p.id,
                p.owner,
                p.mint,
                p.symbol,
                p.state.side,
                p.leverage,
                p.state.size.toString(),
                p.state.entryPriceX18.toString(),
                p.state.collateral.toString(),
                p.state.initialCollateral.toString(),
                p.state.entryNotional.toString(),
                p.state.borrowIndexX18.toString(),
                Number(p.lMax),
                p.decimals,
                p.tp?.toString() ?? null,
                p.sl?.toString() ?? null,
                p.openedAt,
              ],
            );
            break;
          }
          case "positionDelete":
            await c.query("DELETE FROM paper_positions WHERE id = $1", [op.id]);
            break;
          case "order": {
            const o = op.order;
            await c.query(
              `INSERT INTO paper_orders (id, owner, mint, symbol, kind, side, collateral, leverage, price_x18, tp, sl,
                 reduce_only, created_slot, created_at, state, reason, position_id, fraction_e9, decimals, updated_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
               ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, reason = EXCLUDED.reason,
                 position_id = EXCLUDED.position_id, updated_at = EXCLUDED.updated_at`,
              [
                o.id,
                o.owner,
                o.mint,
                o.symbol,
                o.kind,
                o.side,
                o.collateral.toString(),
                o.leverage,
                o.priceX18.toString(),
                o.tp?.toString() ?? null,
                o.sl?.toString() ?? null,
                o.reduceOnly,
                o.createdSlot.toString(),
                o.createdAt,
                o.state,
                o.reason,
                o.positionId,
                o.fractionE9?.toString() ?? null,
                o.decimals,
                o.updatedAt,
              ],
            );
            break;
          }
          case "trade": {
            const t = op.trade;
            await c.query(
              `INSERT INTO paper_trades (id, owner, mint, symbol, side, action, reason, price_sol, size_tokens, pnl_sol, fees_sol, at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (id) DO NOTHING`,
              [t.id, op.owner, t.mint, t.symbol, t.side, t.action, t.reason, t.priceSol, t.sizeTokens, t.pnlSol, t.feesSol, t.at],
            );
            break;
          }
          case "pool":
            await c.query(
              `INSERT INTO paper_pool (id, borrow_index_x18, last_accrual, updated_at) VALUES (1,$1,$2,$2)
               ON CONFLICT (id) DO UPDATE SET borrow_index_x18 = EXCLUDED.borrow_index_x18,
                 last_accrual = EXCLUDED.last_accrual, updated_at = EXCLUDED.updated_at`,
              [op.borrowIndexX18.toString(), op.lastAccrual],
            );
            break;
        }
      }
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  async loadAccount(owner: string): Promise<LoadedAccount | null> {
    const acc = await this.db.query("SELECT owner, balance, created_at FROM paper_accounts WHERE owner = $1", [owner]);
    const row = acc.rows[0];
    if (!row) return null;
    const [pos, orders, trades] = await Promise.all([
      this.db.query("SELECT * FROM paper_positions WHERE owner = $1", [owner]),
      this.db.query(
        `(SELECT * FROM paper_orders WHERE owner = $1 AND state = 'pending')
         UNION ALL (SELECT * FROM paper_orders WHERE owner = $1 AND state <> 'pending' ORDER BY updated_at DESC LIMIT 50)`,
        [owner],
      ),
      this.db.query("SELECT * FROM paper_trades WHERE owner = $1 ORDER BY at DESC, id LIMIT 100", [owner]),
    ]);
    return {
      owner,
      balance: big(row.balance),
      createdAt: n(row.created_at),
      positions: pos.rows.map(
        (r): Pos => ({
          id: r.id,
          owner: r.owner,
          mint: r.mint,
          symbol: r.symbol,
          decimals: n(r.decimals),
          leverage: n(r.leverage),
          lMax: BigInt(r.l_max),
          state: {
            side: r.side,
            size: big(r.size),
            entryPriceX18: big(r.entry_price_x18),
            collateral: big(r.collateral),
            initialCollateral: big(r.initial_collateral),
            entryNotional: big(r.entry_notional),
            borrowIndexX18: big(r.borrow_index_x18),
          },
          tp: bigOrNull(r.tp),
          sl: bigOrNull(r.sl),
          openedAt: n(r.opened_at),
        }),
      ),
      orders: orders.rows.map(
        (r): Order => ({
          id: r.id,
          owner: r.owner,
          mint: r.mint,
          symbol: r.symbol,
          decimals: n(r.decimals),
          kind: r.kind,
          side: r.side,
          collateral: big(r.collateral),
          leverage: n(r.leverage),
          priceX18: big(r.price_x18),
          tp: bigOrNull(r.tp),
          sl: bigOrNull(r.sl),
          reduceOnly: Boolean(r.reduce_only),
          createdSlot: big(r.created_slot),
          createdAt: n(r.created_at),
          state: r.state,
          reason: r.reason,
          positionId: r.position_id,
          fractionE9: bigOrNull(r.fraction_e9),
          updatedAt: n(r.updated_at),
        }),
      ),
      trades: trades.rows.map(
        (r): PaperTrade => ({
          id: r.id,
          mint: r.mint,
          symbol: r.symbol,
          side: r.side,
          action: r.action,
          reason: r.reason,
          priceSol: n(r.price_sol),
          sizeTokens: n(r.size_tokens),
          pnlSol: r.pnl_sol === null ? null : n(r.pnl_sol),
          feesSol: n(r.fees_sol),
          at: n(r.at),
        }),
      ),
    };
  }

  async activeOwners(): Promise<string[]> {
    const r = await this.db.query(
      "SELECT owner FROM paper_positions UNION SELECT owner FROM paper_orders WHERE state = 'pending'",
    );
    return r.rows.map((x) => String(x.owner));
  }

  async loadPool() {
    const r = await this.db.query("SELECT borrow_index_x18, last_accrual FROM paper_pool WHERE id = 1");
    const row = r.rows[0];
    return row ? { borrowIndexX18: big(row.borrow_index_x18), lastAccrual: n(row.last_accrual) } : null;
  }
}

/** In-memory store (tests, or running without Postgres). Keeps the same semantics as PgPaperStore. */
export class MemoryPaperStore implements PaperStore {
  accounts = new Map<string, { balance: bigint; createdAt: number }>();
  positions = new Map<string, Pos>();
  orders = new Map<string, Order>();
  trades = new Map<string, { owner: string; trade: PaperTrade }>();
  pool: { borrowIndexX18: bigint; lastAccrual: number } | null = null;
  writes = 0;

  write(ops: PaperWrite[]) {
    for (const op of ops) {
      this.writes++;
      switch (op.t) {
        case "account":
          this.accounts.set(op.owner, { balance: op.balance, createdAt: this.accounts.get(op.owner)?.createdAt ?? op.createdAt });
          break;
        case "reset":
          for (const [id, p] of this.positions) if (p.owner === op.owner) this.positions.delete(id);
          for (const [id, o] of this.orders) if (o.owner === op.owner) this.orders.delete(id);
          for (const [id, t] of this.trades) if (t.owner === op.owner) this.trades.delete(id);
          this.accounts.set(op.owner, { balance: op.balance, createdAt: op.now });
          break;
        case "position":
          this.positions.set(op.pos.id, { ...op.pos, state: { ...op.pos.state } });
          break;
        case "positionDelete":
          this.positions.delete(op.id);
          break;
        case "order":
          this.orders.set(op.order.id, { ...op.order });
          break;
        case "trade":
          this.trades.set(op.trade.id, { owner: op.owner, trade: { ...op.trade } });
          break;
        case "pool":
          this.pool = { borrowIndexX18: op.borrowIndexX18, lastAccrual: op.lastAccrual };
          break;
      }
    }
  }

  async loadAccount(owner: string): Promise<LoadedAccount | null> {
    const a = this.accounts.get(owner);
    if (!a) return null;
    return {
      owner,
      balance: a.balance,
      createdAt: a.createdAt,
      positions: [...this.positions.values()].filter((p) => p.owner === owner).map((p) => ({ ...p, state: { ...p.state } })),
      orders: [...this.orders.values()].filter((o) => o.owner === owner).map((o) => ({ ...o })),
      trades: [...this.trades.values()].filter((t) => t.owner === owner).map((t) => t.trade).sort((x, y) => y.at - x.at),
    };
  }

  async activeOwners() {
    const s = new Set<string>();
    for (const p of this.positions.values()) s.add(p.owner);
    for (const o of this.orders.values()) if (o.state === "pending") s.add(o.owner);
    return [...s];
  }

  async loadPool() {
    return this.pool;
  }
}
