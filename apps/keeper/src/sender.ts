import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { maySend, type Cluster, type KeeperMode } from "./config";
import { setComputeUnitLimitIx, setComputeUnitPriceIx, txFeeLamports, type PriorityFees } from "./fees";
import { errMsg, txErrorDetail, type Logger } from "./log";

/** Instructions for one transaction, built by the chain adapter. */
export interface BuiltTx {
  label: string;
  instructions: Instruction[];
  /** expected compute units (the limit is set 15% above) */
  computeUnits: number;
  /** accounts the transaction writes, for the priority fee market */
  writable: Address[];
}

export type SubmitResult =
  | { status: "sent"; signature: string; feeLamports: bigint }
  | { status: "simulated"; ok: boolean; error: string | null; unitsConsumed: bigint | null; logs: string[]; feeLamports: bigint }
  | { status: "planned" }
  | { status: "failed"; error: string };

type Blockhash = { blockhash: string; lastValidBlockHeight: bigint };

/** The RPC calls the sender uses; the real kit RPC satisfies this shape. */
export interface SenderRpc {
  getLatestBlockhash(cfg?: { commitment?: "processed" | "confirmed" | "finalized" }): { send(): Promise<{ value: Blockhash }> };
  simulateTransaction(
    wire: string,
    cfg: { encoding: "base64"; sigVerify: false; replaceRecentBlockhash: true; commitment?: "processed" | "confirmed" },
  ): { send(): Promise<{ value: { err: unknown; logs: readonly string[] | null; unitsConsumed?: bigint | number | null } }> };
  sendTransaction(
    wire: string,
    cfg: { encoding: "base64"; skipPreflight?: boolean; preflightCommitment?: "processed" | "confirmed" },
  ): { send(): Promise<string> };
}

export interface FeePayer {
  /** present in live mode (and optionally in paper mode on localnet) */
  signer?: TransactionSigner;
  /** paper mode can simulate with just the public key */
  address?: Address;
}

const CU_MARGIN = 1.15;
const BLOCKHASH_TTL_MS = 2_000;

/**
 * Builds, prices and either sends or simulates keeper transactions.
 * The only call to `sendTransaction` in the keeper is below, behind `maySend` (paper mainnet never sends).
 */
export class TxSender {
  private bh: { at: number; value: Blockhash } | null = null;
  readonly sends: boolean;

  constructor(
    private readonly rpc: SenderRpc,
    private readonly cfg: { mode: KeeperMode; cluster: Cluster },
    private readonly payer: FeePayer,
    private readonly fees: PriorityFees,
    private readonly log: Logger,
  ) {
    this.sends = maySend(cfg) && Boolean(payer.signer);
  }

  private feePayerAddress(): Address | undefined {
    return this.payer.signer?.address ?? this.payer.address;
  }

  private async blockhash(): Promise<Blockhash> {
    if (this.bh && Date.now() - this.bh.at < BLOCKHASH_TTL_MS) return this.bh.value;
    const { value } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    this.bh = { at: Date.now(), value };
    return value;
  }

  async submit(tx: BuiltTx): Promise<SubmitResult> {
    const payerAddr = this.feePayerAddress();
    if (!payerAddr) return { status: "planned" };
    try {
      const cuLimit = Math.min(1_400_000, Math.ceil(tx.computeUnits * CU_MARGIN));
      const price = await this.fees.get(tx.writable);
      const feeLamports = txFeeLamports(1, cuLimit, price);
      const ixs = [setComputeUnitLimitIx(cuLimit), setComputeUnitPriceIx(price), ...tx.instructions];
      const bh = await this.blockhash();
      const base = pipe(createTransactionMessage({ version: 0 }), (m) => setTransactionMessageLifetimeUsingBlockhash(bh as never, m));

      if (this.sends && this.payer.signer) {
        const msg = appendTransactionMessageInstructions(ixs, setTransactionMessageFeePayerSigner(this.payer.signer, base));
        const signed = await signTransactionMessageWithSigners(msg);
        const wire = getBase64EncodedWireTransaction(signed);
        await this.rpc.sendTransaction(wire, { encoding: "base64", skipPreflight: false, preflightCommitment: "processed" }).send();
        const signature = getSignatureFromTransaction(signed);
        this.log.info({ label: tx.label, signature, cuLimit, priority: String(price) }, "sent");
        return { status: "sent", signature, feeLamports };
      }

      // paper: simulate with the fee payer's public key, signatures not verified, nothing broadcast
      const msg = appendTransactionMessageInstructions(ixs, setTransactionMessageFeePayer(payerAddr, base));
      const wire = getBase64EncodedWireTransaction(compileTransaction(msg));
      const sim = await this.rpc
        .simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "processed" })
        .send();
      const ok = sim.value.err == null;
      const error = ok ? null : JSON.stringify(sim.value.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
      const units = sim.value.unitsConsumed == null ? null : BigInt(sim.value.unitsConsumed);
      this.log.info({ label: tx.label, ok, error, units: units?.toString() ?? null }, "simulated (paper)");
      return { status: "simulated", ok, error, unitsConsumed: units, logs: [...(sim.value.logs ?? [])].slice(-20), feeLamports };
    } catch (e) {
      const detail = txErrorDetail(e);
      this.log.warn({ label: tx.label, err: detail.slice(0, 400) }, "submit failed");
      return { status: "failed", error: detail };
    }
  }
}
