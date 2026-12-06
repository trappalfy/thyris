import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Localnet harness constants. Everything this harness sends goes to the validator on 127.0.0.1.
 * The only mainnet access is read-only: solana-test-validator `--clone` reads the PumpSwap
 * accounts below from MAINNET_READ_URL once, when it creates the genesis.
 */

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const LOCALNET = path.join(ROOT, ".localnet");
export const KEYS_DIR = path.join(LOCALNET, "keys");
export const LEDGER_DIR = path.join(LOCALNET, "ledger");
export const STATE_FILE = path.join(LOCALNET, "state.json");
export const REPORT_FILE = path.join(LOCALNET, "e2e-report.json");
export const VALIDATOR_LOG = path.join(LOCALNET, "validator.log");
export const VALIDATOR_PID = path.join(LOCALNET, "validator.pid");
export const KEEPER_LOG = path.join(LOCALNET, "keeper.log");
export const KEEPER_PID = path.join(LOCALNET, "keeper.pid");

/** Ports away from the defaults (8899/8900/9900 may belong to another local validator). */
export const RPC_PORT = Number(process.env.LOCALNET_RPC_PORT ?? 18899);
export const WS_PORT = RPC_PORT + 1;
export const FAUCET_PORT = Number(process.env.LOCALNET_FAUCET_PORT ?? 19900);
export const GOSSIP_PORT = Number(process.env.LOCALNET_GOSSIP_PORT ?? 18001);
export const DYNAMIC_PORTS = process.env.LOCALNET_DYNAMIC_PORTS ?? "18010-18060";
export const KEEPER_HEALTH_PORT = Number(process.env.LOCALNET_KEEPER_HEALTH_PORT ?? 18788);
export const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
export const WS_URL = `ws://127.0.0.1:${WS_PORT}`;

/** Read-only source for `--clone` (getMultipleAccounts at genesis). Never used to send. */
export const MAINNET_READ_URL = process.env.LOCALNET_CLONE_URL ?? "https://api.mainnet-beta.solana.com";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** Throws unless `url` points at this machine. Called before anything is sent. */
export function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!LOCAL_HOSTS.has(host)) throw new Error(`refusing to send to ${host}: the localnet harness only talks to 127.0.0.1`);
}
assertLocal(RPC_URL);
assertLocal(WS_URL);

export const PERPS_SO = path.join(ROOT, "target/deploy/thyris_perps.so");
/** thyris-vault built with `--features localnet` by build.sh (cluster id = keccak("thyris/cluster/localnet")) */
export const VAULT_SO = path.join(LOCALNET, "deploy/thyris_vault.so");

/** Program ids from Anchor.toml ([programs.localnet]). */
export function programIdsFromAnchorToml(): { perps: string; vault: string } {
  const toml = readFileSync(path.join(ROOT, "Anchor.toml"), "utf8");
  const section = toml.split("[programs.localnet]")[1]?.split("[")[0] ?? "";
  const get = (name: string) => {
    const m = section.match(new RegExp(`${name}\\s*=\\s*"([1-9A-HJ-NP-Za-km-z]{32,44})"`));
    if (!m) throw new Error(`Anchor.toml has no [programs.localnet] ${name}`);
    return m[1]!;
  };
  return { perps: get("thyris_perps"), vault: get("thyris_vault") };
}

export interface FixturePool {
  pool: string;
  base_vault: string;
  quote_vault: string;
  base_mint: string;
}

/** Canonical WSOL PumpSwap pools used by the program tests; the harness clones their live state. */
export function fixturePools(): FixturePool[] {
  const f = JSON.parse(readFileSync(path.join(ROOT, "programs/thyris-perps/tests/fixtures/pumpswap-pools.json"), "utf8")) as { pools: FixturePool[] };
  return f.pools;
}

/** Labels used in output instead of token names. */
export const POOL_LABELS = ["TOKEN_A", "TOKEN_B", "TOKEN_C"];
