/**
 * REST + WebSocket API (contract: packages/core/src/api.ts).
 * Privacy (§10): request logs carry the route pattern, status and timing only; never the IP
 * together with a wallet / Test funds owner. Every input is validated with zod.
 */
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import {
  TIMEFRAMES,
  fromE9,
  lamportsToSol,
  paramsToJson,
  type CandlesResponse,
  type MarketDetail,
  type MarketSummary,
  type MarketTab,
  type MarketsResponse,
  type PaperAccount,
  type PoolStats,
  type ProtocolParams,
  type StreamChannel,
  type StreamMessage,
} from "@thyris/core";
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance, type FastifyReply } from "fastify";
import { z } from "zod";
import { MAX_CHANNELS_PER_CLIENT, parseChannel, type StreamClient, type StreamHub } from "./bus";
import type { CandleService } from "./candleService";
import type { Health } from "./health";
import type { ImageProxy } from "./images";
import type { Logger } from "./log";
import { PaperError, type PaperEngine } from "./paper";
import { toDetail, toSummary, type MarketStore } from "./state";
import type { Trends } from "./trends";
import { BASE58_RE, normalizeOwner, nowSec, parseUintString } from "./util";

export interface ApiDeps {
  params: ProtocolParams;
  corsOrigins: string[];
  publicUrl: string;
  lpOpen: boolean;
  trustProxy?: boolean;
  store: MarketStore;
  trends: Trends;
  candles: CandleService;
  paper: PaperEngine | null;
  hub: StreamHub;
  health: Health;
  images: ImageProxy | null;
  log: Logger;
  /** false on a standby instance (Redis leader lock held elsewhere) */
  isLeader: () => boolean;
  /** standby instances serve market lists from the leader's last `markets` broadcast */
  followerMarkets?: () => MarketSummary[];
  rateLimit?: { max: number; postMax: number };
}

// ---------------------------------------------------------------- input schemas

const ownerSchema = z
  .string()
  .max(80)
  .transform((s, ctx) => {
    const o = normalizeOwner(s);
    if (!o) {
      ctx.addIssue({ code: "custom", message: "Invalid owner: use a wallet address or anon-<uuid>." });
      return z.NEVER;
    }
    return o;
  });

const mintSchema = z.string().regex(BASE58_RE, "Invalid mint address.");

const uint = (label: string, maxDigits = 40) =>
  z.union([z.string(), z.number()]).transform((v, ctx) => {
    const b = parseUintString(v, maxDigits);
    if (b === null) {
      ctx.addIssue({ code: "custom", message: `${label} must be a non-negative integer string.` });
      return z.NEVER;
    }
    return b;
  });

const nullableUint = (label: string) => z.union([z.null(), uint(label)]);

const OpenBody = z.object({
  owner: ownerSchema,
  mint: mintSchema,
  side: z.enum(["long", "short"]),
  kind: z.enum(["market", "limit"]),
  collateral: uint("collateral", 20),
  leverage: z.number().int().min(1).max(100),
  slippageE9: uint("slippageE9", 10).optional(),
  limitX18: uint("limitX18").optional(),
  tpX18: nullableUint("tpX18").optional(),
  slX18: nullableUint("slX18").optional(),
});

const CloseBody = z.object({
  owner: ownerSchema,
  positionId: z.string().uuid(),
  fractionE9: uint("fractionE9", 10).optional(),
});
const CancelBody = z.object({ owner: ownerSchema, orderId: z.string().uuid() });
const ResetBody = z.object({ owner: ownerSchema });
const TriggerBody = z.object({
  owner: ownerSchema,
  positionId: z.string().uuid(),
  tpX18: nullableUint("tpX18").optional(),
  slX18: nullableUint("slX18").optional(),
});

const MarketsQuery = z.object({
  tab: z.enum(["trending", "gainers", "volume", "new"]).default("trending"),
  limit: z.coerce.number().int().min(1).max(200).default(60),
});
const CandlesQuery = z.object({
  tf: z.enum(TIMEFRAMES as [string, ...string[]]).default("1m"),
  limit: z.coerce.number().int().min(1).max(1000).default(300),
});

const StreamCmd = z.discriminatedUnion("op", [
  z.object({ op: z.literal("subscribe"), channels: z.array(z.string()).max(MAX_CHANNELS_PER_CLIENT) }),
  z.object({ op: z.literal("unsubscribe"), channels: z.array(z.string()).max(MAX_CHANNELS_PER_CLIENT) }),
  z.object({ op: z.literal("ping") }),
]);

function zodMessage(e: z.ZodError): string {
  const i = e.issues[0];
  if (!i) return "Invalid request.";
  const where = i.path.length ? `${i.path.join(".")}: ` : "";
  return i.code === "custom" ? i.message : `${where}${i.message}`;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function parse<T extends z.ZodType>(schema: T, v: unknown): z.output<T> {
  const r = schema.safeParse(v);
  if (!r.success) throw new HttpError(400, zodMessage(r.error));
  return r.data;
}

const WS_PER_IP = 20;

/** GET /pool: the on-chain pool is not deployed yet, so live=false and zeros; `paper` is the Test funds pool. */
export function buildPoolStats(p: ProtocolParams, lpOpen: boolean, engine: PaperEngine | null): PoolStats {
  const paper = engine?.pool();
  return {
    tvlSol: 0,
    utilization: 0,
    return7d: null,
    fees7dSol: null,
    lpShareValueSol: null,
    lockedSol: 0,
    equitySol: 0,
    lpOpen,
    live: false,
    markets: [],
    limits: {
      oiDepthFrac: fromE9(p.oiDepthFracE9),
      oiPoolFrac: fromE9(p.oiPoolFracE9),
      maxNetExposure: fromE9(p.maxNetExposureE9),
      maxCollateralSol: lamportsToSol(p.maxCollateralLamports),
    },
    ...(paper && {
      paper: {
        equity: paper.equity.toString(),
        locked: paper.locked.toString(),
        absNetExposure: paper.absNetExposure.toString(),
        borrowIndexX18: paper.borrowIndexX18.toString(),
        borrowRateHE9: paper.borrowRateHE9.toString(),
      },
    }),
    updatedAt: nowSec(),
  };
}

export async function buildApi(d: ApiDeps): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: d.log as unknown as FastifyBaseLogger,
    // no built-in request logs: they would pair URLs (wallets) with client IPs
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 16 * 1024,
    trustProxy: d.trustProxy ?? false,
  });

  await app.register(cors, { origin: d.corsOrigins, methods: ["GET", "POST", "OPTIONS"], maxAge: 600 });
  await app.register(rateLimit, {
    global: true,
    max: d.rateLimit?.max ?? 300,
    timeWindow: "1 minute",
    errorResponseBuilder: (_req, ctx) => ({ statusCode: ctx.statusCode, error: "Too many requests. Slow down a little." }),
  });
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  const postLimit = { rateLimit: { max: d.rateLimit?.postMax ?? 60, timeWindow: "1 minute" } };

  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    return payload;
  });
  // route pattern only: no params (wallets), no IP
  app.addHook("onResponse", async (req, reply) => {
    d.log.debug({ method: req.method, route: req.routeOptions.url ?? "unknown", status: reply.statusCode, ms: Math.round(reply.elapsedTime) }, "http");
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof HttpError || err instanceof PaperError) return reply.code(err.status).send({ error: err.message });
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) d.log.error({ err: err.message }, "unhandled api error");
    return reply.code(status).send({ error: status === 500 ? "Something went wrong on our side." : err.message });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "Not found." }));

  const usd = () => d.store.usd();
  const marketsFor = (tab: MarketTab, limit: number): MarketSummary[] => {
    if (!d.isLeader() && d.followerMarkets) {
      const items = d.followerMarkets();
      return [...items].sort((a, b) =>
        tab === "trending" ? b.score - a.score : tab === "gainers" ? b.change24h - a.change24h : tab === "volume" ? b.volume24hSol - a.volume24hSol : b.migratedAt - a.migratedAt,
      ).slice(0, limit);
    }
    return d.trends.ranked(tab, limit);
  };

  const poolStats = (): PoolStats => buildPoolStats(d.params, d.lpOpen, d.paper);

  const requirePaper = (): PaperEngine => {
    if (!d.paper || !d.isLeader()) throw new HttpError(503, "Test funds are starting up. Try again in a few seconds.");
    return d.paper;
  };

  // ---------------------------------------------------------------- REST

  app.get("/markets", async (req): Promise<MarketsResponse> => {
    const q = parse(MarketsQuery, req.query);
    return { tab: q.tab, items: marketsFor(q.tab, q.limit), solUsd: usd(), updatedAt: d.store.updatedAt || nowSec() };
  });

  app.get("/markets/:mint", async (req): Promise<MarketDetail> => {
    const { mint } = parse(z.object({ mint: mintSchema }), req.params);
    const m = d.store.get(mint);
    if (m && m.spot) return toDetail(m, usd(), d.publicUrl, d.paper?.oiFor(mint) ?? { longNotional: 0n, shortNotional: 0n });
    if (!d.isLeader() && d.followerMarkets) {
      const s = d.followerMarkets().find((x) => x.mint === mint);
      if (s) return { ...s, oracle: null, oi: { longNotional: "0", shortNotional: "0" } };
    }
    throw new HttpError(404, "Market not found.");
  });

  app.get("/candles/:mint", async (req): Promise<CandlesResponse> => {
    const { mint } = parse(z.object({ mint: mintSchema }), req.params);
    const q = parse(CandlesQuery, req.query);
    const tf = q.tf as CandlesResponse["tf"];
    return { mint, tf, candles: await d.candles.list(mint, tf, q.limit) };
  });

  app.get("/pool", async (): Promise<PoolStats> => poolStats());

  app.get("/params", async () => paramsToJson(d.params));

  app.get("/health", async (_req, reply) => {
    reply.header("cache-control", "no-store");
    return d.health.report();
  });

  app.get("/account/:wallet", async (req): Promise<PaperAccount> => {
    const { wallet } = req.params as { wallet: string };
    if (!BASE58_RE.test(wallet ?? "")) throw new HttpError(400, "Invalid wallet address.");
    const owner = parse(ownerSchema, wallet);
    return requirePaper().account(owner);
  });

  // ---------------------------------------------------------------- Test funds

  app.get("/paper/:owner", async (req): Promise<PaperAccount> => {
    const { owner } = parse(z.object({ owner: ownerSchema }), req.params);
    return requirePaper().account(owner);
  });

  app.post("/paper/order", { config: postLimit }, async (req) => {
    const b = parse(OpenBody, req.body);
    if (b.kind === "limit" && b.limitX18 === undefined) throw new HttpError(400, "Set a limit price.");
    return requirePaper().placeOrder(
      {
        owner: b.owner,
        mint: b.mint,
        side: b.side,
        kind: b.kind,
        collateral: b.collateral,
        leverage: BigInt(b.leverage),
        slippageE9: b.slippageE9,
        limitX18: b.limitX18,
        tpX18: b.tpX18 ?? null,
        slX18: b.slX18 ?? null,
      },
      d.store.slot,
    );
  });

  app.post("/paper/close", { config: postLimit }, async (req) => {
    const b = parse(CloseBody, req.body);
    return requirePaper().requestClose(b.owner, b.positionId, b.fractionE9, d.store.slot);
  });

  app.post("/paper/cancel", { config: postLimit }, async (req) => {
    const b = parse(CancelBody, req.body);
    await requirePaper().cancel(b.owner, b.orderId);
    return { ok: true as const };
  });

  app.post("/paper/reset", { config: postLimit }, async (req): Promise<PaperAccount> => {
    const b = parse(ResetBody, req.body);
    return requirePaper().reset(b.owner);
  });

  app.post("/paper/trigger", { config: postLimit }, async (req) => {
    const b = parse(TriggerBody, req.body);
    await requirePaper().setTriggers(b.owner, b.positionId, b.tpX18, b.slX18);
    return { ok: true as const };
  });

  // ---------------------------------------------------------------- images

  app.get("/img/:file", { config: { rateLimit: { max: 1200, timeWindow: "1 minute" } } }, async (req, reply: FastifyReply) => {
    const { file } = req.params as { file: string };
    const match = /^([1-9A-HJ-NP-Za-km-z]{32,44})\.webp$/.exec(file ?? "");
    const m = match ? d.store.get(match[1]!) : undefined;
    if (!match || !m || m.meta.imageHidden || !d.images) throw new HttpError(404, "Not found.");
    const img = await d.images.get(match[1]!);
    if (!img) throw new HttpError(404, "Not found.");
    reply
      .header("content-type", "image/webp")
      .header("cache-control", "public, max-age=604800, immutable")
      .header("content-security-policy", "default-src 'none'")
      .header("cross-origin-resource-policy", "cross-origin");
    return reply.send(img);
  });

  // ---------------------------------------------------------------- WebSocket /stream

  const perIp = new Map<string, number>();
  const alive = new WeakMap<object, boolean>();

  const snapshot = async (c: StreamClient, ch: StreamChannel) => {
    const send = (m: StreamMessage) => d.hub.sendTo(c, m);
    if (ch === "markets") return send({ type: "markets", items: marketsFor("trending", 200) });
    if (ch === "solUsd") return usd() > 0 ? send({ type: "solUsd", price: usd() }) : undefined;
    if (ch === "pool") return send({ type: "pool", stats: poolStats() });
    if (ch.startsWith("price:")) {
      const m = d.store.get(ch.slice(6));
      if (m?.spot) {
        const priceSol = m.priceSol();
        send({ type: "price", mint: m.mint, priceSol, priceUsd: priceSol * usd(), slot: Number(m.spot.slot), t: m.spot.at });
      }
      return;
    }
    if (ch.startsWith("candles:")) {
      const [, mint, tf] = ch.split(":") as [string, string, CandlesResponse["tf"]];
      const candle = d.candles.current(mint, tf);
      if (candle) send({ type: "candle", mint, tf, candle: { ...candle } });
      return;
    }
    if (ch.startsWith("account:") && d.paper && d.isLeader()) {
      send({ type: "account", account: await d.paper.account(ch.slice(8)) });
    }
  };

  app.get("/stream", { websocket: true }, (socket, req) => {
    const ip = req.ip;
    const n = (perIp.get(ip) ?? 0) + 1;
    if (n > WS_PER_IP) {
      socket.close(1008, "too many connections");
      return;
    }
    perIp.set(ip, n);
    const client = socket as unknown as StreamClient;
    d.hub.addClient(client);
    alive.set(socket, true);
    d.hub.sendTo(client, { type: "hello", slot: Number(d.store.slot), solUsd: usd() });

    socket.on("pong", () => alive.set(socket, true));
    socket.on("message", (raw: Buffer) => {
      let cmd: z.infer<typeof StreamCmd>;
      try {
        const r = StreamCmd.safeParse(JSON.parse(raw.toString()));
        if (!r.success) throw new Error(zodMessage(r.error));
        cmd = r.data;
      } catch (e) {
        d.hub.sendTo(client, { type: "error", message: e instanceof Error && e.message !== "" ? `bad command: ${e.message}` : "bad command" });
        return;
      }
      if (cmd.op === "ping") return;
      const valid: StreamChannel[] = [];
      const bad: string[] = [];
      for (const raw of cmd.channels) {
        const ch = parseChannel(raw);
        if (ch) valid.push(ch);
        else bad.push(String(raw).slice(0, 80));
      }
      if (bad.length) d.hub.sendTo(client, { type: "error", message: `unknown channel: ${bad.join(", ")}` });
      if (cmd.op === "unsubscribe") return d.hub.unsubscribe(client, valid);
      const added = d.hub.subscribe(client, valid);
      if (added.length < valid.length) d.hub.sendTo(client, { type: "error", message: `subscription limit is ${MAX_CHANNELS_PER_CLIENT} channels` });
      for (const ch of added) void snapshot(client, ch).catch(() => {});
    });
    socket.on("close", () => {
      d.hub.removeClient(client);
      const left = (perIp.get(ip) ?? 1) - 1;
      if (left <= 0) perIp.delete(ip);
      else perIp.set(ip, left);
    });
  });

  // drop dead sockets
  const heartbeat = setInterval(() => {
    for (const ws of app.websocketServer?.clients ?? []) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      try {
        ws.ping();
      } catch {
        /* closing */
      }
    }
  }, 30_000);
  app.addHook("onClose", async () => clearInterval(heartbeat));

  return app;
}
