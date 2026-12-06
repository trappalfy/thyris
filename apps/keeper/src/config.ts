import { z } from "zod";
import { paramsFromEnv, solToLamports, type ProtocolParams } from "@thyris/core";

/**
 * Keeper configuration (§6.1, §12). Defaults are safe: mainnet reads, KEEPER_MODE=paper.
 *
 * paper: plans and simulates every action, never calls sendTransaction on mainnet.
 * live:  sends. Only the owner switches to live (brief §0, §15 phase 8).
 * On SOLANA_CLUSTER=localnet the keeper sends in both modes (no mainnet transactions there),
 * but only to an RPC on this machine; any other host refuses to start.
 */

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
  REDIS_URL: optionalString,
  PERPS_PROGRAM_ID: optionalString,
  VAULT_PROGRAM_ID: optionalString,
  NEXT_PUBLIC_PERPS_PROGRAM_ID: optionalString,
  NEXT_PUBLIC_VAULT_PROGRAM_ID: optionalString,
  /** indexer HTTP API, used for listing candidates (trending tab) */
  INDEXER_PUBLIC_URL: z.string().default("http://localhost:8787"),
  KEEPER_MODE: z.enum(["paper", "live"]).default("paper"),
  KEEPER_KEYPAIR: optionalString,
  KEEPER_PRIORITY_FEE_MICROLAMPORTS: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== "" ? v.trim() : "auto"))
    .refine((v) => v === "auto" || /^\d+$/.test(v), "expected 'auto' or an integer"),
  /** upper bound for the auto priority fee, micro-lamports per CU */
  KEEPER_MAX_PRIORITY_FEE_MICROLAMPORTS: z.coerce.number().int().min(0).max(50_000_000).default(500_000),
  /** min slots between two price cranks of one market when its pool moved (cost control) */
  KEEPER_CRANK_MIN_SLOTS: z.coerce.number().int().min(1).max(10_000).default(10),
  /** crank_price instructions packed into one transaction */
  KEEPER_CRANK_BATCH: z.coerce.number().int().min(1).max(8).default(4),
  KEEPER_TICK_MS: z.coerce.number().int().min(100).max(10_000).default(400),
  KEEPER_LIST_MARKETS: z
    .string()
    .optional()
    .transform((v) => v === undefined || v.trim() === "" || /^(1|true|yes|on)$/i.test(v.trim())),
  KEEPER_MIN_BALANCE_SOL: decimalString("0.5"),
  KEEPER_HEALTH_PORT: z.coerce.number().int().min(0).max(65535).default(8788),
  KEEPER_HEALTH_HOST: z.string().default("127.0.0.1"),
  KEEPER_INSTANCE_ID: optionalString,
  KEEPER_LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  ALERT_WEBHOOK_URL: optionalString,
});

export type KeeperMode = "paper" | "live";
export type Cluster = "mainnet-beta" | "localnet";

export interface Config {
  cluster: Cluster;
  rpcUrl: string;
  wsUrl: string;
  redisUrl: string | undefined;
  perpsProgramId: string | undefined;
  vaultProgramId: string | undefined;
  indexerUrl: string;
  mode: KeeperMode;
  /** base58 64-byte secret. Never logged; see log.ts redaction. */
  keypair: string | undefined;
  priorityFee: "auto" | bigint;
  maxPriorityFee: bigint;
  crankMinSlots: bigint;
  crankBatch: number;
  tickMs: number;
  listMarkets: boolean;
  minBalanceLamports: bigint;
  healthPort: number;
  healthHost: string;
  instanceId: string;
  logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  alertWebhookUrl: string | undefined;
  params: ProtocolParams;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

export function isLocalUrl(u: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(u).hostname);
  } catch {
    return false;
  }
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${msg}`);
  }
  const e = parsed.data;
  if (e.SOLANA_CLUSTER === "localnet" && (!isLocalUrl(e.SOLANA_RPC_URL) || !isLocalUrl(e.SOLANA_WS_URL))) {
    // A localnet keeper sends transactions in every mode; never let it point at a remote cluster.
    throw new Error("SOLANA_CLUSTER=localnet needs SOLANA_RPC_URL and SOLANA_WS_URL on this machine.");
  }
  return {
    cluster: e.SOLANA_CLUSTER,
    rpcUrl: e.SOLANA_RPC_URL,
    wsUrl: e.SOLANA_WS_URL,
    redisUrl: e.REDIS_URL,
    perpsProgramId: e.PERPS_PROGRAM_ID ?? e.NEXT_PUBLIC_PERPS_PROGRAM_ID,
    vaultProgramId: e.VAULT_PROGRAM_ID ?? e.NEXT_PUBLIC_VAULT_PROGRAM_ID,
    indexerUrl: e.INDEXER_PUBLIC_URL.replace(/\/$/, ""),
    mode: e.KEEPER_MODE,
    keypair: e.KEEPER_KEYPAIR,
    priorityFee: e.KEEPER_PRIORITY_FEE_MICROLAMPORTS === "auto" ? "auto" : BigInt(e.KEEPER_PRIORITY_FEE_MICROLAMPORTS),
    maxPriorityFee: BigInt(e.KEEPER_MAX_PRIORITY_FEE_MICROLAMPORTS),
    crankMinSlots: BigInt(e.KEEPER_CRANK_MIN_SLOTS),
    crankBatch: e.KEEPER_CRANK_BATCH,
    tickMs: e.KEEPER_TICK_MS,
    listMarkets: e.KEEPER_LIST_MARKETS,
    minBalanceLamports: solToLamports(e.KEEPER_MIN_BALANCE_SOL),
    healthPort: e.KEEPER_HEALTH_PORT,
    healthHost: e.KEEPER_HEALTH_HOST,
    instanceId: e.KEEPER_INSTANCE_ID ?? `keeper-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
    logLevel: e.KEEPER_LOG_LEVEL,
    alertWebhookUrl: e.ALERT_WEBHOOK_URL,
    params: paramsFromEnv(env),
  };
}

/**
 * The one switch that decides whether a transaction may leave this process.
 * mainnet: only in live mode. localnet: always (the RPC was checked to be local).
 */
export function maySend(c: Pick<Config, "mode" | "cluster">): boolean {
  if (c.cluster === "localnet") return true;
  return c.mode === "live";
}
