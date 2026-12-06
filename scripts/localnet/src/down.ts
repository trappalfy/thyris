/**
 * Stop what the harness started: the keeper (if an e2e run left it) and the validator.
 * A pid is only signalled if its command line is the one we started (no stray kills after pid reuse).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { KEEPER_PID, LEDGER_DIR, VALIDATOR_PID } from "./env";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function commandOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

async function stop(pidFile: string, expect: (cmd: string) => boolean, name: string) {
  if (!existsSync(pidFile)) return;
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  const cmd = Number.isFinite(pid) ? commandOf(pid) : null;
  if (!cmd || !expect(cmd)) {
    rmSync(pidFile, { force: true });
    return;
  }
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 50 && commandOf(pid); i++) await sleep(200);
  if (commandOf(pid)) process.kill(pid, "SIGKILL");
  rmSync(pidFile, { force: true });
  console.log(`stopped ${name} (pid ${pid})`);
}

async function main() {
  await stop(KEEPER_PID, (c) => c.includes("apps/keeper") && c.includes("src/main.ts"), "keeper");
  await stop(VALIDATOR_PID, (c) => c.includes("solana-test-validator") && c.includes(LEDGER_DIR), "validator");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
