import { X18, lamportsToSol, priceX18ToSolPerToken } from "@thyris/core";
import { describe, expect, it } from "vitest";
import {
  EXT,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  WSOL_MINT,
  canonicalPoolAddress,
  decodeMint,
  decodePool,
  decodeTokenAccount,
  validatePool,
} from "../src/pumpswap";
import { poolFixture } from "./helpers";

describe("PumpSwap pool decode (real mainnet account)", () => {
  const f = poolFixture("pool-token2022.json");
  const [poolKey, baseVaultKey, quoteVaultKey, mintKey] = f.keys as [string, string, string, string];
  const [pool, baseVault, quoteVault, mint] = f.accounts as [any, any, any, any];

  it("decodes every field at the verified offsets", () => {
    const p = decodePool(pool.data);
    expect(p.dataLen).toBe(301);
    expect(p.index).toBe(0);
    expect(p.baseMint).toBe(mintKey);
    expect(p.quoteMint).toBe(WSOL_MINT);
    expect(p.baseVault).toBe(baseVaultKey);
    expect(p.quoteVault).toBe(quoteVaultKey);
    expect(p.creator).toBe("8nTvPVQjf8v7dcTY1g51Nv92ydULxzm7dxccW1T2x3ao");
    expect(p.isMayhemMode).toBe(false);
    // boosted migration: vqr ~ +17.58 SOL, signed i128
    expect(lamportsToSol(p.virtualQuoteReserves)).toBeGreaterThan(17.5);
    expect(lamportsToSol(p.virtualQuoteReserves)).toBeLessThan(17.6);
    expect(p.layoutUnclear).toBe(false);
  });

  it("reads token-account amounts at offset 64 for SPL Token and Token-2022 vaults", () => {
    expect(baseVault.owner).toBe(TOKEN_2022_PROGRAM);
    expect(quoteVault.owner).toBe(TOKEN_PROGRAM);
    const b = decodeTokenAccount(baseVault.data);
    const q = decodeTokenAccount(quoteVault.data);
    expect(b.mint).toBe(mintKey);
    expect(q.mint).toBe(WSOL_MINT);
    expect(b.owner).toBe(poolKey);
    expect(q.owner).toBe(poolKey);
    expect(b.amount).toBeGreaterThan(0n);
    expect(q.amount).toBeGreaterThan(0n);
  });

  it("derives the canonical pool PDA", async () => {
    expect(await canonicalPoolAddress(mintKey)).toBe(poolKey);
  });

  it("validates and computes Q_eff for price, Q_real for depth", async () => {
    const v = validatePool({
      poolAddress: poolKey,
      pool,
      baseVault,
      quoteVault,
      mint,
      canonicalAddress: await canonicalPoolAddress(mintKey),
      expected: { baseMint: mintKey, baseVault: baseVaultKey, quoteVault: quoteVaultKey },
    });
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    const p = decodePool(pool.data);
    const q = decodeTokenAccount(quoteVault.data).amount;
    const b = decodeTokenAccount(baseVault.data).amount;
    expect(v.reserves.qEff).toBe(q + p.virtualQuoteReserves);
    expect(v.reserves.depth).toBe(q - p.protocolFees - p.creatorFees);
    expect(v.reserves.priceX18).toBe(((q + p.virtualQuoteReserves) * X18) / b);
    // ~0.009 SOL per token on 2026-12-06 (pumpswap.md §5), 6 decimals
    const price = priceX18ToSolPerToken(v.reserves.priceX18, v.mint!.decimals);
    expect(price).toBeGreaterThan(0.001);
    expect(price).toBeLessThan(0.1);
    expect(v.mint!.decimals).toBe(6);
  });

  it("parses Token-2022 mint extensions and on-chain metadata", () => {
    const m = decodeMint(mint.data, mint.owner);
    expect(m.extensions).toContain(EXT.MetadataPointer);
    expect(m.extensions).toContain(EXT.TokenMetadata);
    expect(m.metadata?.symbol.length).toBeGreaterThan(0);
    expect(m.metadata?.uri.startsWith("https://")).toBe(true);
    expect(m.mintAuthority).toBeNull();
    expect(m.freezeAuthority).toBeNull();
  });

  it("reads short (older) accounts with missing tail fields as zero", () => {
    const short = pool.data.subarray(0, 245);
    const p = decodePool(short);
    expect(p.virtualQuoteReserves).toBe(0n);
    expect(p.protocolFees).toBe(0n);
    expect(p.creatorFees).toBe(0n);
    expect(p.isMayhemMode).toBe(false);
    expect(() => decodePool(pool.data.subarray(0, 200))).toThrow();
  });

  it("flags unknown layouts (non-zero tail beyond the known struct)", () => {
    const grown = Buffer.concat([pool.data, Buffer.alloc(8, 1)]);
    expect(decodePool(grown).layoutUnclear).toBe(true);
  });

  it("rejects wrong owner, wrong discriminator, non-canonical pools and changed vaults", async () => {
    const base = { poolAddress: poolKey, pool, baseVault, quoteVault, mint };
    expect(validatePool({ ...base, pool: { ...pool, owner: TOKEN_PROGRAM } })).toMatchObject({ ok: false, reason: "poolWrongOwner" });
    const badDisc = Buffer.from(pool.data);
    badDisc[0] = 0;
    // I1: still PumpSwap's account, layout not understood -> unclear (ReduceOnly), not a gone pool
    expect(validatePool({ ...base, pool: { ...pool, data: badDisc } })).toMatchObject({ ok: false, reason: "poolDiscriminator", unclear: true });
    expect(validatePool({ ...base, pool: { ...pool, owner: TOKEN_PROGRAM } })).not.toHaveProperty("unclear");
    expect(validatePool({ ...base, canonicalAddress: WSOL_MINT })).toMatchObject({ ok: false, reason: "notCanonical" });
    expect(validatePool({ ...base, expected: { baseMint: mintKey, baseVault: quoteVaultKey, quoteVault: quoteVaultKey } })).toMatchObject({
      ok: false,
      reason: "vaultChanged",
    });
    expect(validatePool({ ...base, quoteVault: { ...quoteVault, owner: TOKEN_2022_PROGRAM } })).toMatchObject({ ok: false });
  });

  it("rejects Token-2022 mints with a TransferFee or TransferHook extension", () => {
    for (const ext of [EXT.TransferFeeConfig, EXT.TransferHook]) {
      const data = Buffer.from(mint.data);
      data.writeUInt16LE(ext, 166); // first TLV entry type
      const v = validatePool({ poolAddress: poolKey, pool, baseVault, quoteVault, mint: { ...mint, data } });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.reason).toMatch(/^mintExtension:/);
    }
  });
});

describe("other live pools", () => {
  it("accepts a 300-byte SPL-token pool", async () => {
    const f = poolFixture("pool-spl.json");
    const [poolKey, , , mintKey] = f.keys as [string, string, string, string];
    const [pool, baseVault, quoteVault, mint] = f.accounts as [any, any, any, any];
    expect(pool.data.length).toBe(300);
    expect(mint.owner).toBe(TOKEN_PROGRAM);
    const v = validatePool({ poolAddress: poolKey, pool, baseVault, quoteVault, mint, canonicalAddress: await canonicalPoolAddress(mintKey) });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.mint!.extensions).toEqual([]);
  });

  it("rejects mayhem-mode pools", async () => {
    const f = poolFixture("pool-mayhem.json");
    const [poolKey] = f.keys as [string];
    const [pool, baseVault, quoteVault, mint] = f.accounts as [any, any, any, any];
    expect(decodePool(pool.data).isMayhemMode).toBe(true);
    expect(validatePool({ poolAddress: poolKey, pool, baseVault, quoteVault, mint })).toMatchObject({ ok: false, reason: "mayhem" });
  });
});
