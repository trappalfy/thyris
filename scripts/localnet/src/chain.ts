import {
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type Signature,
  type TransactionSigner,
} from "@solana/kit";
import { assertLocal, RPC_URL } from "./env";

assertLocal(RPC_URL);
export const rpc = createSolanaRpc(RPC_URL);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const LAMPORTS = 1_000_000_000n;
export const sol = (l: bigint) => (Number(l) / 1e9).toFixed(6);

/** Compute units of one top-level instruction, read from the program logs. */
export interface IxCu {
  program: string;
  name: string;
  cu: number;
}

export interface Landed {
  label: string;
  signature: string;
  slot: bigint;
  /** meta.computeUnitsConsumed (whole transaction) */
  cu: number;
  ix: IxCu[];
  logs: string[];
  size: number;
}

/**
 * Per top-level instruction CU from "Program X consumed N of M compute units" at depth 1.
 * Names come from Anchor's "Program log: Instruction: Name". Builtins (System, ComputeBudget) log no CU.
 */
export function parseIxCu(logs: readonly string[]): IxCu[] {
  const out: IxCu[] = [];
  let depth = 0;
  let cur: IxCu | null = null;
  for (const l of logs) {
    const inv = l.match(/^Program (\S+) invoke \[(\d+)\]$/);
    if (inv) {
      depth = Number(inv[2]);
      if (depth === 1) cur = { program: inv[1]!, name: "?", cu: 0 };
      continue;
    }
    if (depth === 1 && cur) {
      const name = l.match(/^Program log: Instruction: (\w+)/);
      if (name && cur.name === "?") cur.name = name[1]!;
      const used = l.match(/^Program (\S+) consumed (\d+) of \d+ compute units$/);
      if (used && used[1] === cur.program) cur.cu = Number(used[2]);
    }
    const done = l.match(/^Program (\S+) (success|failed)/);
    if (done) {
      if (depth === 1 && cur) {
        if (cur.cu > 0) out.push(cur);
        cur = null;
      }
      depth = Math.max(0, depth - 1);
    }
  }
  return out;
}

/** Error text with the program logs, if the RPC returned any (preflight failures carry them). */
export function errText(e: unknown): string {
  const parts: string[] = [];
  let cur: unknown = e;
  for (let i = 0; i < 4 && cur; i++) {
    const o = cur as { message?: string; context?: { logs?: string[] }; cause?: unknown };
    if (o.message) parts.push(o.message);
    if (o.context?.logs) parts.push(...o.context.logs);
    cur = o.cause;
  }
  return parts.join("\n") || String(e);
}

export async function confirm(signature: string, timeoutMs = 30_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const { value } = await rpc.getSignatureStatuses([signature as Signature]).send();
    const st = value[0];
    if (st?.err) throw new Error(`transaction ${signature} failed: ${JSON.stringify(st.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return;
    await sleep(150);
  }
  throw new Error(`transaction ${signature} not confirmed in ${timeoutMs} ms`);
}

/** Landed transaction details: slot, CU, logs. */
export async function landed(label: string, signature: string): Promise<Landed> {
  for (let i = 0; i < 40; i++) {
    const tx = await rpc
      .getTransaction(signature as Signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0, encoding: "base64" })
      .send();
    if (tx) {
      const logs = [...(tx.meta?.logMessages ?? [])];
      const size = Buffer.from(tx.transaction[0], "base64").length;
      return { label, signature, slot: tx.slot, cu: Number(tx.meta?.computeUnitsConsumed ?? 0), ix: parseIxCu(logs), logs, size };
    }
    await sleep(150);
  }
  throw new Error(`transaction ${signature} not found`);
}

/**
 * Sign with every signer the instructions carry plus the fee payer, send to the local validator
 * (preflight on), wait for "confirmed" and return slot, CU and logs.
 */
export async function send(label: string, ixs: Instruction[], payer: TransactionSigner, opts: { legacy?: boolean } = {}): Promise<Landed> {
  const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const msg = pipe(
    createTransactionMessage({ version: opts.legacy ? "legacy" : 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const wire = getBase64EncodedWireTransaction(signed);
  const size = getTransactionEncoder().encode(signed).length;
  const signature = getSignatureFromTransaction(signed);
  await rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send();
  await confirm(signature);
  const l = await landed(label, signature);
  return { ...l, size };
}

/** Send and expect a refusal whose logs or message match `pattern`. Returns the error text. */
export async function sendExpectFail(label: string, ixs: Instruction[], payer: TransactionSigner, pattern: RegExp, opts: { legacy?: boolean } = {}): Promise<string> {
  try {
    await send(label, ixs, payer, opts);
  } catch (e) {
    const t = errText(e);
    if (!pattern.test(t)) throw new Error(`${label}: failed, but not with ${pattern}:\n${t.slice(0, 1500)}`);
    return t;
  }
  throw new Error(`${label}: expected a refusal matching ${pattern}, but it landed`);
}

export async function airdrop(to: Address, lamports: bigint): Promise<void> {
  const sig = await rpc.requestAirdrop(to, lamports as never, { commitment: "confirmed" }).send();
  await confirm(sig);
}

export async function balance(a: Address): Promise<bigint> {
  return (await rpc.getBalance(a, { commitment: "confirmed" }).send()).value;
}

export async function slotNow(): Promise<bigint> {
  return rpc.getSlot({ commitment: "confirmed" }).send();
}

/** Raw account data (base64 decoded) or null. */
export async function accountData(a: Address): Promise<{ owner: string; lamports: bigint; data: Uint8Array } | null> {
  const { value } = await rpc.getAccountInfo(a, { encoding: "base64", commitment: "confirmed" }).send();
  if (!value) return null;
  return { owner: value.owner, lamports: value.lamports, data: new Uint8Array(Buffer.from(value.data[0], "base64")) };
}

export async function waitForSlot(target: bigint, timeoutMs = 120_000): Promise<bigint> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const s = await slotNow();
    if (s >= target) return s;
    if (Date.now() > until) throw new Error(`slot ${target} not reached (at ${s})`);
    await sleep(200);
  }
}

/** Poll `fn` until it returns a value (not undefined), or time out. */
export async function waitFor<T>(what: string, fn: () => Promise<T | undefined>, timeoutMs = 60_000, everyMs = 250): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

/** Newest-first signatures that touched `a` (validator keeps transaction history). */
export async function signaturesFor(a: Address): Promise<{ signature: string; slot: bigint; err: unknown }[]> {
  const res = await rpc.getSignaturesForAddress(a, { commitment: "confirmed", limit: 50 }).send();
  return res.map((r) => ({ signature: r.signature, slot: r.slot, err: r.err }));
}
