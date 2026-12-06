"use client";

import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  getBase58Decoder,
  getBase64Decoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { env } from "./env";
import { CHAIN, getWalletState, walletFeature } from "./wallet";

/**
 * Transactions signed by the user's wallet through Wallet Standard. The app never holds a key:
 * it builds the message, the wallet signs (and usually sends), the app waits for confirmation.
 */

let rpcClient: ReturnType<typeof createSolanaRpc> | null = null;
export const rpc = () => (rpcClient ??= createSolanaRpc(env.rpcUrl));

export class TxError extends Error {
  constructor(
    message: string,
    readonly kind: "wallet" | "rejected" | "failed" | "timeout",
    readonly code?: number,
  ) {
    super(message);
  }
}

/** A placeholder signer for the connected wallet: instruction builders need one, the wallet signs later. */
export function walletSigner(owner: string): TransactionSigner {
  return createNoopSigner(address(owner));
}

type SignAndSend = {
  signAndSendTransaction(...inputs: { account: unknown; transaction: Uint8Array; chain?: string; options?: { preflightCommitment?: string } }[]): Promise<readonly { signature: Uint8Array }[]>;
};
type SignOnly = {
  signTransaction(...inputs: { account: unknown; transaction: Uint8Array; chain?: string }[]): Promise<readonly { signedTransaction: Uint8Array }[]>;
};

const CU_PROGRAM = address("ComputeBudget111111111111111111111111111111");
function cuLimitIx(units: number): Instruction {
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, units, true);
  return { programAddress: CU_PROGRAM, data };
}
function cuPriceIx(microLamports: bigint): Instruction {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, microLamports, true);
  return { programAddress: CU_PROGRAM, data };
}

/** p75 of recent priority fees on the written accounts, 1k..200k micro-lamports per CU. */
async function priorityFee(writable: Address[]): Promise<bigint> {
  try {
    const res = await rpc().getRecentPrioritizationFees(writable.slice(0, 128)).send();
    const v = res.map((r) => BigInt(r.prioritizationFee)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const p = v.length ? v[Math.min(v.length - 1, Math.ceil(v.length * 0.75) - 1)]! : 0n;
    return p < 1_000n ? 1_000n : p > 200_000n ? 200_000n : p;
  } catch {
    return 10_000n;
  }
}

const isReject = (e: unknown) => e instanceof Error && /reject|cancel|denied|declined/i.test(e.message);

/** Custom program error code from a failed status (InstructionError [ix, { Custom: n }]). */
function customCode(err: unknown): number | undefined {
  const s = JSON.stringify(err, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
  const m = s.match(/"Custom":(\d+)/);
  return m ? Number(m[1]) : undefined;
}

/** Wallets report preflight failures as text ("custom program error: 0x1771"). */
function codeFromError(e: unknown): number | undefined {
  const c = customCode(e);
  if (c !== undefined) return c;
  const m = e instanceof Error ? e.message.match(/custom program error: 0x([0-9a-f]+)/i) : null;
  return m ? parseInt(m[1]!, 16) : undefined;
}

export interface SendOptions {
  /** compute units the instructions need (limit is set 20% above) */
  computeUnits: number;
  /** maps a program error code to a sentence for the user */
  explain?: (code: number) => string | undefined;
}

/** Build, have the wallet sign and send, then wait for `confirmed`. Returns the signature. */
export async function sendWithWallet(instructions: Instruction[], o: SendOptions): Promise<string> {
  const { wallet, account } = getWalletState();
  if (!wallet || !account) throw new TxError("Connect your wallet first.", "wallet");
  const payer = walletSigner(account.address);
  const writable = instructions.flatMap((ix) => (ix.accounts ?? []).filter((a) => a.role === 1 || a.role === 3).map((a) => a.address));
  const [{ value: bh }, price] = await Promise.all([rpc().getLatestBlockhash({ commitment: "confirmed" }).send(), priorityFee(writable)]);

  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions([cuLimitIx(Math.ceil(o.computeUnits * 1.2)), cuPriceIx(price), ...instructions], m),
  );
  const bytes = new Uint8Array(getTransactionEncoder().encode(compileTransaction(msg)));

  let signature: string;
  try {
    const both = walletFeature<SignAndSend>(wallet, "solana:signAndSendTransaction");
    if (both) {
      const [out] = await both.signAndSendTransaction({ account, transaction: bytes, chain: CHAIN, options: { preflightCommitment: "confirmed" } });
      signature = getBase58Decoder().decode(out!.signature);
    } else {
      const only = walletFeature<SignOnly>(wallet, "solana:signTransaction");
      if (!only) throw new TxError("This wallet cannot sign Solana transactions.", "wallet");
      const [out] = await only.signTransaction({ account, transaction: bytes, chain: CHAIN });
      const wire = getBase64Decoder().decode(out!.signedTransaction);
      signature = await rpc().sendTransaction(wire as never, { encoding: "base64", preflightCommitment: "confirmed" }).send();
    }
  } catch (e) {
    if (e instanceof TxError) throw e;
    if (isReject(e)) throw new TxError("You cancelled the transaction in your wallet.", "rejected");
    const code = codeFromError(e);
    const known = code !== undefined ? o.explain?.(code) : undefined;
    throw new TxError(known ?? "The transaction did not go through. Nothing was sent.", "failed", code);
  }

  // wait for confirmation until the blockhash expires
  const deadline = Date.now() + 75_000;
  while (Date.now() < deadline) {
    const { value } = await rpc().getSignatureStatuses([signature as never]).send();
    const st = value[0];
    if (st?.err) {
      const code = customCode(st.err);
      throw new TxError((code !== undefined && o.explain?.(code)) || "The transaction failed on chain. Your funds did not move.", "failed", code);
    }
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return signature;
    const height = await rpc().getBlockHeight({ commitment: "confirmed" }).send();
    if (height > bh.lastValidBlockHeight) break;
    await new Promise((r) => setTimeout(r, 900));
  }
  throw new TxError("The network did not confirm the transaction in time. Check your wallet history before trying again.", "timeout");
}
