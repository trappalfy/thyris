/**
 * IndexedDB storage for the browser: encrypted vault secrets (one per wallet) and the sign log.
 * Import from "@thyris/pq/idb" in client code only.
 */
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { SignedRecord, SignLog } from "./guard";
import type { EncryptedSecret } from "./keystore";

interface Schema extends DBSchema {
  keys: { key: string; value: EncryptedSecret };
  signed: { key: string; value: SignedRecord };
}

let db: Promise<IDBPDatabase<Schema>> | null = null;
const open = () =>
  (db ??= openDB<Schema>("thyris", 1, {
    upgrade(d) {
      d.createObjectStore("keys");
      d.createObjectStore("signed");
    },
  }));

export const keyStore = {
  async load(wallet: string): Promise<EncryptedSecret | undefined> {
    return (await open()).get("keys", wallet);
  },
  async save(blob: EncryptedSecret): Promise<void> {
    await (await open()).put("keys", blob, blob.wallet);
  },
  async remove(wallet: string): Promise<void> {
    await (await open()).delete("keys", wallet);
  },
};

export const idbSignLog: SignLog = {
  async get(vault, epoch) {
    return (await open()).get("signed", `${vault}:${epoch}`);
  },
  async put(rec) {
    await (await open()).put("signed", rec, `${rec.vault}:${rec.epoch}`);
  },
};
