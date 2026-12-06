/**
 * Start solana-test-validator on 127.0.0.1 with both programs and real PumpSwap pools.
 *
 * - thyris-perps: target/deploy/thyris_perps.so (anchor build), upgradeable, upgrade authority = .localnet/keys/authority.json
 *   (init_config checks the signer against ProgramData).
 * - thyris-vault: .localnet/deploy/thyris_vault.so (build.sh, `--features localnet`), same authority.
 * - PumpSwap pools from programs/thyris-perps/tests/fixtures/pumpswap-pools.json: pool, base vault, quote vault, mint,
 *   cloned from mainnet with `--clone` (a read-only getMultipleAccounts at genesis). The PumpSwap program itself is
 *   not needed: Thyris only reads those accounts.
 * Ledger: .localnet/ledger (reset on every start). Runs detached; pid in .localnet/validator.pid.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { address } from "@solana/kit";
import { accountData, rpc, sleep } from "./chain";
import {
  DYNAMIC_PORTS,
  FAUCET_PORT,
  fixturePools,
  GOSSIP_PORT,
  LEDGER_DIR,
  LOCALNET,
  MAINNET_READ_URL,
  PERPS_SO,
  POOL_LABELS,
  programIdsFromAnchorToml,
  RPC_PORT,
  RPC_URL,
  VALIDATOR_LOG,
  VALIDATOR_PID,
  VAULT_SO,
} from "./env";
import { ensureKeys, pubkeyOf } from "./keys";

async function rpcAnswers(): Promise<boolean> {
  try {
    await rpc.getSlot().send();
    return true;
  } catch {
    return false;
  }
}

async function main() {
  for (const f of [PERPS_SO, VAULT_SO]) if (!existsSync(f)) throw new Error(`${f} missing: run scripts/localnet/build.sh first`);
  if (await rpcAnswers()) throw new Error(`something already answers on ${RPC_URL}; run \`pnpm localnet:down\` or set LOCALNET_RPC_PORT`);
  mkdirSync(LOCALNET, { recursive: true });
  ensureKeys();
  const ids = programIdsFromAnchorToml();
  const authority = pubkeyOf("authority");
  const pools = fixturePools();
  const clones = pools.flatMap((p) => [p.pool, p.base_vault, p.quote_vault, p.base_mint]);

  const args = [
    "--ledger", LEDGER_DIR,
    "--reset",
    "--quiet",
    "--bind-address", "127.0.0.1",
    "--rpc-port", String(RPC_PORT),
    "--faucet-port", String(FAUCET_PORT),
    "--gossip-port", String(GOSSIP_PORT),
    "--dynamic-port-range", DYNAMIC_PORTS,
    "--limit-ledger-size", "50000000",
    "--url", MAINNET_READ_URL,
    ...clones.flatMap((a) => ["--clone", a]),
    "--upgradeable-program", ids.perps, PERPS_SO, authority,
    "--upgradeable-program", ids.vault, VAULT_SO, authority,
  ];
  const log = openSync(VALIDATOR_LOG, "w");
  const child = spawn("solana-test-validator", args, { detached: true, stdio: ["ignore", log, log] });
  child.unref();
  writeFileSync(VALIDATOR_PID, String(child.pid));
  console.log(`validator pid ${child.pid}, rpc ${RPC_URL}, ledger ${LEDGER_DIR}`);
  console.log(`cloning ${clones.length} PumpSwap accounts (read-only) from ${new URL(MAINNET_READ_URL).host}`);

  let exited: number | null = null;
  child.on("exit", (code) => (exited = code ?? -1));
  const until = Date.now() + 120_000;
  for (;;) {
    if (exited !== null) throw new Error(`solana-test-validator exited (${exited}); see ${VALIDATOR_LOG}`);
    if (await rpcAnswers()) {
      try {
        const h = await rpc.getHealth().send();
        if (h === "ok") break;
      } catch {
        /* starting */
      }
    }
    if (Date.now() > until) throw new Error(`validator not healthy after 120 s; see ${VALIDATOR_LOG}`);
    await sleep(500);
  }

  for (const [name, id] of Object.entries(ids)) {
    const a = await accountData(address(id));
    if (!a) throw new Error(`program ${name} (${id}) not loaded`);
    console.log(`program ${name.padEnd(5)} ${id} loaded (upgrade authority ${authority})`);
  }
  for (const [i, p] of pools.entries()) {
    const accs = await Promise.all([p.pool, p.base_vault, p.quote_vault, p.base_mint].map((a) => accountData(address(a))));
    if (accs.some((a) => !a)) throw new Error(`clone missing for pool ${p.pool}`);
    console.log(`pool ${POOL_LABELS[i]} ${p.pool} cloned (owner ${accs[0]!.owner})`);
  }
  console.log(`slot ${await rpc.getSlot({ commitment: "confirmed" }).send()}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
