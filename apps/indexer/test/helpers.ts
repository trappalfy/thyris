import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RawAccount } from "../src/rpc";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

export function fixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(path.join(dir, name), "utf8")) as T;
}

export interface PoolFixture {
  slot: number;
  accounts: Record<string, { owner: string; lamports: number; data: string }>;
}

/** Accounts in the order they were fetched: pool, base vault, quote vault, mint. */
export function poolFixture(name: string): { slot: bigint; keys: string[]; accounts: RawAccount[] } {
  const f = fixture<PoolFixture>(name);
  const keys = Object.keys(f.accounts);
  return {
    slot: BigInt(f.slot),
    keys,
    accounts: keys.map((k) => {
      const a = f.accounts[k]!;
      return { owner: a.owner, lamports: a.lamports, executable: false, data: Buffer.from(a.data, "base64") };
    }),
  };
}

export const silentLog = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  trace() {},
  fatal() {},
  child() {
    return silentLog;
  },
  level: "silent",
} as unknown as import("../src/log").Logger;
