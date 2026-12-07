import { fileURLToPath } from "node:url";
import path from "node:path";
import { z } from "zod";
import { paramsFromEnv, solToLamports, type ProtocolParams } from "@thyris/core";

/** Root of the indexer package (apps/indexer), used for the image cache and migrations. */
export const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? def : /^(1|true|yes|on)$/i.test(v.trim())));

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== "" ? v.trim() : undefined));

const decimalString = (def: string) =>
  z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== "" ? v.trim() : def))
    .refine((v) => /^\d+(\.\d+)?$/.test(v), "expected a positive decimal number");

const EnvSchema = z.object({
  SOLANA_CLUSTER: z.enum(["mainnet-beta", "localnet"]).default("mainnet-beta"),
  SOLANA_RPC_URL: z.url().default("https://api.mainnet-beta.solana.com"),
  SOLANA_WS_URL: z.url().default("wss://api.mainnet-beta.solana.com"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  REDIS_URL: optionalString,
  PUMPSWAP_PROGRAM_ID: z.string().default("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"),
  /** thyris-perps; empty until launch (the status page then says the keeper starts at launch) */
  PERPS_PROGRAM_ID: optionalString,
  NEXT_PUBLIC_PERPS_PROGRAM_ID: optionalString,
  PYTH_SOL_USD_ACCOUNT: z.string().default("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
  INDEXER_HOST: z.string().default("0.0.0.0"),
  /** set when running behind a reverse proxy so rate limits see the client IP */
  INDEXER_TRUST_PROXY: bool(false),
  INDEXER_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  INDEXER_PUBLIC_URL: z.string().default("http://localhost:8787"),
  INDEXER_MARKET_SOURCE: z.enum(["geckoterminal", "dexpaprika", "rpc"]).default("geckoterminal"),
  INDEXER_MAX_MARKETS: z.coerce.number().int().min(1).max(300).default(60),
  INDEXER_CORS_ORIGINS: z.string().default("http://localhost:3000"),
  INDEXER_HIDE_OFFENSIVE: bool(true),
  /** total JSON-RPC budget, requests per second (public mainnet RPC: keep <= 5) */
  INDEXER_RPC_RPS: z.coerce.number().positive().max(100).default(4),
  /** GeckoTerminal budget (public API allows ~10/min; we stay below) */
  INDEXER_GECKO_CALLS_PER_MIN: z.coerce.number().positive().max(250).default(8),
  INDEXER_SWAP_STREAM: bool(true),
  /** cap on logsSubscribe subscriptions on one RPC websocket */
  INDEXER_MAX_LOG_SUBS: z.coerce.number().int().min(0).max(1000).default(100),
  INDEXER_PRICE_TICK_MS: z.coerce.number().int().min(250).max(60_000).default(1000),
  INDEXER_DISCOVERY_MS: z.coerce.number().int().min(30_000).default(180_000),
  INDEXER_IMG_CACHE_DIR: z.string().default(".cache/img"),
  /** https gateway that ipfs:// token metadata and image links are rewritten to */
  /** one or more https IPFS gateways, comma separated, tried in order */
  IPFS_GATEWAY: z
    .string()
    .default("https://ipfs.filebase.io/ipfs/,https://gateway.pinata.cloud/ipfs/")
    .refine((v) => v.split(",").every((g) => /^https:\/\/[^\s/]+\/\S*$/.test(g.trim())), "IPFS_GATEWAY: https URLs, comma separated"),
  INDEXER_LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  INDEXER_INSTANCE_ID: optionalString,
  TEST_BALANCE_SOL: decimalString("10"),
  PAPER_POOL_EQUITY_SOL: decimalString("1000"),
  LP_OPEN: optionalString,
  NEXT_PUBLIC_LP_OPEN: optionalString,
});

export interface Config {
  cluster: "mainnet-beta" | "localnet";
  rpcUrl: string;
  wsUrl: string;
  databaseUrl: string;
  redisUrl: string | undefined;
  pumpswapProgramId: string;
  perpsProgramId: string | null;
  pythSolUsdAccount: string;
  host: string;
  port: number;
  trustProxy: boolean;
  publicUrl: string;
  marketSource: "geckoterminal" | "dexpaprika" | "rpc";
  maxMarkets: number;
  corsOrigins: string[];
  hideOffensive: boolean;
  rpcRps: number;
  geckoCallsPerMin: number;
  swapStream: boolean;
  maxLogSubs: number;
  priceTickMs: number;
  discoveryMs: number;
  imgCacheDir: string;
  ipfsGateways: string[];
  logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  instanceId: string;
  testBalanceLamports: bigint;
  paperPoolEquityLamports: bigint;
  lpOpen: boolean;
  params: ProtocolParams;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${msg}`);
  }
  const e = parsed.data;
  const lp = e.LP_OPEN ?? e.NEXT_PUBLIC_LP_OPEN;
  return {
    cluster: e.SOLANA_CLUSTER,
    rpcUrl: e.SOLANA_RPC_URL,
    wsUrl: e.SOLANA_WS_URL,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    pumpswapProgramId: e.PUMPSWAP_PROGRAM_ID,
    perpsProgramId: e.PERPS_PROGRAM_ID ?? e.NEXT_PUBLIC_PERPS_PROGRAM_ID ?? null,
    pythSolUsdAccount: e.PYTH_SOL_USD_ACCOUNT,
    host: e.INDEXER_HOST,
    port: e.INDEXER_PORT,
    trustProxy: e.INDEXER_TRUST_PROXY,
    publicUrl: e.INDEXER_PUBLIC_URL.replace(/\/$/, ""),
    marketSource: e.INDEXER_MARKET_SOURCE,
    maxMarkets: e.INDEXER_MAX_MARKETS,
    corsOrigins: e.INDEXER_CORS_ORIGINS.split(",")
      .map((s) => s.trim().replace(/\/$/, ""))
      .filter(Boolean),
    hideOffensive: e.INDEXER_HIDE_OFFENSIVE,
    rpcRps: e.INDEXER_RPC_RPS,
    geckoCallsPerMin: e.INDEXER_GECKO_CALLS_PER_MIN,
    swapStream: e.INDEXER_SWAP_STREAM,
    maxLogSubs: e.INDEXER_MAX_LOG_SUBS,
    priceTickMs: e.INDEXER_PRICE_TICK_MS,
    discoveryMs: e.INDEXER_DISCOVERY_MS,
    imgCacheDir: path.resolve(PACKAGE_ROOT, e.INDEXER_IMG_CACHE_DIR),
    ipfsGateways: e.IPFS_GATEWAY.split(",")
      .map((g) => g.trim())
      .filter(Boolean)
      .map((g) => (g.endsWith("/") ? g : `${g}/`)),
    logLevel: e.INDEXER_LOG_LEVEL,
    instanceId: e.INDEXER_INSTANCE_ID ?? `indexer-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
    testBalanceLamports: solToLamports(e.TEST_BALANCE_SOL),
    paperPoolEquityLamports: solToLamports(e.PAPER_POOL_EQUITY_SOL),
    lpOpen: lp !== undefined && /^(1|true|yes|on)$/i.test(lp),
    params: paramsFromEnv(env),
  };
}
