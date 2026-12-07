/**
 * Thyris indexer: PumpSwap market discovery, live prices, candles, trends, REST + WS API and the
 * Test funds paper-trading engine. Read-only on chain: no keys, no transactions.
 */
import type { MarketSummary, StreamMessage } from "@thyris/core";
import { Redis } from "ioredis";
import { buildApi, buildPoolStats } from "./api";
import { Backfill } from "./backfill";
import { StreamHub } from "./bus";
import { CandleService } from "./candleService";
import { PgCandleRepo } from "./candles";
import { loadConfig } from "./config";
import { createDb, migrate } from "./db";
import { Discovery } from "./discovery";
import { GeckoClient } from "./gecko";
import { Health, ago } from "./health";
import { ImageProxy } from "./images";
import { Leader } from "./leader";
import { createLogger } from "./log";
import { PgMarketRepo } from "./marketRepo";
import { PaperEngine } from "./paper";
import { PgPaperStore } from "./paperStore";
import { PriceLoop } from "./prices";
import { Rpc } from "./rpc";
import { SolUsdFeed } from "./solusd";
import { MarketStore } from "./state";
import { SwapStream } from "./swaps";
import { Trends } from "./trends";
import { errMsg, nowSec } from "./util";

const cfg = loadConfig();
const log = createLogger(cfg.logLevel);
const startedAt = nowSec();
if (cfg.marketSource !== "geckoterminal")
  log.warn({ marketSource: cfg.marketSource }, "only the geckoterminal market source is implemented; using it");

async function connectRedis(url: string | undefined): Promise<{ pub: Redis; sub: Redis } | null> {
  if (!url) return null;
  const pub = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 2, enableOfflineQueue: true, connectTimeout: 3000 });
  pub.on("error", () => {});
  try {
    await pub.connect();
    await pub.ping();
    const sub = pub.duplicate();
    sub.on("error", () => {});
    await sub.connect();
    return { pub, sub };
  } catch (e) {
    log.warn({ err: errMsg(e) }, "redis unavailable, running single-instance");
    pub.disconnect();
    return null;
  }
}

async function main() {
  const db = createDb(cfg.databaseUrl);
  await migrate(db, log);
  const redis = await connectRedis(cfg.redisUrl);

  const rpc = new Rpc(cfg.rpcUrl, cfg.rpcRps, log);
  const gecko = new GeckoClient(cfg.geckoCallsPerMin, log);
  const store = new MarketStore();
  const hub = new StreamHub(log, redis?.pub, redis?.sub);
  const candleRepo = new PgCandleRepo(db);
  const candles = new CandleService(candleRepo, hub, log);
  const marketRepo = new PgMarketRepo(db);
  const paperStore = new PgPaperStore(db, log);

  let poolDirty = true;
  const paper = new PaperEngine({
    params: cfg.params,
    testBalance: cfg.testBalanceLamports,
    poolEquity: cfg.paperPoolEquityLamports,
    store: paperStore,
    markets: {
      get: (mint) => {
        const m = store.get(mint);
        return m ? { mint, symbol: m.meta.symbol, decimals: m.meta.decimals, status: m.status, lMax: m.lMax, oracle: m.oracle } : undefined;
      },
    },
    events: {
      accountChanged: (owner) => {
        const ch = `account:${owner}` as const;
        if (!hub.hasSubscribers(ch)) return;
        const account = paper.cachedAccount(owner);
        if (account) hub.publish(ch, { type: "account", account });
      },
      fill: (owner, orderId, ok, reason) => hub.publish(`account:${owner}`, { type: "fill", owner, orderId, ok, reason }),
      poolChanged: () => (poolDirty = true),
    },
  });

  const trends = new Trends(store, candleRepo, hub, cfg.publicUrl, log);
  const backfill = new Backfill(gecko, candleRepo, marketRepo, store, log);
  const swaps = cfg.swapStream ? new SwapStream(cfg.wsUrl, store, candles, log, cfg.maxLogSubs, cfg.pumpswapProgramId) : null;
  const solusd = new SolUsdFeed(rpc, cfg.pythSolUsdAccount, log, (price) => {
    store.solUsd = price;
    hub.publish("solUsd", { type: "solUsd", price });
  });
  const discovery = new Discovery({
    cfg,
    params: cfg.params,
    rpc,
    gecko,
    store,
    repo: marketRepo,
    log,
    pinned: () => paper.mintsInUse(),
    onAdded: (m) => {
      void backfill.maybeQueue(m.mint);
      swaps?.sync();
    },
    onRemoved: (mint) => {
      candles.drop(mint);
      swaps?.sync();
    },
  });
  const prices = new PriceLoop({
    params: cfg.params,
    rpc,
    store,
    candles,
    hub,
    paper,
    repo: marketRepo,
    log,
    programId: cfg.pumpswapProgramId,
    tickMs: cfg.priceTickMs,
  });
  const images = new ImageProxy(cfg.imgCacheDir, log, cfg.ipfsGateways, (mint) => {
    const m = store.get(mint);
    return m ? { imageUrl: m.meta.imageSource, metadataUri: m.meta.metadataUri } : null;
  });

  // ------------------------------------------------------------ standby cache (Redis followers)
  let followerItems: MarketSummary[] = [];
  hub.onMessage = (channel, raw) => {
    if (leader.isLeader) return;
    try {
      const m = JSON.parse(raw) as StreamMessage;
      if (m.type === "markets") followerItems = m.items;
      else if (m.type === "solUsd") store.solUsd = m.price;
      else if (m.type === "hello" || m.type === "price") store.observeSlot(BigInt(m.slot));
    } catch {
      /* ignore */
    }
    void channel;
  };

  // ------------------------------------------------------------ health
  const health = new Health(db, redis?.pub ?? null, () => (leader.isLeader ? "leader" : "standby"));
  health.keeperWatch = Boolean(cfg.perpsProgramId);
  const warming = () => nowSec() - startedAt < 120;
  health.add("Price feed", () => {
    if (!leader.isLeader) return { ok: false, detail: "standby instance" };
    const age = prices.lastOkAt ? nowSec() - prices.lastOkAt : Infinity;
    const n = store.markets.size;
    return {
      ok: age <= 10 && n > 0,
      detail: n === 0 ? (warming() ? "starting, no markets yet" : "no markets") : `${n} markets, read ${ago(prices.lastOkAt, nowSec())}, tick ${prices.lastDurationMs} ms`,
      at: prices.lastOkAt || undefined,
    };
  });
  health.add("Solana RPC", () => {
    const s = rpc.stats;
    const age = s.lastOkAt ? nowSec() - s.lastOkAt : Infinity;
    return {
      ok: age <= 15,
      detail: `last ok ${ago(s.lastOkAt, nowSec())}, ${s.lastLatencyMs} ms, ${s.rateLimited} rate-limited since start`,
      at: s.lastOkAt || undefined,
    };
  });
  health.add("Swap stream", () => {
    if (!swaps) return { ok: true, detail: "disabled, volume from GeckoTerminal" };
    const live = swaps.liveCount;
    const wanted = swaps.wanted;
    const ok = swaps.connected && (wanted === 0 || live * 2 >= wanted);
    const fallback = wanted - live > 0 ? `, ${wanted - live} on GeckoTerminal stats` : "";
    return {
      ok: ok || (warming() && swaps.connected),
      detail: swaps.connected ? `${live}/${wanted} pools, last swap ${ago(swaps.lastSwapAt, nowSec())}${fallback}` : "reconnecting",
      at: swaps.lastMessageAt || undefined,
    };
  });
  health.add("SOL/USD", () => {
    const age = solusd.age();
    return {
      ok: age <= 120,
      detail: solusd.price ? `$${solusd.price.toFixed(2)}, published ${age} s ago` : "waiting for Pyth",
      at: solusd.publishTime || undefined,
    };
  });
  health.add("Market data", () => {
    const s = gecko.stats;
    const age = s.lastOkAt ? nowSec() - s.lastOkAt : Infinity;
    return {
      ok: age <= 15 * 60 || (warming() && s.calls === 0) || (warming() && s.rateLimited > 0),
      detail: `GeckoTerminal last ok ${ago(s.lastOkAt, nowSec())}, ${s.queued} queued, ${s.rateLimited} rate-limited, backfill ${backfill.pending} pending`,
      at: s.lastOkAt || undefined,
    };
  });
  health.add("Test funds", () => {
    if (!leader.isLeader) return { ok: false, detail: "standby instance" };
    const age = paper.lastTickAt ? nowSec() - paper.lastTickAt : Infinity;
    const backlog = paperStore.backlog;
    return {
      ok: age <= 10 && !paperStore.lastErr,
      detail: paperStore.lastErr
        ? `storage error, ${backlog} writes queued`
        : `${paper.openPositions} positions, ${paper.pendingOrders} pending orders, tick ${ago(paper.lastTickAt, nowSec())}`,
      at: paper.lastTickAt || undefined,
    };
  });

  // ------------------------------------------------------------ loops (leader only)
  let poolTimer: NodeJS.Timeout | null = null;
  let loopsStarted = false;
  const startLoops = async () => {
    if (loopsStarted) return;
    loopsStarted = true;
    gecko.start();
    await paper.init();
    solusd.start();
    await discovery.restore().catch((e: unknown) => log.warn({ err: errMsg(e) }, "restore failed"));
    for (const m of store.list()) void backfill.maybeQueue(m.mint);
    candles.start();
    prices.start();
    swaps?.start();
    discovery.start();
    trends.start();
    // borrow index moves every second while anything is locked; broadcast at most every 5 s
    poolTimer = setInterval(() => {
      if (!poolDirty && paper.pool().locked === 0n) return;
      poolDirty = false;
      if (hub.hasSubscribers("pool")) hub.publish("pool", { type: "pool", stats: buildPoolStats(cfg.params, cfg.lpOpen, paper) });
    }, 5000);
    log.info("loops started");
  };
  const stopLoops = async () => {
    if (!loopsStarted) return;
    loopsStarted = false;
    prices.stop();
    discovery.stop();
    trends.stop();
    swaps?.stop();
    solusd.stop();
    backfill.stop();
    gecko.stop();
    if (poolTimer) clearInterval(poolTimer);
    await candles.stop();
    await paperStore.drain();
  };

  const leader = new Leader(redis?.pub ?? null, cfg.instanceId, log, async (isLeader) => {
    if (isLeader) await startLoops();
    else {
      // another instance holds the lock now: stop and exit so the supervisor restarts us as standby
      log.warn("leadership lost, shutting down");
      void shutdown("leadership lost", 1);
    }
  });

  const api = await buildApi({
    params: cfg.params,
    corsOrigins: cfg.corsOrigins,
    publicUrl: cfg.publicUrl,
    lpOpen: cfg.lpOpen,
    trustProxy: cfg.trustProxy,
    store,
    trends,
    candles,
    paper,
    hub,
    health,
    images,
    log,
    isLeader: () => leader.isLeader,
    followerMarkets: () => followerItems,
  });

  health.start();
  await leader.start();
  await api.listen({ host: cfg.host, port: cfg.port });
  log.info({ port: cfg.port, leader: leader.isLeader, markets: store.markets.size }, "indexer listening");

  let shuttingDown = false;
  async function shutdown(reason: string, code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ reason }, "shutting down");
    const force = setTimeout(() => process.exit(code || 1), 10_000);
    force.unref();
    try {
      await api.close();
      await stopLoops();
      health.stop();
      await leader.stop();
      redis?.sub.disconnect();
      await redis?.pub.quit().catch(() => {});
      await db.end();
    } catch (e) {
      log.error({ err: errMsg(e) }, "shutdown error");
    }
    process.exit(code);
  }
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("unhandledRejection", (e) => log.error({ err: errMsg(e) }, "unhandled rejection"));
}

main().catch((e) => {
  log.fatal({ err: errMsg(e) }, "indexer failed to start");
  process.exit(1);
});
