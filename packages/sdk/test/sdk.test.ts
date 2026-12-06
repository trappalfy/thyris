import { describe, expect, it } from "vitest";
import { address, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";
import { bufferHistory, bufferSamples, findPosition, findRequest, findVault, joinU128, programIds, u64le, vaultIx } from "../src";

const OWNER = address("9xtn8md2dUVnbweTHaVGAD2TyNUayHDKHugv6H9npump");
const ids = programIds();

describe("pdas", () => {
  it("vault PDA = ['vault', owner, [index]] under thyris-vault", async () => {
    const [expected] = await getProgramDerivedAddress({
      programAddress: ids.vault,
      seeds: [new TextEncoder().encode("vault"), getAddressEncoder().encode(OWNER), Uint8Array.of(0)],
    });
    expect(await findVault(ids, OWNER)).toBe(expected);
    expect(await findVault(ids, OWNER, 1)).not.toBe(expected);
  });

  it("request and position PDAs differ by id and side", async () => {
    const v = await findVault(ids, OWNER);
    expect(await findRequest(ids, v, 1n)).not.toBe(await findRequest(ids, v, 2n));
    expect(await findPosition(ids, v, OWNER, "long")).not.toBe(await findPosition(ids, v, OWNER, "short"));
    expect([...u64le(258n)]).toEqual([2, 1, 0, 0, 0, 0, 0, 0]);
  });

  it("configured ids override the IDL defaults", () => {
    const custom = programIds("11111111111111111111111111111111", null);
    expect(custom.vault).toBe("11111111111111111111111111111111");
    expect(custom.perps).toBe(ids.perps);
  });
});

describe("withdraw_pq instruction", () => {
  it("encodes [1] | amount u64 | next_pk 41 | expiry u64 | sig 849 = 907 bytes", async () => {
    const vault = await findVault(ids, OWNER);
    const sig = new Uint8Array(849).fill(7);
    const nextPk = new Uint8Array(41).fill(3);
    const ix = vaultIx.getWithdrawPqInstruction({ vault, destination: OWNER, amount: 5n, nextPk, expirySlot: 9n, sig: [sig] });
    const d = ix.data;
    expect(d.length).toBe(907);
    expect(d[0]).toBe(1);
    expect(new DataView(d.buffer, d.byteOffset).getBigUint64(1, true)).toBe(5n);
    expect([...d.slice(9, 50)]).toEqual([...nextPk]);
    expect(new DataView(d.buffer, d.byteOffset).getBigUint64(50, true)).toBe(9n);
    expect([...d.slice(58)]).toEqual([...sig]);
    expect(ix.accounts.map((a) => a.address)).toEqual([vault, OWNER]);
    expect(ix.programAddress).toBe(ids.vault);
  });
});

describe("price buffer", () => {
  const s = (slot: number) => ({ slot: BigInt(slot), depth: 1n, priceLo: BigInt(slot), priceHi: 0n });
  it("reads the ring oldest first and joins u128 prices", () => {
    const samples = Array.from({ length: 4 }, (_, i) => s(0));
    samples[2] = s(10);
    samples[3] = s(11);
    samples[0] = s(12);
    const buf = { discriminator: new Uint8Array(8), market: OWNER, head: 1, count: 3, histHead: 0, histCount: 0, lastHistorySlot: 0n, samples, history: [s(0)] };
    expect(bufferSamples(buf).map((x) => x.slot)).toEqual([10n, 11n, 12n]);
    expect(bufferHistory(buf)).toEqual([]);
    expect(joinU128(5n, 1n)).toBe((1n << 64n) + 5n);
  });
});
