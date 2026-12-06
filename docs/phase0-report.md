# Phase 0 report: checks and backtest

Date: 2026-12-06. Everything below was read-only: mainnet RPC reads, public APIs, local builds. Nothing was sent and no SOL was spent.

Details live in `docs/phase0/`:

| File | What it covers |
|---|---|
| `pumpswap.md` | PumpSwap program, IDL, `Pool` layout, effective reserves, events, migration, slot time |
| `winternitz.md` | Winternitz scheme choice, security, exact byte layouts, compute units, transaction size, TS parity |
| `stack.md` | Versions of every tool and library, Pyth SOL/USD |
| `backtest.md` | 30-day backtest of the default risk parameters |
| `idl/`, `winternitz-vector.json` | Saved IDLs and the cross-language test vector |

## 1. What the checks changed

| Brief assumption | Finding | What we did |
|---|---|---|
| Slot ≈ 400 ms | **≈ 214 ms** (measured over 6 h) | Every slot default re-based to keep the brief's seconds: TWAP 140 slots (30 s), stale 47 (10 s), request TTL 140 (30 s), 5 min = 1,400 |
| `Q_eff = quote vault + virtual_quote_reserves` | Correct, but the field is a **signed i128**, and boosted migrations carry +17.58 SOL of virtual quote with no backing | Price and impact use Q_eff. Liquidity gates (listing, tiers, OI depth cap, ReduceOnly, Settling) use **Q_real** = vault − protocol and creator fees |
| PumpSwap layout is stable | Upgraded by a multisig several times a month. The layout grew 6 times, always by appending | The program checks owner, discriminator, minimum length, WSOL quote, canonical pool, mayhem flag and vault addresses. Anything unclear sends the market to ReduceOnly |
| On-chain Anchor IDL | **Stale** (no virtual reserves) | Code uses the IDL from `@pump-fun/pump-swap-sdk` 2.2.0 |
| Pyth Hermes for SOL/USD | Hermes now returns 401 without a key | The indexer reads the Pyth push account over RPC. No key needed |
| `solana-winternitz` | 0.1.x is forgeable. 0.3.0 (target-sum, Keccak) is sound. An unreleased 0.4.0 changes every byte | Verify code vendored into `thyris-vault` (about 120 lines, MIT attribution). The crate is a test-only dependency pinned to `=0.3.0` |
| Winternitz cost | 849 B signature, 41 B public key, about 35k CU to verify | One transaction is enough. The full withdraw measured **1,197 B** of 1,232, 35 B spare |
| TS and Rust agree | **Yes**, bit for bit, on the saved vector and 200 random cases | `packages/pq` reproduces it in its tests |

New pump tokens are Token-2022. Mints with TransferFee or TransferHook extensions are refused.

## 2. Backtest

**Sample.** 61 canonical WSOL PumpSwap pools, 30 days of 5-minute candles and 3 days of 1-minute candles. Every computation runs through `@thyris/core`, so it matches the program to the lamport.

**Limits of the sample.** 5 of the 66 selected pools were not fetched in time. The sample is survivor-biased: tokens that rugged and vanished from today's lists are missing. Real Thyris order flow, congestion and cross-venue arbitrage were not modelled.

### Main findings

1. **Manipulation, not volatility, decides how much open interest is safe.**
   - Pushing the TWAP costs only the PumpSwap round-trip fee.
   - At the default `OI_DEPTH_FRAC` of 3%, a 30-second push of +5% pays at every liquidity tier. The round can be repeated.
   - The TWAP window length does not change this.
2. **The pool earns from liquidations, not from fees.**
   - Against high-leverage traders, the pool gains strongly over 30 days.
   - Against 2x traders, who are rarely liquidated, up to 49% of runs lose money. The worst run lost 64%.
3. **Persistent informed flow drains the pool at the default caps.** In stress runs the pool loses 95–99% in 30 days. `MAX_NET_EXPOSURE` sets the speed of the drain.
4. **Rugs are frequent and Settling pays early shorts.**
   - Settling fired 1 to 4 times per listed market per month.
   - An insider who shorts before rugging costs the pool a median of 9.3 SOL per event at 500 SOL pool equity.
5. **A fast keeper prevents bad debt.**
   - With a keeper that acts within 2 slots there was no bad debt in any tier.
   - At 10 slots, 4–13% of 10x long liquidations ended below zero.
   - The 30 s TWAP blocks opens only 1.3–2.1% of the time.

### Recommendations

| Parameter | Brief default | Recommendation | Confidence |
|---|---|---|---|
| `TWAP_WINDOW_SLOTS` | 140 | keep 140 | high |
| `MAX_DEV` | 3% | keep 3%, **and fill opens and voluntary closes at the worse of spot and TWAP**. Liquidations, TP/SL and Settling stay on the TWAP | high on the fill rule |
| Tiers 120 / 400 / 1500 SOL | as is | keep. Open the 10x tier only once the keeper is measured to liquidate within about 2 slots, otherwise cap at 5x | medium |
| `OI_DEPTH_FRAC` | 3% | **3% is not safe.** Cap open interest per side at about 0.25 × PumpSwap fee × Q_real: about 0.3% on pools paying 120 bps, 0.075% on pools paying 30 bps | high that 3% is unsafe |
| `MAX_PROFIT_MULT` | 9 | 5 | medium |

## 3. Where things stand

The brief's defaults are still in the code (`DEFAULT_PARAMS`, `LAUNCH_PARAMS` with the 0.5 SOL margin cap). Choosing launch values is the owner's decision. The ops CLI applies them at `init-config` or later through the multisig (`docs/launch.md`).

- **Worse-of fills: done** (review finding H2). `fulfill` and `auto_close` read the live PumpSwap spot. Opens and voluntary closes fill at the worse of spot and TWAP for the trader. Limit opens and take profit trigger only when that worse price reaches the level. Stop loss triggers on the TWAP and fills at the worse price. Liquidation and the profit cap stay on the TWAP. If the pool cannot be read, closes fall back to the TWAP and opens wait. Core, keeper, the Test funds engine and the ticket use the same rule.
  - The backtest already assumed this rule when it recommended keeping `MAX_DEV` at 3% (§A4).
  - The push-and-hold attack behind the `OI_DEPTH_FRAC` finding is not affected by it: by the time the attacker closes, spot and TWAP are both at the pushed price. That recommendation stands.
- **Fee-aware OI cap:** this would need the program to read PumpSwap's fee tier. It is not built. A flat `OI_DEPTH_FRAC` is the launch-time substitute.
- **Coin creators** pay only 25 bps on their own pool, so no usable cap stops a creator from manipulating price. This is a residual risk, bounded only by the absolute caps and the 0.5 SOL launch margin cap.

### [OWNER] decisions from this phase

1. `OI_DEPTH_FRAC` at launch. Pick one:
   - flat 0.3%: safe on young pools that pay ≥ 100 bps, exposed on deep pools;
   - flat 0.075%: safe on every tier except against the creator, but thin markets become tiny (about 0.09 SOL per side at 120 SOL);
   - fund a program change for the fee-aware cap.
2. `MAX_PROFIT_MULT` 5 instead of 9.
3. The 10x tier: on from day one, or only after the keeper's measured fill delay is ≤ 2 slots.
4. Business questions the data raised:
   - a higher fee or borrow rate for low leverage;
   - a lower cap for shorts in fresh markets;
   - a lower `MAX_NET_EXPOSURE`.

The matching `ops` commands are in `docs/launch.md`, "Risk parameters at launch".
