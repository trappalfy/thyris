# Phase 0: PumpSwap verification

Date: 2026-12-06 (mainnet slots ~478.24M–478.25M, solana-core 4.5.0-rc.1 on the public RPC).
Method: read-only. Sources were GitHub `pump-fun/pump-public-docs` (main @ `e244b35`, 2026-11-27), npm `@pump-fun/pump-swap-sdk` 2.2.0 and `@pump-fun/pump-sdk` 4.3.1, and `https://api.mainnet-beta.solana.com` (getAccountInfo, getMultipleAccounts, getProgramAccounts, getSignaturesForAddress, getTransaction, getRecentPerformanceSamples, getBlockTime). DeepWiki returned HTTP 429 on every attempt, so it was not read. DeepWiki only summarizes the same GitHub repo, which was used directly.

Saved IDLs (`docs/phase0/idl/`):

| file | source | note |
|---|---|---|
| `pump_amm.json` | pump-swap-sdk 2.2.0 `src/idl/pump_amm.json` (2026-10-19). pump-sdk 4.3.1 ships the same bytes | **Use this one.** It is the GitHub IDL plus a trailing `quote_transfer_fee: u64` on Buy/Sell/Deposit/WithdrawEvent. It matches live event bytes: BuyEvent with ix_name "buy_exact_quote_in" is 520 B, SellEvent is 457 B |
| `pump_amm.github-main.json` | GitHub `idl/pump_amm.json` (last changed 2026-10-07) | Missing `quote_transfer_fee`. Decoding live events with it leaves 8 bytes unread |
| `pump_amm.onchain-anchor-idl.stale.json` | on-chain Anchor IDL account `5fLnXNNoZcZt9Qku6HARM3un3Ttm2cGsR7gN9Zp1R7h3` | **Stale.** Its Pool has 245 bytes, with no `virtual_quote_reserves` and no fee buckets. Do not generate code from it |
| `pump.json` | GitHub `idl/pump.json` (2026-11-27, block-0 tax) | Newer than pump-sdk 4.3.1 |
| `pump.onchain-anchor-idl.stale.json` | on-chain IDL `AYgC53tU5BbP2NAnv5nConJxAdpQZctvmZK88pu69xRs` | Stale |
| `pump_fees.json` | GitHub `idl/pump_fees.json` | fee-tier program `pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ` |

---

## 1. Program id, upgradeability, layout history: VERIFIED

| item | value | source |
|---|---|---|
| Program id | `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA` (owner BPFLoaderUpgradeable, executable) | getAccountInfo |
| ProgramData | `6naEzKeUuFh1Jeeu51NXQgr5qkXgXtc9WKNct4xynVJc` | program account bytes 4..36 |
| Upgradeable | **yes** (upgrade authority is set) | ProgramData byte 12 = 1 |
| Upgrade authority | `7gZufwwAo17y5kg8FMyJy2phgpvv9RSdzWtdXiWHjFr8`. It is off-curve (a PDA) and system-owned, which makes it a **Squads v4 vault**. The upgrade tx invokes `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf` → BPFLoader "Upgraded program pAMM…" | ProgramData bytes 13..45; tx `2Y1F3zwyeCRQE3op6xy4…` |
| Last deploy | slot **477469907** = 2026-12-04 18:11:46 UTC. The pump program was upgraded by the same authority 63 slots later (477469970) | ProgramData bytes 4..12 + getBlockTime |
| Upgrade cadence | the authority signed 20 txs between 2026-11-13 and 2026-12-04, covering both programs | getSignaturesForAddress(authority) |
| pump program | `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P`, ProgramData `B5MvUwXdiW1NMM6QFFD3ssPKBujD4zMohncbM73Z2BQu`, same authority | same |
| GlobalConfig | `ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw` (PDA `["global_config"]`), 949 B. Admin `FFWtrEQ4B4PKQoVuHYzZq8FabGkVatYzDpEVHsK5rrhF`, lp 20 / protocol 5 / coin_creator 5 bps (fallback values), `boost_enabled=1`, `boost_authority=HTVZVEQMBsNanubDPTs3CxDAEGNFQHJY8c1441iy2S5r`, `mayhem_mode_enabled=1`, `buyback_basis_points=5000` | decoded live |

Pool layout history (reconstructed from IDLs at each commit of `idl/pump_amm.json`, plus the README):

| date (doc commit) | change | Pool size (incl. disc) |
|---|---|---|
| 2025-04-04 | initial | 211 |
| 2025-05-08 | `coin_creator` (creator fees) | 243 |
| 2025-08-28/09-01 | dynamic fee tiers via `pump_fees` FeeConfig. BuyEvent gains volume-tracking fields | 243 |
| 2025-11-07 | `is_mayhem_mode`, plus pump `create_v2` (Token-2022 mints) | 244 |
| 2026-02-17 | `is_cashback_coin` | 245 |
| 2026-07-15 | `virtual_quote_reserves: i128`, plus the `init_boost` / `boost_buy_and_burn` / `toggle_boost` / `set_boost_authority` instructions | 261 |
| 2026-09-12 | `creator_fee_bps`, `can_edit_creator_fee` (270), `is_holder_reward` (271) | 271 |
| 2026-09-30 | `virtual_quote_reserves` may be **negative** | — |
| 2026-10-07 | `protocol_fees`, `creator_fees` (fees kept in the vault by `buy_v2`/`sell_v2`/`buy_exact_quote_in_v2`/`multi_hop_swap`, paid out by `sweep_*`) | **287** |
| 2026-10-19 (SDK 2.2.0) | `quote_transfer_fee: u64` appended to Buy/Sell/Deposit/WithdrawEvent | — |

Fee tiers in force for canonical pools: FeeConfig `5PHirr8joyTMp9JMm6nW7hNDVyEYdkzDqazxPD7RaTjx` (PDA `["fee_config", pAMM]` under pfee…), 4097 B. The total fee depends on market cap in SOL: **125 bps** below 420 SOL (lp 2, protocol 93, creator 30), **120** at ≥420 SOL (20/5/95), and so on down to **30 bps** at ≥98,240 SOL (20/5/5). There are 25 tiers. Non-canonical pools pay the flat fee of 25/5/0 = 30 bps.

## 2. Current IDL: VERIFIED (with caveat)

- GitHub `idl/pump_amm.json` is current except for the 8-byte `quote_transfer_fee` event tail. The SDK 2.2.0 IDL is byte-exact against live events. Saved as `idl/pump_amm.json`.
- **The on-chain Anchor IDL accounts are stale.** pump_amm is missing 12 instructions (v2 trades, sweeps, boost, multi_hop), and its Pool has 245 bytes. Do not use `anchor idl fetch`.
- Discriminators (sha256 prefix): Pool `f19a6d0411b16dbc`, GlobalConfig `95089ccaa0fcb0d9`. Swap instructions: `buy` `66063d1201daebea`, `sell` `33e685a4017f83ad`, `buy_exact_quote_in` `c62e1552b4d9e870`, `buy_v2` `b817ee6167c5d33d`, `sell_v2` `5df6823ce7e940b2`, `buy_exact_quote_in_v2` `c2ab1c46684d5b2f`, `multi_hop_swap` `2b644913e9f66f94`, `boost_buy_and_burn` `694406af000723a2`.

## 3. `Pool` account layout: VERIFIED (byte-exact on 5 live pools)

Offsets are absolute, with the discriminator at offset 0. Borsh, packed, little-endian.

| off | size | field | type | present if `data.len() >=` |
|---|---|---|---|---|
| 0 | 8 | discriminator = `f1 9a 6d 04 11 b1 6d bc` | [u8;8] | 211 |
| 8 | 1 | pool_bump | u8 | 211 |
| 9 | 2 | index | u16 | 211 |
| 11 | 32 | creator | Pubkey | 211 |
| 43 | 32 | base_mint | Pubkey | 211 |
| 75 | 32 | quote_mint | Pubkey | 211 |
| 107 | 32 | lp_mint | Pubkey | 211 |
| 139 | 32 | pool_base_token_account | Pubkey | 211 |
| 171 | 32 | pool_quote_token_account | Pubkey | 211 |
| 203 | 8 | lp_supply | u64 | 211 |
| 211 | 32 | coin_creator | Pubkey | 243 |
| 243 | 1 | is_mayhem_mode | bool | 244 |
| 244 | 1 | is_cashback_coin | bool | 245 |
| **245** | **16** | **virtual_quote_reserves** | **i128 (signed)** | **261** |
| 261 | 8 | creator_fee_bps | u64 | 270 |
| 269 | 1 | can_edit_creator_fee | bool | 270 |
| 270 | 1 | is_holder_reward | bool | 271 |
| 271 | 8 | protocol_fees | u64 | 287 |
| 279 | 8 | creator_fees | u64 | 287 |
| 287 | — | end of struct (`POOL_SIZE = 287` in SDK) | | |

- **Account size is not fixed.** The program reads shorter accounts as if missing trailing fields were 0/false. This matches SDK `padTrailing` and the docs. New pools are allocated **301 B**. Pools grown by `extend_account` are **300 B** (`POOL_ACCOUNT_NEW_SIZE`). Bytes 287..len are zero.
- Live census of WSOL-quoted pools by length (getProgramAccounts, below): 301 → 218,762; 300 → 129,956; 287 → 44,244; 211 → 910; 261 → 101; 245 → 81; 271 → 34; 243 → 27; 244 → 25; 270 → 3. Total 394,147.
- Checks on live pools: discriminator matches. `pool_base/quote_token_account` == ATA(pool, mint, token_program) on all 5 pools. Canonical PDA matches (item 7).

## 4. "Q_eff = quote vault + Pool.virtual_quote_reserves": **VERIFIED, with three corrections**

The field exists. It is `Pool.virtual_quote_reserves`, an **i128** at offset 245. GlobalConfig has no virtual reserve field. pump.fun's own docs (README; `docs/PUMP_SWAP_README.md#quoting-effective-quote-reserves`; `docs/NEGATIVE_VIRTUAL_QUOTE_RESERVES.md`; `docs/VIRTUAL_QUOTE_RESERVES_FEE_ADJUSTMENT.md`) say:

```
effective_quote_reserves = pool_quote_token_account.amount + Pool::virtual_quote_reserves   // signed add in i128
base_reserves            = pool_base_token_account.amount                                    // raw
```

They also guarantee that the sum never overflows, is never negative, and fits in u64. Both buy and sell are priced on it.

Live proof: the AMM math reproduces on-chain outputs **only** with effective reserves.
- Sell `2LUVa2ZyQGEVU7QHNRcV9qWC1HA1cQRvAp6KV9HYjk5434R9uxLQGr59LyEPfoy4LgHtTn5mUVcite1PXcbmmNih`: `Q_eff*in/(B+in)` = 436,573, which equals the event's `quote_amount_out` exactly. Raw vault gives 435,969.
- Buy `3JGkwtEX1szhaTfjqF6ToKh1RfuDZjm8khHeQJx8uqawtjZvEb6amGiuowkyDLqdtb5PUuFJbqY1SNi7i1arMUkg`: effective gives 14,426 vs the actual 14,425 (rounding). Raw gives 14,446.
- buy_exact_quote_in_v2 `39xAGXaTWUB28nsQgW7Y7xPR2bQUzrDdUWH69ngnyR5iJoR7L3qgmhEuNhMghKJ7TWxmXBvpCiqheJHBQpBqSkGi`: effective is off by 2e-9 relative. Raw is off by 25%.

Corrections to the brief:
1. **The field is signed and can be negative** (since 2026-09-30). Reading it as u64/u128 is a bug. Live counts: 55,566 WSOL pools have vqr < 0.
2. **What the field contains:** `vqr = boost_reserves − protocol_fees − creator_fees`.
   - v2 trades leave the protocol fee (net of its buyback half) and the creator fee **inside the quote vault**, recorded in `Pool.protocol_fees` / `Pool.creator_fees`, and subtract the same amount from vqr.
   - So the raw vault balance overstates liquidity by the waiting fees. The fees leave on a sweep, and Q_eff does not move on that sweep.
   - The buyback half of the protocol fee and the v1-trade fees are paid out in the trade.
   - The LP fee stays in reserves.
3. **The README line "vqr is 0 on all pools today" is outdated.**
   - Since boost went live, `migrate_v2` calls `init_boost`. It **moves ≈17.5845 SOL out of the pool's quote vault** into a boost vault (ATA of PDA `["boost_vault", pool]`) and sets vqr = +17.5845 SOL, so the price is unchanged.
   - pump.fun's `boost_authority` then runs `boost_buy_and_burn`: a fee-free buy with boost-vault SOL, about every 53 slots (~11 s), 0.33–0.80 SOL per call, with the tokens burned. This continues until the vault is empty, and then the vault is closed.
   - **vqr stays ≈ +17.58 SOL permanently.** Measured: 89,304 WSOL pools have `vqr+protocol_fees+creator_fees ≠ 0`, and 89,156 of those are ≈17.6 SOL. On the 3 sampled 2-day-old pools the boost vault no longer exists, yet vqr ≈ +17.52..17.58 SOL.
   - Sells are capped at the real vault. Program error `InsufficientRealQuoteReserves`: *"effective = real + virtual is pricing-only; payout is capped at real_vault"*. `deposit`/`withdraw` are disabled on boosted pools (`BoostPoolLiquidityUnsupported`).

Correct formulas:

```
vqr     = i128 at Pool[245..261], or 0 if len < 261
pf, cf  = u64 at Pool[271..279], Pool[279..287], or 0 if len < 287
Q_eff   = quote_vault.amount + vqr                  // price, and AMM depth / impact
Q_real  = quote_vault.amount − pf − cf              // withdrawable liquidity (what sells can drain)
boost   = vqr + pf + cf  (= Q_eff − Q_real)         // ≈ 17.58 SOL on boosted pools, else 0
B       = base_vault.amount
p_spot (SOL/token) = (Q_eff / 1e9) / (B / 10^base_decimals) = Q_eff/B · 10^(6−9) for 6-dec tokens
```

## 5. Three live pools decoded and cross-checked: VERIFIED

Each row is one `getMultipleAccounts([pool, base_vault, quote_vault])` read (one consistent slot). DexScreener and GeckoTerminal were queried seconds later.

| pool (base mint) | slot | B (tokens) | quote vault (SOL) | vqr (SOL) | fees waiting (SOL) | Q_eff (SOL) | p_eff (SOL) | p_raw vs eff | DexScreener priceNative | GeckoTerminal |
|---|---|---|---|---|---|---|---|---|---|---|
| `BW6QDjTJVoAZ54niFH7Wr7fcKBWcx6VHpmESXJ8FguUp` (`9xtn8md2…H9npump`, QI) | 478249316 | 25,670,210.146448 | 810.993852146 | +17.521184830 | 0.063330804 | 828.515036976 | 3.227535e-5 | **−2.115%** | 3.224e-5 (−0.11%) | 3.20935e-5 (−0.56%) |
| `3QEjh8vMM5ohiKvoZ4zTuk3XXxxGT6dGYRwznktzENuM` (`Cqsfi…HYSbHpipump`, MEMESTONK) | 478249353 | 29,892,906.327359 | 686.929670722 | +17.581525348 | 0.002979940 | 704.511196070 | 2.356784e-5 | **−2.496%** | 2.340e-5 (−0.71%) | 2.360446e-5 (+0.16%) |
| `GrgDKWHSkkzpF1Y3jBV5FFNEG82jSiF5iSPsU38KQ9vD` (`ACJ7…qs4npump`, ACR) | 478249390 | 1,385,419.078416 | 12,727.572168396 | +17.582676780 | 0.001828508 | 12,745.154845176 | 9.199494e-3 | −0.138% | 9.216e-3 (+0.18%) | 9.214197e-3 (+0.16%) |
| legacy `GseMAnNDvntR5uFePZ51yZBXzNSn7GdFPkfHwfr6d77J` (docs example, `7LSs…vWMpump`) | 478245569 | 675,210,275.474921 | 122.671921718 | −0.000949628 | 0.000949628 | 122.670972090 | 1.816782e-7 | +0.0008% | — | — |

On the ~700–800 SOL pools, the API prices (last-trade execution price, fees included) sit within 0.1–0.7% of p_eff and 1.6–2.7% away from p_raw.

| question | answer |
|---|---|
| Orientation | canonical pools: **base = pump token, quote = WSOL** (`So11111111111111111111111111111111111111112`, 9 dec). **Not universal.** 6 of 16 recent migrations had a non-WSOL quote (pump coins such as `8dSzW8…Bpump` and `6PyFtd…Apump`, plus `PreweJ…` 9 dec and `3NZ9JM…` 8 dec) |
| pump token decimals | **6** (all sampled). Supply is 1e15 base units = 1B tokens, minus burns. **Mayhem coins have 2B supply** (e.g. `CPQkNrbv…ZEhpump`) |
| base mint token program | **Token-2022** (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`) on all 3 sampled pools and on **16/16** recently migrated mints (pump `create_v2` mints Token-2022). Extensions seen: `metadataPointer` and `tokenMetadata` only. Mint and freeze authority are none. The older pool `7LSs…pump` is SPL Token |
| pool vaults | base vault is owned by the base mint's program (Token-2022 for new coins). Quote (WSOL) vault is owned by SPL Token `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`. Token-account `amount` is at offset 64 for both programs |
| mint suffix | 11/16 recent migrated mints end in `pump`. **Do not use the suffix as a filter** |

## 6. Swap events: VERIFIED

- **Emission: both channels.** Anchor `emit_cpi!` produces a self-CPI inner instruction to `pAMM…` with one account, the event authority `GS4CU59F31iL7aR2Q8zVS8DRrcRnXX1yjQ66TqNVQnaR` (PDA `["__event_authority"]`). Its data is `e445a52e51cb9a1d` ‖ event disc ‖ borsh. The same bytes minus the 8-byte tag also appear in a `Program data: <base64>` log; byte equality was verified. Index from the CPI: logs can be truncated.
- **Transaction version 1 is live on mainnet.** `getTransaction` with `maxSupportedTransactionVersion: 0` fails with -32015 on v1 txs, so pass **1**. Example: `39xAGX…` is version 1.
- Discriminators: **BuyEvent `67f4521f2cf57777`**, **SellEvent `3e2f370aa503dc2a`**, CreatePoolEvent `b1310cd2a076a774`, InitBoostEvent `ae7c4af90451f611`, BoostBuyAndBurnEvent `3f451c16305cc2b9`, SweepPoolFeeEvent `82a42461e48287a5`, DepositEvent `78f83d531f8e6b90`, WithdrawEvent `1609851aa02c47c0`.

Offsets are relative to the event payload, with the event disc at 0. **Add 8 for CPI ix data.**

| off | BuyEvent | SellEvent |
|---|---|---|
| 8 | timestamp i64 (unix s) | timestamp i64 |
| 16 | base_amount_out | base_amount_in |
| 24 | max_quote_amount_in | min_quote_amount_out |
| 32 / 40 | user_base_token_reserves / user_quote_token_reserves | same |
| 48 | pool_base_token_reserves (**pre-trade**) | same |
| 56 | pool_quote_token_reserves (**pre-trade raw vault**) | same |
| 64 | quote_amount_in | quote_amount_out (gross curve output) |
| 72 / 80 | lp_fee_basis_points / lp_fee | same |
| 88 / 96 | protocol_fee_basis_points / protocol_fee (includes buyback) | same |
| 104 | quote_amount_in_with_lp_fee | quote_amount_out_without_lp_fee |
| 112 | user_quote_amount_in | user_quote_amount_out |
| 120 | **pool** | **pool** |
| 152 | **user** | **user** |
| 184..344 | user_base_ta, user_quote_ta, protocol_fee_recipient (`111…1` ⇒ fee kept in pool, v2), its ATA, coin_creator | same |
| 344 / 352 | coin_creator_fee_basis_points / coin_creator_fee | same |
| 360 | track_volume bool, then total_unclaimed_tokens@361, total_claimed_tokens@369, current_sol_volume@377, last_update_timestamp@385, min_base_amount_out@393, **ix_name: string@401** (u32 len L + L bytes) | cashback_fee_basis_points@360, cashback@368, buyback_fee_basis_points@376, buyback_fee@384 |
| Buy: X = 405+L / Sell: 392 | cashback_fee_bps@X, cashback@X+8, buyback_fee_bps@X+16, buyback_fee@X+24 | — |
| Buy X+32 / Sell 392 | **virtual_quote_reserves i128 (pre-trade)** | same |
| +16 | can_boost bool | same (408) |
| +17 | base_supply u64 | 409 |
| +25 / +33 | holder_rewards_bps / holder_rewards | 417 / 425 |
| +41 | creator_fee_unclaimed | 433 |
| +49 | quote_transfer_fee (SDK IDL only) | 441 |
| size | 89+405+L. L=18 ("buy_exact_quote_in") gives 512 (CPI 520); L=21 ("…_v2") gives 515 (CPI 523) | **449 fixed** (CPI 457) |

Semantics, checked against consecutive events and pre/post token balances (GrgDKW…, BW6QDj…, `39xAGX…`):
- **Reserves in the event are pre-trade.** The next event's `pool_base_token_reserves` equals this event's value ∓ base amount.
- Buy (exact-quote-in, v1 and v2): `quote_amount_in` = the user's total spend = `quote_amount_in_with_lp_fee + protocol_fee + coin_creator_fee`. `user_quote_amount_in` is the **net** amount priced on the curve; the name is misleading. The Q_eff increment is `quote_amount_in_with_lp_fee` (= net + lp_fee).
- Sell: user receives `user_quote_amount_out = quote_amount_out − lp_fee − protocol_fee − coin_creator_fee`. The Q_eff decrement is `quote_amount_out_without_lp_fee` (= quote_amount_out − lp_fee).
- **Post-swap state** (not emitted; compute it):
  - buy: `B' = pool_base − base_amount_out`, `Q_eff' = pool_quote + vqr + quote_amount_in_with_lp_fee`
  - sell: `B' = pool_base + base_amount_in`, `Q_eff' = pool_quote + vqr − quote_amount_out_without_lp_fee`
  - For v2, the vault rises by the user spend minus the buyback (499,876,482 = 500,000,000 − 123,518, verified), and vqr falls by the kept fees, so Q_eff moves by `quote_amount_in_with_lp_fee`.
- The plain `buy` (exact base out) ix_name was not seen in ~70 surveyed swap txs across 3 pools, all of which were `buy_exact_quote_in` or sells. Its `quote_amount_in` / `user_quote_amount_in` meaning is **UNCLEAR**. Use the invariant fields above and check against one `buy` sample before relying on them.
- **Boost buy-and-burn** also emits a BuyEvent (`ix_name="buy_exact_quote_in"`, all fee bps 0, `user` = boost vault authority PDA, `user_base_token_account = 111…1`), followed by a BoostBuyAndBurnEvent. Example: `27e3LF9iizM3TbaftXwLXTwjxF7WV6dQTjZ6vEhPA53BRLXPTyZFZapiwjp18ZWgMK3rXexwSQ4CvsiC5iKayjpp`.

## 7. Migration from the bonding curve: VERIFIED

| item | value |
|---|---|
| Completion | the curve is complete when `real_token_reserves == 0`. pump emits **CompleteEvent `5f72619cd42e9808`** (user, mint, bonding_curve, timestamp, quote_mint). With v3 buys, a completing buy may also emit `PostCompleteBuyEvent` `6fb06d8b316cd5fb` ("synthetic migration") |
| Migrate ix | pump `migrate_v2` `bbcb121fceedfe29` (any quote mint). Legacy `migrate` `9beae792ec9ea21e` still exists. **Permissionless and idempotent**: many txs call `migrate_v2` as a no-op bundled with a snipe buy (e.g. `39xAGX…`). **Detect by events, not by instruction** |
| CPI chain (tx `52qsGvah3gD5BwxbxJj3s94oLfN1smtnEpUpynn486MTN9piZtbztZqLYMiJDB7gSbRvPrStV6EMBTheW9jDzRKj`) | pump `migrate_v2` → pAMM `create_pool` (**CreatePoolEvent**) → pAMM `init_boost` (**InitBoostEvent**) → pump **CompletePumpAmmMigrationEvent `bde95db95c94ea94`** (user@8, mint@40, mint_amount@72, sol_amount@80, pool_migration_fee@88, bonding_curve@96, timestamp@128, pool@136, quote_mint@168; 200 B) |
| Canonical pool PDA | `pool = PDA(["pool", u16_le(0) = [0,0], pool_authority, base_mint, quote_mint], pAMM)` where **creator = `pool_authority = PDA(["pool-authority", base_mint], 6EF8…)`**. Verified on 5 pools. `Pool.creator` (not `coin_creator`) is the pool-authority PDA. LP mint is `PDA(["pool_lp_mint", pool], pAMM)`. Vaults are ATAs of the pool |
| Fresh SOL pool (6 live migrations) | `base_in` = **206,900,000.000000** tokens. `quote_in` = **84.990359200 SOL** (also 84.998, 85.173, and 87.853 for a synthetic migration). `init_boost` then moves **17.584505 SOL** to the boost vault, leaving real **67.41 SOL** and vqr **+17.58 SOL**, so **Q_eff ≈ 84.99 SOL**. Opening price is about 4.108e-7 SOL/token (mcap ≈ 411 SOL, in the 125 bps fee tier). Migration fee is 0.015000001 SOL |
| Exceptions | **mayhem** pools (`is_mayhem_mode=1`) migrated with 0.053–0.112 SOL and no boost (e.g. `38LFgw9sEJ9cm7hv66zRzMxt42Gr4ecg7Yomd5QFtWuF`, now 0.0225 SOL). 55,435 WSOL pools are mayhem |
| Pump Global (live) | initial_virtual_token 1.073e15, initial_virtual_sol 30e9, initial_real_token 7.931e14, total supply 1e15, pool_migration_fee 15,000,001 |

## 8. Enumerating pools via getProgramAccounts: VERIFIED (works on the public RPC today)

| filters | result |
|---|---|
| `memcmp{0: hQrXeCntzbV}` (disc `f19a6d0411b16dbc` in base58) + `memcmp{75: So11111111111111111111111111111111111111112}` + `dataSlice{0,0}` | 394,147 pubkeys, 90 MB, **3.3 s** |
| same + `dataSize: 301` | 218,762 pubkeys, 50 MB, 1.2 s. `dataSize` alone **misses about 45%** because sizes vary (item 3) |
| same, `dataSlice{0,287}` (full decode) | 241 MB, 3.6 s |

- Base mint filter: `memcmp{43: <mint>}`. Index: `memcmp{9: [0,0]}`.
- You **cannot** memcmp for canonical pools: `creator` is a per-mint PDA. In a 400-pool sample, 61% were canonical.
- This is feasible but fragile: the public RPC can throttle or ban gPA at any time.
- Practical alternative: **don't enumerate.**
  - For a given mint, derive the canonical pool PDA (item 7). One `getAccountInfo` gives the pool; the program can derive and check the same PDA on-chain in `list_market`.
  - Discover new pools from CompletePumpAmmMigrationEvent / CreatePoolEvent in the indexer stream.
  - Use gPA once for backfill, ideally on a paid RPC with gPA pagination.

## 9. Free market-data APIs (each called on 2026-12-06)

| | GeckoTerminal (`api.geckoterminal.com/api/v2`) | DexPaprika (`api.dexpaprika.com`) | DexScreener (`api.dexscreener.com`) | Birdeye (`public-api.birdeye.so`) |
|---|---|---|---|---|
| key | none | none (keyless); free key optional | none | **required**: `X-API-KEY` and `x-chain: solana`. Called without a key: **401 `{"success":false,"message":"Unauthorized"}`** |
| (a) trending / top PumpSwap | `/networks/solana/dexes/pumpswap/pools?sort=h24_volume_usd_desc\|h24_tx_count_desc`. `/networks/solana/trending_pools?duration=1h` (10/20 were pumpswap). `/networks/solana/new_pools` | `/networks/solana/pools/search?dex_name=PumpSwap&order_by=volume_usd_24h\|txns_24h\|liquidity_usd\|price_change_percentage_1h&sort=desc&limit=` (the old `/dexes/{dex}/pools` returns **410 endpoint_removed**). Keyless: first page only, and only pools ≥1 h old | no trending pools. `/token-boosts/top/v1` (paid promotions), `/metas/trending/v1` (narratives), `/latest/dex/search?q=` | `/defi/token_trending` (docs) |
| (b) OHLCV 1m/5m | `/networks/solana/pools/{pool}/ohlcv/minute?aggregate=1\|5\|15&limit≤1000&before_timestamp=&currency=token` gives `[ts,o,h,l,c,vol]` in SOL. **History: 180 days.** At 400 days the response was `401 "only access data from the past 180 days with Public API"`. 3, 20 and 60 days back worked | `/networks/solana/pools/{pool}/ohlcv?start=-24h&interval=`. **Keyless: interval ≥1h and last 24 h only** (`1m` → 403 plan_required). Free key: ≥10m, 7 days. Dev: all intervals, 30 days. Prices in USD | **none** (`/latest/dex/candles/…` → 404) | `/defi/ohlcv/pair?address=&type=1m\|5m&time_from=&time_to=` (docs; 25–40 CU/call). Not tested without a key |
| (c) liquidity / reserves | pool attrs: `reserve_in_usd`, `base_token_price_native_currency`, volume, txns (no per-token reserves) | `/networks/solana/pools/{pool}` → `token_reserves[].reserve` = **raw vault** (12,718.67 SOL vs Q_eff 12,745.15). `last_price` was 3.5 h stale (`price_time`) | `/latest/dex/pairs/solana/{pool}` → `priceNative`, `liquidity.{base,quote,usd}` (quote = raw vault). `/token-pairs/v1/solana/{mint}` | `/defi/v3/pair/overview/single` (docs) |
| rate limit | **10 calls/min** public (site: "from 10 calls/min to 250 calls/min" paid). Got 429 after ~6 fast calls | `ratelimit-limit: 10` per window, plus **10,000 credits per rolling 30 days** keyless (`x-credits-limit: 10000`) | 300 req/min (pairs, search, token-pairs); 60 req/min (boosts, profiles, metas) | Standard (free): 30,000 CU/month, 1 rps |
| verdict | **the only free 1m/5m source**. 30 d × 1m = 44 calls/pool. 50 pools ≈ 2,200 calls ≈ 3.7 h at 10/min | not usable for 1m/5m keyless | live price/liquidity fallback only | needs key; free tier too small for a backtest |

Trimmed sample responses:
```json
// GT ohlcv/minute?aggregate=1&currency=token (GrgDKW…)
{"data":{"attributes":{"ohlcv_list":[[1796574240,0.0091988,0.0092013,0.0091528,0.0092006,6.1286]]}},"meta":{"base":{"address":"ACJ7…npump"},"quote":{"symbol":"SOL"}}}
// GT dexes/pumpswap/pools item
{"id":"solana_3fA7…","attributes":{"address":"3fA7…","name":"MOTES / SOL","base_token_price_native_currency":"0.00000395…","reserve_in_usd":"155213.0","volume_usd":{"h24":"22197333"},"transactions":{"h24":{"buys":29028,"sells":23642}},"pool_created_at":"2026-12-06T12:19:04Z"},"relationships":{"base_token":{"data":{"id":"solana_93pA…"}},"quote_token":{"data":{"id":"solana_So111…"}},"dex":{"data":{"id":"pumpswap"}}}}
// DexPaprika pools/search
{"results":[{"id":"DfYJ…","dex_id":"pumpswap","volume_usd_24h":34431113.48,"transactions_24h":85582,"price_usd":0.000327,"liquidity_usd":0.0000111,"tokens":[{"id":"So111…"},{"id":"ECCn…"}]}]}
// DexPaprika ohlcv interval=1h (keyless)
[{"time_open":"2026-12-05T18:00:00Z","time_close":"2026-12-05T19:00:00Z","open":0.2107,"high":0.2109,"low":0.2107,"close":0.2109,"volume":585}]
// DexScreener latest/dex/pairs/solana/GrgDKW…
{"pairs":[{"dexId":"pumpswap","pairAddress":"GrgDKW…","baseToken":{"address":"ACJ7…npump"},"quoteToken":{"address":"So111…"},"priceNative":"0.009206","priceUsd":"0.5760","liquidity":{"base":1386323,"quote":12719,"usd":1594411.25},"volume":{"h24":643417.27},"pairCreatedAt":1796482389000}]}
// Birdeye without key
{"success":false,"message":"Unauthorized"}
```
Caution: volume-sorted PumpSwap lists from GT and DexPaprika are dominated by non-canonical wash-traded pools. The #1 pool showed $34.5M of 24 h volume against **$0.0000016** of liquidity. Filter to canonical pools with real liquidity.

## 10. Slot time: **REFUTED** (~214 ms, not ~400 ms)

| method | result |
|---|---|
| `getRecentPerformanceSamples(60)` (last 60 min) | 16,838 slots / 3,600 s = **213.8 ms/slot**. Per-minute samples: min 209.1, median 214.3, max 218.2 |
| `getBlockTime` over 99,950 slots (~6 h) | 213.8 ms/slot |
| implication | **75 slots ≈ 16.0 s**, not 30 s. A 30 s window is about **140 slots**. The 128-slot ring buffer covers ≈ 27 s |

(Also noted: `numNonVoteTransactions == numTransactions` in the samples.)

---

## What this changes for Thyris

1. **Price formula (on-chain decoder).** Use `Q_eff = (i128)quote_vault.amount + (i128)Pool[245..261]` (signed; 0 if len < 261). Cast the result to u64; pump guarantees it is ≥ 0 and fits. Use `B = base_vault.amount` and `p = Q_eff / B` (×10^(dec_base−9) for display). **Never read vqr as unsigned. Never price on the raw vault**: on ~700 SOL pools the raw vault is 2–2.5% off.
2. **Liquidity gates must not use Q_eff blindly.**
   - About 89k pools (every boosted migration) carry **+17.58 SOL of virtual quote with no backing**. Sells and payouts are capped at the real vault.
   - Use `Q_real = quote_vault − protocol_fees − creator_fees` (= Q_eff − boost) for `L_max` tiers, `OI_DEPTH_FRAC`, `LIST_MIN_QUOTE_SOL`, ReduceOnly and Settling.
   - Keep Q_eff for price and price impact (the AMM curve uses Q_eff).
   - With Q_eff ≥ 120 SOL, a boosted pool can list with only 102.4 SOL real.
3. **Account validation.** Check:
   - owner == `pAMM…`, `data[0..8] == f19a6d0411b16dbc`, `data.len() >= 287` (or read missing tail fields as 0);
   - `quote_mint@75 == WSOL` (not guaranteed: about 6/16 recent migrations had another quote);
   - canonical pool: `creator@11 == PDA(["pool-authority", base_mint], 6EF8…)` and `index@9 == 0`, or simply re-derive the pool PDA;
   - `is_mayhem_mode@243 == 0`;
   - vault addresses @139/@171 == the stored ones, and each vault's owner ∈ {SPL Token, Token-2022}.
4. **Token programs.** New pump tokens are **Token-2022** (6 dec, 1B supply; metadata extensions only in the sample). Older ones are SPL Token. WSOL vaults are SPL Token. Read `amount` at offset 64 for both programs. Reject mints with TransferFee or TransferHook extensions.
5. **TWAP window.** Slot time is 214 ms. Set `TWAP_WINDOW_SLOTS ≈ 140` for 30 s and size the ring buffer to ≥ 256 slots, or make the window time-based from `Clock::unix_timestamp`. Re-check the 5-min staleness and "5 min" Settling triggers in slots.
6. **Upgrade risk (R8).**
   - PumpSwap is upgradeable by a Squads multisig and was upgraded on 2026-12-04; upgrades come several times a month.
   - The layout grew 6 times in 2025–26, always by **appending**.
   - Store expected minimum length and discriminator. Treat an unknown size > 301, or a non-zero tail beyond 287, as "unclear", which means ReduceOnly.
   - Optionally watch the ProgramData `last_deploy_slot` (bytes 4..12) in the keeper for alerting.
7. **Indexer.**
   - Decode events from the emit_cpi inner ix (`e445a52e51cb9a1d` + disc).
   - BuyEvent is variable-length (`ix_name` string); use a borsh parser, not fixed offsets past byte 401.
   - Use the SDK 2.2.0 IDL (`quote_transfer_fee` tail).
   - Event reserves are **pre-trade**; compute post-trade Q_eff/B per item 6.
   - Store vqr as signed (NUMERIC/i128).
   - Request `maxSupportedTransactionVersion: 1`.
   - Tag `boost_buy_and_burn` BuyEvents (fee bps 0, user = boost-vault PDA) and exclude them from organic volume and trader counts; they are a protocol-driven bid in a pool's first minutes.
   - Detect migrations via CompletePumpAmmMigrationEvent / CreatePoolEvent, not via the `migrate_v2` instruction, which is often a no-op.
8. **Backtest data.** GeckoTerminal is the only free 1m/5m OHLCV source (180-day window, 10 req/min). DexPaprika keyless is 1h/24h only, Birdeye needs a key, and DexScreener has no candles. Third-party "liquidity" figures are the raw vault, so neither Q_eff nor Q_real.
