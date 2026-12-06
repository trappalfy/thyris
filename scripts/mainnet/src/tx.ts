import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createKeyPairSignerFromBytes,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";

export const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const CU_PROGRAM = address("ComputeBudget111111111111111111111111111111");

export interface Ctx {
  cluster: "mainnet-beta" | "localnet";
  rpcUrl: string;
  rpc: ReturnType<typeof createSolanaRpc>;
  /** only the owner passes --send; without it nothing leaves this machine except reads and simulations */
  send: boolean;
  priorityMicroLamports: bigint;
}

/** Signers backed by a key (signers made from a bare public key can only be simulated). */
const REAL = new WeakSet<object>();
export const isReal = (s: TransactionSigner) => REAL.has(s);

/** A signer from a Solana CLI keypair file (owner's machine only), or a placeholder for a public key. */
export async function signerFrom(opts: { keypair?: string | undefined; pubkey?: string | undefined }, role: string): Promise<TransactionSigner> {
  if (opts.keypair) {
    const bytes = Uint8Array.from(JSON.parse(readFileSync(opts.keypair.replace(/^~/, process.env.HOME ?? "~"), "utf8")) as number[]);
    const s = await createKeyPairSignerFromBytes(bytes);
    bytes.fill(0);
    REAL.add(s);
    return s;
  }
  if (opts.pubkey) return createNoopSigner(address(opts.pubkey));
  throw new Error(`${role}: pass a public key (dry run) or a keypair file (owner, with --send)`);
}

function cuLimitIx(units: number): Instruction {
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, units, true);
  return { programAddress: CU_PROGRAM, data };
}
function cuPriceIx(micro: bigint): Instruction {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, micro, true);
  return { programAddress: CU_PROGRAM, data };
}

async function message(ctx: Ctx, ixs: Instruction[], feePayer: TransactionSigner, budget: { units?: number }) {
  const { value: bh } = await ctx.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const pre = budget.units ? [cuLimitIx(budget.units), cuPriceIx(ctx.priorityMicroLamports)] : [];
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions([...pre, ...ixs], m),
  );
}

export interface Simulation {
  ok: boolean;
  err: unknown;
  units: number;
  logs: string[];
}

/** Simulate without signatures (sigVerify off, fresh blockhash). A read: nothing is sent. */
export async function simulate(ctx: Ctx, ixs: Instruction[], feePayer: TransactionSigner): Promise<Simulation> {
  const msg = await message(ctx, ixs, createNoopSigner(feePayer.address), { units: 1_400_000 });
  const wire = getBase64EncodedWireTransaction(compileTransaction(msg));
  const { value } = await ctx.rpc.simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }).send();
  return { ok: !value.err, err: value.err, units: Number(value.unitsConsumed ?? 0), logs: [...(value.logs ?? [])] };
}

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

export function printSimulation(sim: Simulation) {
  console.log(`  simulation: ${sim.ok ? "ok" : `FAILED ${json(sim.err)}`}, ${sim.units} CU`);
  const tail = sim.logs.filter((l) => !l.startsWith("Program ComputeBudget")).slice(sim.ok ? -6 : -14);
  for (const l of tail) console.log(`    ${l}`);
}

/** Ask the owner to type a phrase on this terminal. Refuses when stdin is not a terminal. */
async function typed(phrase: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    console.error("Refusing to send: no terminal to confirm on.");
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Type "${phrase}" to send, anything else cancels: `);
  rl.close();
  return answer.trim() === phrase;
}

export interface Plan {
  /** what this does, in one line */
  action: string;
  /** SOL that leaves the signer's wallet beyond fees and rent, for the summary */
  moves?: string;
  instructions: Instruction[];
  feePayer: TransactionSigner;
  signers: TransactionSigner[];
}

/**
 * Dry run (default): print the plan and the simulation. With --send (owner only): check the cluster's genesis hash,
 * show who signs and what moves, require a typed confirmation, then sign, send and wait for `confirmed`.
 */
export async function execute(ctx: Ctx, p: Plan): Promise<void> {
  console.log(`\n${p.action}`);
  console.log(`  cluster: ${ctx.cluster} (${ctx.rpcUrl.replace(/(api[-_]?key=)[^&]+/i, "$1***")})`);
  console.log(`  fee payer: ${p.feePayer.address}`);
  console.log(`  signers: ${[...new Set(p.signers.map((s) => s.address))].join(", ")}`);
  if (p.moves) console.log(`  moves: ${p.moves}`);
  const sim = await simulate(ctx, p.instructions, p.feePayer);
  printSimulation(sim);
  if (!ctx.send) {
    console.log("  dry run: nothing was sent. The owner adds --send and a keypair file to send it.");
    return;
  }
  if (!sim.ok) throw new Error("Simulation failed; not sending.");
  const missing = [p.feePayer, ...p.signers].filter((s) => !isReal(s));
  if (missing.length) throw new Error(`--send needs keypair files for: ${[...new Set(missing.map((s) => s.address))].join(", ")}`);
  const genesis = await ctx.rpc.getGenesisHash().send();
  if (ctx.cluster === "mainnet-beta" && genesis !== MAINNET_GENESIS) throw new Error(`RPC genesis ${genesis} is not mainnet-beta`);
  if (ctx.cluster === "localnet" && genesis === MAINNET_GENESIS) throw new Error("--cluster localnet but the RPC is mainnet");
  if (!(await typed(ctx.cluster === "mainnet-beta" ? "send to mainnet" : "send"))) {
    console.log("  cancelled, nothing was sent.");
    return;
  }
  const units = Math.ceil(Math.max(sim.units, 5_000) * 1.2);
  const msg = await message(ctx, p.instructions, p.feePayer, { units });
  const signed = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(signed);
  await ctx.rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  console.log(`  sent ${sig}`);
  for (let i = 0; i < 120; i++) {
    const { value } = await ctx.rpc.getSignatureStatuses([sig]).send();
    const st = value[0];
    if (st?.err) throw new Error(`failed on chain: ${json(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
      console.log("  confirmed");
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`not confirmed after 2 minutes; check ${sig} in an explorer before retrying`);
}

/**
 * For actions the Squads multisig must sign: the unsigned transaction (fee payer = the multisig vault) as base58
 * (what Squads' TX Builder imports, see docs/launch.md) and base64, plus every instruction spelled out. No
 * compute-budget instructions, so only the program's own instructions land in the proposal. Nothing is signed or sent here.
 */
export async function exportForMultisig(ctx: Ctx, p: Plan): Promise<void> {
  console.log(`\n${p.action}  (for the multisig: nothing is sent)`);
  const sim = await simulate(ctx, p.instructions, p.feePayer);
  printSimulation(sim);
  if (!sim.ok) console.log("  note: if the multisig vault holds no SOL the simulation cannot pay its fee; the instruction itself may still be fine.");
  const msg = await message(ctx, p.instructions, createNoopSigner(p.feePayer.address), {});
  const bytes = new Uint8Array(getTransactionEncoder().encode(compileTransaction(msg)));
  console.log("\n  unsigned transaction, base58:");
  console.log(`  ${getBase58Decoder().decode(bytes)}`);
  console.log("\n  unsigned transaction, base64:");
  console.log(`  ${Buffer.from(bytes).toString("base64")}`);
  console.log("\n  instructions:");
  for (const ix of p.instructions) console.log(`  ${json(describeIx(ix))}`);
}

export function describeIx(ix: Instruction) {
  const roles = ["readonly", "writable", "readonly signer", "writable signer"];
  return {
    programId: ix.programAddress,
    accounts: (ix.accounts ?? []).map((a) => ({ address: a.address, role: roles[a.role] })),
    dataBase58: getBase58Decoder().decode(ix.data ?? new Uint8Array()),
  };
}

export function rpcFor(url: string) {
  return createSolanaRpc(url);
}

export type { Address };
