import {
  DEFAULT_PARAMS,
  TIMEFRAMES,
  maxLeverage,
  readOracle,
  solPerTokenToPriceX18,
  solToLamports,
  type Candle,
  type CandlesResponse,
  type HealthResponse,
  type MarketDetail,
  type MarketSummary,
  type MarketsResponse,
  type PaperAccount,
  type PaperOrder,
  type PaperPosition,
  type PaperTrade,
  type PoolStats,
  type StreamMessage,
} from "@thyris/core";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { buildApi } from "../src/api";
import { StreamHub } from "../src/bus";
import { CandleService } from "../src/candleService";
import { MemoryCandleRepo } from "../src/candles";
import { Health } from "../src/health";
import { PaperEngine } from "../src/paper";
import { MemoryPaperStore } from "../src/paperStore";
import { MarketState, MarketStore } from "../src/state";
import { Trends } from "../src/trends";
import { silentLog } from "./helpers";

/** Compile-time exhaustive key list for a contract type (fails typecheck if a key is missing). */
const keysOf =
  <T>() =>
  <const K extends readonly (keyof T)[]>(k: K & (Exclude<keyof T, K[number]> extends never ? unknown : { missing: Exclude<keyof T, K[number]> })) =>
    [...k].map(String).sort();

const SUMMARY_KEYS = keysOf<MarketSummary>()([
  "mint", "pool", "symbol", "name", "image", "decimals", "priceSol", "priceUsd", "change1h", "change24h", "volume1hSol",
  "volume24hSol", "volume24hUsd", "trades1h", "marketCapUsd", "liquiditySol", "liquidityUsd", "lMax", "status", "migratedAt",
  "score", "listed", "updatedAt",
]);
const DETAIL_KEYS = keysOf<MarketDetail>()([
  "mint", "pool", "symbol", "name", "image", "decimals", "priceSol", "priceUsd", "change1h", "change24h", "volume1hSol",
  "volume24hSol", "volume24hUsd", "trades1h", "marketCapUsd", "liquiditySol", "liquidityUsd", "lMax", "status", "migratedAt",
  "score", "listed", "updatedAt", "oracle", "oi",
]);
const POOL_KEYS = keysOf<PoolStats>()([
  "tvlSol", "utilization", "return7d", "fees7dSol", "lpShareValueSol", "lockedSol", "equitySol", "lpOpen", "live", "markets", "limits", "paper", "updatedAt",
]);
const ACCOUNT_KEYS = keysOf<PaperAccount>()(["owner", "balance", "positions", "orders", "trades"]);
const POSITION_KEYS = keysOf<PaperPosition>()([
  "id", "mint", "symbol", "side", "leverage", "size", "entryPriceX18", "collateral", "initialCollateral", "entryNotional",
  "borrowIndexX18", "decimals", "tp", "sl", "openedAt",
]);
const ORDER_KEYS = keysOf<PaperOrder>()([
  "id", "mint", "symbol", "kind", "side", "collateral", "leverage", "priceX18", "tp", "sl", "reduceOnly", "createdSlot",
  "createdAt", "state", "reason", "positionId", "fractionE9",
]);
const TRADE_KEYS = keysOf<PaperTrade>()(["id", "mint", "symbol", "side", "action", "reason", "priceSol", "sizeTokens", "pnlSol", "feesSol", "at"]);
const CANDLE_KEYS = keysOf<Candle>()(["t", "o", "h", "l", "c", "v"]);

const P = DEFAULT_PARAMS;
const MINT_A = "TokenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1";
const MINT_B = "TokenBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB1";
const OWNER = "anon-11111111-2222-4333-8444-555555555555";
const DIGITS = /^\d+$/;

function market(mint: string, symbol: string, depthSol: string): MarketState {
  const m = new MarketState(
    {
      mint,
      pool: mint.replace("Token", "Poolx"),
      baseVault: mint,
      quoteVault: mint,
      baseTokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
      decimals: 6,
      supply: 1_000_000_000_000_000n,
      symbol,
      name: `${symbol} test token`,
      imageSource: "https://example.invalid/a.png",
      metadataUri: null,
      imageHidden: false,
      migratedAt: 1_800_000_000,
      addedAt: 1_800_000_000,
    },
    "active",
  );
  return m;
}

function advance(m: MarketState, to: bigint, priceX18: bigint) {
  const depth = solToLamports(m.mint === MINT_A ? "500" : "2000");
  const from = (m.buf.latest()?.slot ?? 0n) + 1n;
  for (let s = from; s <= to; s++) m.buf.push({ slot: s, priceX18, depth });
  m.spot = { slot: to, priceX18, depth, qEff: depth + solToLamports("17.5"), at: 1_800_000_000 };
  m.oracle = readOracle(m.buf, to, P) ?? null;
  m.oracleSlot = to;
  m.lMax = maxLeverage(m.depthSafe(), P);
}

let app: FastifyInstance;
let store: MarketStore;
let engine: PaperEngine;
let candles: CandleService;
let hub: StreamHub;
const price = solPerTokenToPriceX18("0.00005", 6);

beforeAll(async () => {
  store = new MarketStore();
  store.solUsd = 62.5;
  const a = market(MINT_A, "TOKEN_A", "500");
  const b = market(MINT_B, "TOKEN_B", "2000");
  store.add(a);
  store.add(b);
  advance(a, 1000n, price);
  advance(b, 1000n, price * 2n);
  store.observeSlot(1000n);
  hub = new StreamHub(silentLog);
  candles = new CandleService(new MemoryCandleRepo(), hub, silentLog);
  for (const t of [1_800_000_000, 1_800_000_060, 1_800_000_120]) candles.onPrice(MINT_A, t, 0.00005 + t / 1e15);
  candles.onVolume(MINT_A, 1_800_000_120, 1.5);
  engine = new PaperEngine({
    params: P,
    markets: { get: (mint) => store.get(mint) && { ...store.get(mint)!, mint, symbol: store.get(mint)!.meta.symbol, decimals: 6 } },
    store: new MemoryPaperStore(),
    events: {
      accountChanged: (owner) => {
        const acc = engine.cachedAccount(owner);
        if (acc) hub.publish(`account:${owner}`, { type: "account", account: acc });
      },
      fill: (owner, orderId, ok, reason) => hub.publish(`account:${owner}`, { type: "fill", owner, orderId, ok, reason }),
    },
    testBalance: solToLamports("10"),
    poolEquity: solToLamports("1000"),
  });
  await engine.init();
  const trends = new Trends(store, null, hub, "http://indexer.test", silentLog);
  trends.run();
  app = await buildApi({
    params: P,
    corsOrigins: ["http://localhost:3000"],
    publicUrl: "http://indexer.test",
    lpOpen: false,
    store,
    trends,
    candles,
    paper: engine,
    hub,
    health: new Health(null, null, () => "leader"),
    images: null,
    log: silentLog,
    isLeader: () => true,
    rateLimit: { max: 10_000, postMax: 10_000 },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
});

afterAll(async () => {
  await app.close();
});

const get = async <T>(url: string) => {
  const r = await app.inject({ method: "GET", url });
  return { status: r.statusCode, body: r.json() as T };
};
const post = async <T>(url: string, payload: unknown) => {
  const r = await app.inject({ method: "POST", url, payload: payload as object });
  return { status: r.statusCode, body: r.json() as T };
};

describe("REST shapes match @thyris/core", () => {
  it("GET /markets", async () => {
    const { status, body } = await get<MarketsResponse>("/markets?tab=trending&limit=60");
    expect(status).toBe(200);
    expect(Object.keys(body).sort()).toEqual(["items", "solUsd", "tab", "updatedAt"]);
    expect(body.tab).toBe("trending");
    expect(body.solUsd).toBe(62.5);
    expect(body.items).toHaveLength(2);
    for (const it of body.items) {
      expect(Object.keys(it).sort()).toEqual(SUMMARY_KEYS);
      expect(it.image).toBe(`http://indexer.test/img/${it.mint}.webp`);
      expect(typeof it.priceSol).toBe("number");
      expect(it.listed).toBe(false);
    }
    const a = body.items.find((i) => i.mint === MINT_A)!;
    expect(a.priceSol).toBeCloseTo(0.00005, 12);
    expect(a.priceUsd).toBeCloseTo(0.00005 * 62.5, 10);
    expect(a.lMax).toBe(5);
    expect(body.items.find((i) => i.mint === MINT_B)!.lMax).toBe(10);
    for (const tab of ["gainers", "volume", "new"]) expect((await get<MarketsResponse>(`/markets?tab=${tab}`)).body.tab).toBe(tab);
    expect((await get("/markets?tab=nope")).status).toBe(400);
  });

  it("GET /markets/:mint", async () => {
    const { status, body } = await get<MarketDetail>(`/markets/${MINT_A}`);
    expect(status).toBe(200);
    expect(Object.keys(body).sort()).toEqual(DETAIL_KEYS);
    expect(Object.keys(body.oracle!).sort()).toEqual(["depthSafe", "deviates", "slot", "spotX18", "stale", "twapX18"]);
    expect(body.oracle!.twapX18).toMatch(DIGITS);
    expect(body.oracle!.slot).toBe("1000");
    expect(body.oi).toEqual({ longNotional: "0", shortNotional: "0" });
    expect((await get(`/markets/So11111111111111111111111111111111111111112`)).status).toBe(404);
    expect((await get(`/markets/not-a-mint`)).status).toBe(400);
  });

  it("GET /candles/:mint", async () => {
    for (const tf of TIMEFRAMES) {
      const { status, body } = await get<CandlesResponse>(`/candles/${MINT_A}?tf=${tf}&limit=300`);
      expect(status).toBe(200);
      expect(Object.keys(body).sort()).toEqual(["candles", "mint", "tf"]);
      expect(body.tf).toBe(tf);
      expect(body.candles.length).toBeGreaterThan(0);
      for (const c of body.candles) expect(Object.keys(c).sort()).toEqual(CANDLE_KEYS);
    }
    await candles.flush();
    const { body } = await get<CandlesResponse>(`/candles/${MINT_A}?tf=1m`);
    expect(body.candles.map((c) => c.t)).toEqual([1_800_000_000, 1_800_000_060, 1_800_000_120]);
    expect(body.candles[2]!.v).toBe(1.5);
    expect((await get(`/candles/${MINT_A}?tf=2m`)).status).toBe(400);
  });

  it("GET /pool reports live=false with zeros and the paper pool", async () => {
    const { body } = await get<PoolStats>("/pool");
    expect(Object.keys(body).sort()).toEqual(POOL_KEYS);
    expect(body).toMatchObject({ live: false, tvlSol: 0, utilization: 0, return7d: null, lockedSol: 0, equitySol: 0, lpOpen: false, markets: [] });
    expect(body.limits).toEqual({ oiDepthFrac: 0.03, oiPoolFrac: 0.05, maxNetExposure: 0.3, maxCollateralSol: 5 });
    expect(body.paper!.equity).toBe(solToLamports("1000").toString());
    for (const v of Object.values(body.paper!)) expect(v).toMatch(DIGITS);
  });

  it("GET /params returns the engine params as strings", async () => {
    const { body } = await get<Record<string, string>>("/params");
    expect(body.twapWindowSlots).toBe("140");
    expect(body.minDelaySlots).toBe("2");
    for (const v of Object.values(body)) expect(v).toMatch(DIGITS);
  });

  it("GET /health", async () => {
    const { body } = await get<HealthResponse>("/health");
    expect(Object.keys(body).sort()).toEqual(["checks", "ok", "updatedAt"]);
    for (const c of body.checks) expect(Object.keys(c).sort()).toEqual(["at", "detail", "name", "ok"]);
  });
});

describe("Test funds over REST", () => {
  it("rejects invalid owners and bodies", async () => {
    expect((await get("/paper/not-an-owner")).status).toBe(400);
    expect((await post("/paper/order", { owner: OWNER, mint: MINT_A, side: "up", kind: "market", collateral: "1", leverage: 2 })).status).toBe(400);
    expect((await post("/paper/order", { owner: OWNER, mint: MINT_A, side: "long", kind: "market", collateral: "-5", leverage: 2 })).status).toBe(400);
    const r = await post<{ error: string }>("/paper/order", { owner: OWNER, mint: MINT_A, side: "long", kind: "market", collateral: "1000", leverage: 2 });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("The smallest margin is 0.05 SOL.");
  });

  it("order -> fill -> close, with shapes", async () => {
    const fresh = await get<PaperAccount>(`/paper/${OWNER}`);
    expect(Object.keys(fresh.body).sort()).toEqual(ACCOUNT_KEYS);
    expect(fresh.body.balance).toBe("10000000000");

    const o = await post<{ orderId: string }>("/paper/order", {
      owner: OWNER,
      mint: MINT_A,
      side: "long",
      kind: "market",
      collateral: "1000000000",
      leverage: 3,
      slippageE9: "10000000",
      tpX18: null,
      slX18: null,
    });
    expect(o.status).toBe(200);
    expect(Object.keys(o.body)).toEqual(["orderId"]);
    let acct = (await get<PaperAccount>(`/paper/${OWNER}`)).body;
    expect(Object.keys(acct.orders[0]!).sort()).toEqual(ORDER_KEYS);
    expect(acct.orders[0]!.createdSlot).toBe("1000");

    advance(store.get(MINT_A)!, 1002n, price);
    store.observeSlot(1002n);
    engine.tick(1002n);
    acct = (await get<PaperAccount>(`/account/${"So11111111111111111111111111111111111111112"}`)).body;
    expect(acct.positions).toEqual([]); // a different (wallet) owner
    acct = (await get<PaperAccount>(`/paper/${OWNER}`)).body;
    expect(acct.positions).toHaveLength(1);
    const pos = acct.positions[0]!;
    expect(Object.keys(pos).sort()).toEqual(POSITION_KEYS);
    for (const k of ["size", "entryPriceX18", "collateral", "initialCollateral", "entryNotional", "borrowIndexX18"] as const) expect(pos[k]).toMatch(DIGITS);
    expect(Object.keys(acct.trades[0]!).sort()).toEqual(TRADE_KEYS);

    const detail = (await get<MarketDetail>(`/markets/${MINT_A}`)).body;
    expect(BigInt(detail.oi.longNotional)).toBe(BigInt(pos.entryNotional));

    expect((await post("/paper/trigger", { owner: OWNER, positionId: pos.id, tpX18: (price * 2n).toString(), slX18: null })).body).toEqual({ ok: true });
    const c = await post<{ orderId: string }>("/paper/close", { owner: OWNER, positionId: pos.id });
    expect(Object.keys(c.body)).toEqual(["orderId"]);
    expect((await post("/paper/close", { owner: OWNER, positionId: pos.id })).status).toBe(409);
    advance(store.get(MINT_A)!, 1004n, price);
    engine.tick(1004n);
    acct = (await get<PaperAccount>(`/paper/${OWNER}`)).body;
    expect(acct.positions).toHaveLength(0);
    expect(acct.trades[0]!.reason).toBe("You");

    const reset = await post<PaperAccount>("/paper/reset", { owner: OWNER });
    expect(reset.body).toEqual({ owner: OWNER, balance: "10000000000", positions: [], orders: [], trades: [] });
    expect((await post("/paper/cancel", { owner: OWNER, orderId: "8a5b3f0e-1b2c-4d3e-8f40-123456789abc" })).status).toBe(404);
  });
});

describe("WS /stream", () => {
  it("hello, subscribe snapshots, live price and account messages", async () => {
    const addr = app.server.address() as { port: number };
    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/stream`);
    const msgs: StreamMessage[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString()) as StreamMessage));
    await new Promise((r) => ws.once("open", r));
    const waitFor = async (pred: (m: StreamMessage) => boolean) => {
      for (let i = 0; i < 100; i++) {
        const hit = msgs.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error("timeout waiting for stream message");
    };
    const hello = await waitFor((m) => m.type === "hello");
    expect(hello).toEqual({ type: "hello", slot: Number(store.slot), solUsd: 62.5 });

    ws.send(JSON.stringify({ op: "subscribe", channels: [`price:${MINT_A}`, "markets", "solUsd", "pool", `account:${OWNER}`, `candles:${MINT_A}:1m`, "bogus"] }));
    const p = await waitFor((m) => m.type === "price");
    expect(p).toMatchObject({ type: "price", mint: MINT_A, slot: Number(store.get(MINT_A)!.spot!.slot) });
    expect(Object.keys(p).sort()).toEqual(["mint", "priceSol", "priceUsd", "slot", "t", "type"]);
    expect(await waitFor((m) => m.type === "error")).toMatchObject({ message: "unknown channel: bogus" });
    expect(((await waitFor((m) => m.type === "markets")) as { items: unknown[] }).items).toHaveLength(2);
    expect(await waitFor((m) => m.type === "solUsd")).toEqual({ type: "solUsd", price: 62.5 });
    expect(await waitFor((m) => m.type === "pool")).toMatchObject({ type: "pool", stats: { live: false } });
    expect(await waitFor((m) => m.type === "account")).toMatchObject({ type: "account", account: { owner: OWNER } });
    expect(await waitFor((m) => m.type === "candle")).toMatchObject({ type: "candle", mint: MINT_A, tf: "1m" });

    msgs.length = 0;
    await post("/paper/order", { owner: OWNER, mint: MINT_B, side: "short", kind: "market", collateral: "500000000", leverage: 2 });
    const acc = await waitFor((m) => m.type === "account");
    expect((acc as { account: PaperAccount }).account.orders[0]!.state).toBe("pending");
    advance(store.get(MINT_B)!, 1010n, price * 2n);
    engine.tick(1010n);
    expect(await waitFor((m) => m.type === "fill")).toMatchObject({ type: "fill", owner: OWNER, ok: true, reason: null });

    ws.send(JSON.stringify({ op: "ping" }));
    ws.send("not json");
    await waitFor((m) => m.type === "error" && m.message.startsWith("bad command"));
    ws.close();
  });
});
