"use client";

import { getAddressEncoder, address as toAddress, type Address } from "@solana/kit";
import { findVault, programIds, vaultIx } from "@thyris/sdk";
import { env } from "./env";
import { rpc, sendWithWallet, walletSigner } from "./tx";

/**
 * thyris-vault from the browser (§4.5). Vault PDA = ["vault", owner_wallet, [index]]. Instructions come
 * from the generated client in packages/sdk; the wallet signs and pays fees. Withdrawals and recovery
 * cancel carry a Winternitz signature made in this browser (packages/pq) and no wallet signature.
 */

export const vaultProgramConfigured = Boolean(env.vaultProgramId);
export const ids = programIds(env.vaultProgramId || null, env.perpsProgramId || null);

export interface VaultState {
  address: string;
  owner: string;
  index: number;
  pqPubkey: Uint8Array;
  epoch: bigint;
  /** lamports above the rent-exempt minimum */
  balance: bigint;
  /** unix seconds */
  recovery: { active: boolean; startedAt: number; unlockAt: number };
  /** close_vault ran: deposits and new trades are refused; late payouts can still be withdrawn with the vault key */
  closed: boolean;
}

/** The address of the wallet's current vault (see `currentVault`). */
export async function vaultAddress(owner: string): Promise<string> {
  if (!env.vaultProgramId) throw new VaultUnavailable();
  return (await currentVault(owner)).address;
}

export function addressBytes(a: string): Uint8Array {
  return new Uint8Array(getAddressEncoder().encode(toAddress(a)));
}

export class VaultUnavailable extends Error {
  constructor() {
    super("The vault opens at launch. Until then you can trade with test funds.");
  }
}

/** thyris-vault errors (docs/programs.md §4) in the interface's words. */
export function explainVaultError(code: number): string | undefined {
  switch (code) {
    case 6000:
      return "The vault key did not match. Check that you unlocked the right key.";
    case 6001:
    case 6002:
      return "The next vault key was not valid. Try again.";
    case 6003:
      return "Recovery is running. Cancel it with your vault key first.";
    case 6004:
      return "No recovery is running.";
    case 6005:
      return "Recovery is still locked. Try again after the unlock date.";
    case 6006:
      return "Not enough free margin in the vault.";
    case 6007:
      return "Enter an amount above zero.";
    case 6009:
      return "This vault is closed. Any SOL that still arrives can be withdrawn with your vault key.";
    default:
      return undefined;
  }
}

let rentCache: bigint | null = null;
async function vaultRent(): Promise<bigint> {
  rentCache ??= await rpc().getMinimumBalanceForRentExemption(BigInt(vaultIx.getVaultSize())).send();
  return rentCache;
}

/**
 * A closed vault stays on chain as a tombstone and cannot be opened again (M1), so a wallet's current
 * vault is the lowest index that is either free or not closed. Closing is permanent, so the index found
 * is cached and the scan resumes from it.
 */
const indexOf = new Map<string, number>();

async function currentVault(owner: string) {
  for (let i = indexOf.get(owner) ?? 0; i < 256; i++) {
    const address = await findVault(ids, toAddress(owner), i);
    const acct = await vaultIx.fetchMaybeVault(rpc(), address, { commitment: "confirmed" });
    if (acct.exists && acct.data.closed) continue;
    indexOf.set(owner, i);
    return { address, index: i, acct };
  }
  throw new Error("This wallet has no free vault slot left.");
}

/** Current vault address without a fetch once the index is known. */
export async function pda(owner: string): Promise<Address> {
  const i = indexOf.get(owner);
  return i === undefined ? (await currentVault(owner)).address : findVault(ids, toAddress(owner), i);
}

const send = (ixs: Parameters<typeof sendWithWallet>[0], computeUnits: number) => sendWithWallet(ixs, { computeUnits, explain: explainVaultError });

export const vaultChain = {
  async fetch(owner: string): Promise<VaultState | null> {
    if (!vaultProgramConfigured) return null;
    const { address: at, acct } = await currentVault(owner);
    if (!acct.exists) return null;
    const rent = await vaultRent();
    const lamports = BigInt(acct.lamports);
    const d = acct.data;
    return {
      address: at,
      owner: d.ownerWallet,
      index: d.index,
      pqPubkey: new Uint8Array(d.pqPubkey),
      epoch: d.epoch,
      balance: lamports > rent ? lamports - rent : 0n,
      recovery: { active: d.recovery.active, startedAt: Number(d.recovery.startedAt), unlockAt: Number(d.recovery.unlockAt) },
      closed: d.closed,
    };
  },

  async open(owner: string, pqPubkey: Uint8Array): Promise<string> {
    if (!vaultProgramConfigured) throw new VaultUnavailable();
    const { address, index } = await currentVault(owner);
    const ix = vaultIx.getOpenVaultInstruction({ ownerWallet: walletSigner(owner), vault: address, index, pqPubkey }, { programAddress: ids.vault });
    return send([ix], 25_000);
  },

  async deposit(owner: string, lamports: bigint): Promise<string> {
    if (!vaultProgramConfigured) throw new VaultUnavailable();
    const ix = vaultIx.getDepositInstruction({ from: walletSigner(owner), vault: await pda(owner), amount: lamports }, { programAddress: ids.vault });
    return send([ix], 10_000);
  },

  async withdraw(a: { owner: string; amount: bigint; destination: string; nextPk: Uint8Array; expirySlot: bigint; signature: Uint8Array }): Promise<string> {
    if (!vaultProgramConfigured) throw new VaultUnavailable();
    const ix = vaultIx.getWithdrawPqInstruction(
      { vault: await pda(a.owner), destination: toAddress(a.destination), amount: a.amount, nextPk: a.nextPk, expirySlot: a.expirySlot, sig: [a.signature] },
      { programAddress: ids.vault },
    );
    return send([ix], 45_000);
  },

  async recoveryStart(owner: string): Promise<string> {
    if (!vaultProgramConfigured) throw new VaultUnavailable();
    const ix = vaultIx.getRecoveryStartInstruction({ ownerWallet: walletSigner(owner), vault: await pda(owner) }, { programAddress: ids.vault });
    return send([ix], 10_000);
  },

  async recoveryCancel(a: { owner: string; nextPk: Uint8Array; expirySlot: bigint; signature: Uint8Array }): Promise<string> {
    if (!vaultProgramConfigured) throw new VaultUnavailable();
    const ix = vaultIx.getRecoveryCancelInstruction(
      { vault: await pda(a.owner), nextPk: a.nextPk, expirySlot: a.expirySlot, sig: [a.signature] },
      { programAddress: ids.vault },
    );
    return send([ix], 45_000);
  },

  async recoveryFinish(owner: string): Promise<string> {
    if (!vaultProgramConfigured) throw new VaultUnavailable();
    const ix = vaultIx.getRecoveryFinishInstruction({ ownerWallet: walletSigner(owner), vault: await pda(owner) }, { programAddress: ids.vault });
    return send([ix], 10_000);
  },
};
