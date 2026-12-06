import { Redis } from "ioredis";
import { address, createKeyPairSignerFromBytes, createSolanaRpc, getBase58Encoder, type Address, type KeyPairSigner } from "@solana/kit";
import { Alerter, webhookSender } from "./alerts";
import { IdleChain, type ChainAdapter } from "./chain";
import { ProgramChain } from "./programChain";
import { loadConfig, maySend } from "./config";
import { PriorityFees } from "./fees";
import { startHealth } from "./health";
import { Keeper } from "./keeper";
import { Leader } from "./leader";
import { createLogger, errMsg } from "./log";
import { TxSender, type SenderRpc } from "./sender";

const cfg = loadConfig();
const log = createLogger(cfg.logLevel);

async function loadSigner(): Promise<KeyPairSigner | undefined> {
  if (!cfg.keypair) return undefined;
  const bytes = getBase58Encoder().encode(cfg.keypair);
  if (bytes.length !== 64) throw new Error("KEEPER_KEYPAIR must be a base58 64-byte secret key.");
  return createKeyPairSignerFromBytes(new Uint8Array(bytes));
}

async function main() {
  const signer = await loadSigner();
  const feePayer: Address | undefined = signer?.address ?? (process.env.KEEPER_PUBKEY ? address(process.env.KEEPER_PUBKEY) : undefined);
  if (cfg.mode === "live" && cfg.cluster === "mainnet-beta" && !signer) throw new Error("KEEPER_MODE=live needs KEEPER_KEYPAIR.");

  const rpc = createSolanaRpc(cfg.rpcUrl);
  const redis = cfg.redisUrl ? new Redis(cfg.redisUrl, { lazyConnect: false, maxRetriesPerRequest: 2 }) : null;
  redis?.on("error", (e) => log.warn({ err: errMsg(e).slice(0, 120) }, "redis error"));

  const source = `thyris keeper (${cfg.cluster}, ${cfg.mode})`;
  const alerter = new Alerter(webhookSender(cfg.alertWebhookUrl), log, { source });
  const fees = new PriorityFees(rpc as never, cfg.priorityFee, cfg.maxPriorityFee);
  const sender = new TxSender(rpc as unknown as SenderRpc, cfg, { ...(signer ? { signer } : {}), ...(feePayer ? { address: feePayer } : {}) }, fees, log);

  // ProgramChain (packages/sdk) once PERPS_PROGRAM_ID / NEXT_PUBLIC_PERPS_PROGRAM_ID is set, else idle.
  // Either way the sender decides whether anything leaves this process (paper mainnet only simulates).
  const chain: ChainAdapter = cfg.perpsProgramId
    ? new ProgramChain(rpc as never, {
        perpsProgramId: cfg.perpsProgramId,
        vaultProgramId: cfg.vaultProgramId,
        feePayer,
        listMarkets: cfg.listMarkets,
        indexerUrl: cfg.indexerUrl,
        log,
      })
    : new IdleChain(rpc as never, feePayer);

  const leader = new Leader(redis, cfg.instanceId, log, () => {});
  const keeper = new Keeper(chain, sender, alerter, leader, feePayer, log, {
    params: cfg.params,
    crankMinSlots: cfg.crankMinSlots,
    crankBatch: cfg.crankBatch,
    listMarkets: cfg.listMarkets,
    maxMarkets: 60,
    minBalanceLamports: cfg.minBalanceLamports,
    mode: cfg.mode,
  });

  log.info(
    {
      cluster: cfg.cluster,
      mode: cfg.mode,
      sends: maySend(cfg) && Boolean(signer),
      feePayer: feePayer ?? null,
      chain: chain.name,
      alerts: cfg.alertWebhookUrl ? "webhook" : "log only",
      instance: cfg.instanceId,
    },
    "keeper starting",
  );
  await leader.start();

  const health = startHealth(cfg.healthHost, cfg.healthPort, () => {
    const age = Date.now() - keeper.stats.lastTickAt;
    const fresh = keeper.stats.lastTickAt > 0 && age < 30_000;
    return {
      ok: leader.isLeader ? fresh : true,
      role: leader.isLeader ? "leader" : "standby",
      mode: cfg.mode,
      cluster: cfg.cluster,
      sends: sender.sends,
      chain: chain.name,
      lastCycleSecsAgo: keeper.stats.lastTickAt ? Math.round(age / 1000) : null,
      slot: keeper.stats.lastSlot,
      consecutiveErrors: keeper.stats.consecutiveErrors,
      actions: keeper.stats.byKind,
      alerts: alerter.activeList().map((c) => ({ key: c.key.split(":")[0], severity: c.severity, text: c.text })),
    };
  });

  let stopping = false;
  let timer: NodeJS.Timeout | null = null;
  const loop = async () => {
    if (stopping) return;
    await keeper.tick();
    if (!stopping) timer = setTimeout(() => void loop(), keeper.ready ? cfg.tickMs : 10_000);
  };
  void loop();

  const shutdown = async (sig: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ sig }, "keeper stopping");
    if (timer) clearTimeout(timer);
    await leader.stop();
    health?.close();
    redis?.disconnect();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("uncaughtException", async (e) => {
    log.fatal({ err: errMsg(e).slice(0, 300) }, "uncaught exception");
    await alerter.event({ key: "crash", severity: "critical", text: `Keeper crashed: ${errMsg(e).slice(0, 200)}. Supervisor should restart it.` });
    process.exit(1);
  });
}

main().catch(async (e) => {
  log.fatal({ err: errMsg(e) }, "keeper failed to start");
  process.exit(1);
});
