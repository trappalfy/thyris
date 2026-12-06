/**
 * Price loop (~1 s). One getMultipleAccounts per 33 markets (pool, base vault, quote vault) at a
 * single context slot; each read becomes a core PriceSample (slot, priceX18 on Q_eff, depth = Q_real)
 * in the market's PriceBuffer. Then: oracle via `readOracle`, status via `nextMarketStatus`,
 * L_max from depth, candles from spot, throttled `price` stream messages, and the paper engine tick.
 */
import {
  maxLeverage,
  nextMarketStatus,
  readOracle,
  type ProtocolParams,
} from "@thyris/core";
import type { StreamHub } from "./bus";
import type { CandleService } from "./candleService";
import type { Logger } from "./log";
import type { MarketRepo } from "./marketRepo";
import type { PaperEngine } from "./paper";
import { validatePool } from "./pumpswap";
import type { RawAccount, Rpc } from "./rpc";
import type { MarketState, MarketStore } from "./state";
import { errMsg, nowSec } from "./util";

const MARKETS_PER_CALL = 33;
/** consecutive invalid reads before a pool counts as invalid (guards against one bad RPC answer) */
const INVALID_STREAK = 5;

export interface PriceLoopDeps {
  params: ProtocolParams;
  rpc: Rpc;
  store: MarketStore;
  candles: CandleService;
  hub: StreamHub | null;
  paper: PaperEngine | null;
  repo: MarketRepo | null;
  log: Logger;
  programId: string;
  tickMs: number;
}

export class PriceLoop {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  ticks = 0;
  lastTickAt = 0;
  lastOkAt = 0;
  lastDurationMs = 0;
  lastErr: string | null = null;
  failedChunks = 0;

  constructor(private readonly d: PriceLoopDeps) {}

  start() {
    if (this.running) return;
    this.running = true;
    const loop = async () => {
      if (!this.running) return;
      const started = Date.now();
      await this.tickOnce();
      if (!this.running) return;
      this.timer = setTimeout(loop, Math.max(50, this.d.tickMs - (Date.now() - started)));
    };
    void loop();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
  }

  async tickOnce() {
    const started = Date.now();
    this.ticks++;
    const markets = this.d.store.list();
    let anyOk = markets.length === 0;
    for (let i = 0; i < markets.length; i += MARKETS_PER_CALL) {
      const chunk = markets.slice(i, i + MARKETS_PER_CALL);
      try {
        const r = await this.d.rpc.getMultipleAccounts(chunk.flatMap((m) => [m.meta.pool, m.meta.baseVault, m.meta.quoteVault]));
        this.d.store.observeSlot(r.slot);
        chunk.forEach((m, j) => this.apply(m, r.slot, r.accounts[j * 3] ?? null, r.accounts[j * 3 + 1] ?? null, r.accounts[j * 3 + 2] ?? null));
        anyOk = true;
      } catch (e) {
        this.failedChunks++;
        this.lastErr = errMsg(e);
        this.d.log.warn({ err: this.lastErr }, "price chunk failed");
      }
    }
    this.lastTickAt = nowSec();
    this.lastDurationMs = Date.now() - started;
    if (!anyOk) return;
    this.lastOkAt = nowSec();
    if (markets.length === 0) {
      // keep the slot moving for Test funds TTLs even with no markets
      try {
        this.d.store.observeSlot(await this.d.rpc.getSlot());
      } catch {
        /* next tick */
      }
    }
    this.d.store.updatedAt = nowSec();
    if (this.d.paper && this.d.store.slot > 0n) {
      try {
        this.d.paper.tick(this.d.store.slot);
      } catch (e) {
        this.d.log.error({ err: errMsg(e) }, "paper tick failed");
      }
    }
  }

  private apply(
    m: MarketState,
    slot: bigint,
    pool: RawAccount | null,
    baseVault: RawAccount | null,
    quoteVault: RawAccount | null,
  ) {
    const p = this.d.params;
    const now = nowSec();
    const v = validatePool({
      poolAddress: m.meta.pool,
      pool,
      baseVault,
      quoteVault,
      expected: { baseMint: m.meta.mint, baseVault: m.meta.baseVault, quoteVault: m.meta.quoteVault },
      programId: this.d.programId,
    });
    if (!v.ok && v.unclear) {
      // I1: a layout we cannot read is ReduceOnly (as update_market_status decides), never Settling
      m.invalidStreak = 0;
      m.invalidReason = v.reason;
      m.layoutUnclear = true;
    } else if (!v.ok) {
      m.invalidStreak++;
      m.invalidReason = v.reason;
      if (m.invalidStreak >= INVALID_STREAK && m.poolValid) {
        m.poolValid = false;
        this.d.log.warn({ mint: m.mint, reason: v.reason }, "pool no longer valid");
      }
    } else {
      m.invalidStreak = 0;
      m.invalidReason = null;
      m.layoutUnclear = v.layoutUnclear;
      const r = v.reserves;
      m.spot = { slot, priceX18: r.priceX18, depth: r.depth, qEff: r.qEff, at: now };
      m.buf.push({ slot, priceX18: r.priceX18, depth: r.depth });
    }

    const oracle = readOracle(m.buf, slot, p) ?? null;
    m.oracle = oracle;
    m.oracleSlot = slot;
    if (oracle) m.pushHistory(slot, oracle);
    m.lMax = maxLeverage(m.depthSafe(), p);
    if (m.depthSafe() < p.reduceOnlyQuoteLamports) m.lowDepthSince ??= now;
    else m.lowDepthSince = null;

    // status: needs history unless the pool itself went bad
    if (oracle || !m.poolValid) {
      const oi = this.d.paper?.oiFor(m.mint) ?? { longNotional: 0n, shortNotional: 0n };
      const last = m.buf.latest();
      const next = nextMarketStatus(
        {
          status: m.status,
          adminReduceOnly: m.layoutUnclear,
          slotNow: slot,
          lastSampleSlot: last?.slot ?? 0n,
          priceX18: oracle?.twap.priceX18 ?? last?.priceX18 ?? 0n,
          depthSafe: oracle?.depthSafe ?? 0n,
          twapDepth: oracle?.twap.depth ?? 0n,
          history: m.history,
          poolValid: m.poolValid,
          oiLong: oi.longNotional,
          oiShort: oi.shortNotional,
        },
        p,
      );
      if (next.status !== m.status) {
        this.d.log.info({ mint: m.mint, symbol: m.meta.symbol, from: m.status, to: next.status, reason: next.reason }, "market status");
        m.status = next.status;
        m.statusReason = next.reason;
        m.statusChangedAt = now;
        void this.d.repo?.saveStatus(m.mint, next.status, next.reason).catch(() => {});
      }
    }

    if (v.ok) {
      const priceSol = m.priceSol();
      this.d.candles.onPrice(m.mint, now, priceSol);
      const hub = this.d.hub;
      const ch = `price:${m.mint}` as const;
      if (hub && hub.hasSubscribers(ch) && Date.now() - m.lastPriceSentAt >= 950) {
        m.lastPriceSentAt = Date.now();
        const usd = this.d.store.usd();
        hub.publish(ch, { type: "price", mint: m.mint, priceSol, priceUsd: priceSol * usd, slot: Number(slot), t: now });
      }
    }
  }
}
