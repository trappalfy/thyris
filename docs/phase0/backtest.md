# Phase 0: Backtest of the default risk parameters

Date: 2026-12-06. On-chain snapshot 16:49 UTC. Candle window: 30 days of 5m candles and 3 days of 1m candles, ending at the snapshot.
Method: read-only. Pools were verified and reserves read with `getMultipleAccounts` on `https://api.mainnet-beta.solana.com`. Candles came from the GeckoTerminal public API. Every fee, impact, limit, borrow, liquidation, profit-cap and status computation calls `@thyris/core` (`DEFAULT_PARAMS` unless a row says otherwise). Code: `tools/backtest/src` (`fetch.ts`, `run.ts`). Full output: `tools/backtest/data/results.md` (gitignored; rerun commands at the end).

Pools are named by the first four characters of the pool address. No token names are used.

## Summary

**Sample.** 61 canonical WSOL PumpSwap pools, all checked on chain. 30-day 5m coverage is 633 pool-days and 3-day 1m coverage is 126 pool-days. **The fetch did not complete:** 5 of the 66 selected pools were not fetched when the time budget ran out. All of them are established pools (≥ 7 days old). The fetch order (collapsing, then young, then established from youngest to oldest) put the cut on the oldest established pools. Every pool was found through today's lists, so the sample is survivor-biased (see "Data and limitations").

**Recommended values**

| parameter | default | recommendation | basis |
|---|---|---|---|
| `TWAP_WINDOW_SLOTS` | 140 (30 s) | **keep 140** | Longer windows block more opens and lag more. At 700 slots, opens are blocked about 5% of the time and 2.3% of requests expire. The window length does not change what manipulation costs (B3), so a longer window buys nothing. §A2, §B3 |
| `MAX_DEV` | 3% | **keep 3%, and fill opens and voluntary closes at the worse of spot and TWAP** | With TWAP fills, opening when spot already leads the TWAP by 1–3% earns +1.0–2.4% gross within one minute, which is more than the round-trip cost. The pool pays that. Worse-of fills make the trade negative in every bucket. A lower MAX_DEV alone does not remove the edge: at 0.5–1% it is still +0.3–0.4%. §A4 |
| `LIST_MIN_QUOTE_SOL` / `TIER_5X_QUOTE_SOL` / `TIER_10X_QUOTE_SOL` | 120 / 400 / 1500 | **keep**, but open the 10x tier only with keepers that liquidate within about 2 slots of the TWAP crossing | With a 2-slot keeper there is no bad debt in any tier. With a 10-slot (2 s) keeper, 13% (jump path) / 4% (smooth path) of 10x long liquidations end below zero, while the 3x and 5x tiers stay at 0. §D3 |
| `OI_DEPTH_FRAC` | 3% | **3% is not supported. Cap OI per side at about 0.25 × PumpSwap fee × Q_real**: about 0.3% on pools paying 120 bps, 0.25% at 100 bps and 0.075% at 30 bps. A flat 0.5% would still leave pools on the 30 bps tier open to attack. The cap does not cover a coin creator, who gets the creator share back and pays only 25 bps | Pushing the TWAP costs only the PumpSwap round-trip fee. At 3%, push-and-hold pays at every tier. The fraction that is safe with a 2× margin is about 0.5–0.7 × the fee for a one-sided attack, and half that if the attacker also shorts the unwind. §B1, §B2 |
| `MAX_PROFIT_MULT` | 9 | **5** | The cap rarely binds for ordinary flow (≤ 0.13% of closes at 9×). At 5× it cuts the worst 30-day pool result against pump-riding 2x traders from −64% to −39% (equity 500, OI_DEPTH_FRAC 3%). It also cuts a 10x short's payout at a rug from about +759% to +400%. §C3, §D2 |

**Main findings**

1. **Manipulation, not volatility, decides OI size.** One PumpSwap pool is the whole oracle. The attacker's only cost is the round-trip swap fee, which is about f·Q_eff·d for a push of d. The profit is OI·d. Both scale with d, so what decides the attack is OI / (f·Q_eff). Neither the TWAP window, MAX_DEV nor the Thyris fee changes that ratio. At the 3% default, a 30-second hold at +5% nets 0.07 SOL (Q_real 120) up to 6.3 SOL (Q_real 5000, equity 5000) per round with no counter-flow. The round can be repeated. The observed counter-flow is below break-even at every tier: only 1.6× below at Q_real 120, but 5× or more below at deeper tiers. Organic ±5% moves are not reversed within 5 minutes. (B)
2. **Pool profit comes from liquidations, not fees.** Against traders at L_max, the pool makes +178% to +319% (median over runs, 30 days, equity 500). Most of that is the equity the pool keeps when a position is liquidated (mmr = 0.5/L_max). Against 2x traders, who are rarely liquidated, fees do not cover the edge: up to 49% of 30-day runs lose (contrarian; 17% for momentum), and the worst run is −64% (momentum traders riding pumps with no stops). (C1, C2)
3. **Informed flow at full caps drains the pool, and the cap that sets the speed is MAX_NET_EXPOSURE.** In the stress runs, all OI sits on the side that wins over the next 1–24 h. The pool then loses 95–99% in 30 days and up to 37% of equity in one day. At equity 500 the fastest configurations halve it in 1–2 days. These are upper bounds. They still mean the default caps cannot survive persistent informed flow. (C1, C3)
4. **Rugs are frequent, and Settling pays insiders.** Settling fired 0.9 times per listed pool-month over 30 days (5m candles, spot extremes) and about 4 times per pool-month over the last 3 days (1m candles, program-style 30 s TWAP; this period over-samples today's collapses). The settlement TWAP lands at about 0.24 × the 5-minute peak, while spot 5 minutes later is near 0.06×. Shorts at L_max take +759% at 10x. An insider who shorts and then rugs costs the pool a median of 9.3 SOL per event at equity 500 when the short side is full. (D1, D2)
5. **The 30 s TWAP rarely blocks opens and stops gap risk with fast keepers.** Opens are blocked 1.3% / 2.1% of listable time (smooth / jump path). Most of that is on 120–400 SOL pools (4.9% / 7.0%); at ≥ 1500 opens are almost never blocked. At most 0.7% of requests expire. With a 2-slot keeper there is no bad debt at any tier. (A1, D3)

Not tested: real Thyris order flow, cross-venue arbitrage, Solana congestion, and tokens that rugged 5–30 days ago and are no longer listed anywhere (see "Data and limitations").

---

## A. TWAP vs spot

**Method.** For every pool, each 1m candle is expanded to 280 slots (60 s / 0.214 s) under two path models that bracket the unknown intra-minute path:
- **smooth**: a constant-speed walk o → first extreme → second extreme → c;
- **jump**: each of o, extreme, extreme and c is held for 15 s, so every move is a single swap.

The extreme order is low-first when c ≥ o. The 30 s TWAP is the trailing 140-slot average; spot-checks against `@thyris/core` `twap()` agree to <1e-12. Opens are blocked when |spot − TWAP|/TWAP > MAX_DEV. Requests are counted as a request at every slot:
- delayed: blocked at +2 slots (MIN_DELAY);
- expired: never unblocked within REQUEST_TTL = 140 slots.

Only *listable* minutes count: ≥ 30 min after migration and Q_real(t) ≥ 120 SOL. The "bound" column needs no path model: a block within minute m is only possible if the range of candles m−1 and m exceeds 3%.

### A1. MAX_DEV = 3%, TWAP 140 slots (30 s), by Q_real tier (listable minutes only)

Each cell: smooth-path model / jump-path model. "Bound" = share of minutes where the two-candle range exceeds 3%, i.e. a block is *possible* at all.

| Q_real tier (SOL) | minutes | time blocked | minutes with any block | bound: block possible | requests delayed (first try) | requests expired (TTL 140) |
| --- | --- | --- | --- | --- | --- | --- |
| 120–400 (3x) | 28317 | 4.9% / 7.0% | 10.3% / 30.0% | 46.3% | 4.9% / 7.0% | 0.70% / 0.13% |
| 400–1500 (5x) | 51258 | 1.6% / 2.8% | 3.6% / 13.4% | 26.7% | 1.6% / 2.8% | 0.15% / 0.05% |
| ≥1500 (10x) | 85690 | 0.0% / 0.1% | 0.0% / 0.5% | 1.3% | 0.0% / 0.1% | 0.01% / 0.00% |
| all listable | 165265 | 1.3% / 2.1% | 2.9% / 9.5% | 16.9% | 1.3% / 2.1% | 0.17% / 0.04% |

### A2. Sensitivity to TWAP window and MAX_DEV (all listable minutes)

| TWAP window (slots) | MAX_DEV | time blocked | minutes with any block | requests delayed | requests expired |
| --- | --- | --- | --- | --- | --- |
| 70 (15 s) | 3% | 0.5% / 1.4% | 0.9% / 10.4% | 0.5% / 1.4% | 0.06% / 0.00% |
| 140 (30 s) | 2% | 2.6% / 3.6% | 5.4% / 14.7% | 2.6% / 3.6% | 0.38% / 0.09% |
| 140 (30 s) | 3% | 1.3% / 2.1% | 2.9% / 9.5% | 1.3% / 2.1% | 0.17% / 0.04% |
| 140 (30 s) | 5% | 0.5% / 0.9% | 1.1% / 4.8% | 0.5% / 0.9% | 0.06% / 0.01% |
| 280 (60 s) | 3% | 2.6% / 3.0% | 6.2% / 9.5% | 2.6% / 3.0% | 0.60% / 0.38% |
| 700 (150 s) | 3% | 4.9% / 5.3% | 10.0% / 11.5% | 4.9% / 5.3% | 2.35% / 2.25% |

### A3. How far the 30 s TWAP lags spot in fast minutes (smooth / jump model)

| minute type | count | lag at minute end, median | max lag in minute, median | max lag in minute, p90 |
| --- | --- | --- | --- | --- |
| range ≥ 5%, \|Δ\| < 5% | 5350 | 1.4% / 0.9% | 2.6% / 5.6% | 5.1% / 9.2% |
| \|Δ1m\| 5–10% | 3021 | 1.4% / 0.6% | 2.8% / 8.3% | 6.5% / 14.5% |
| \|Δ1m\| 10–20% | 793 | 2.6% / 1.0% | 5.3% / 16.5% | 10.5% / 25.3% |
| \|Δ1m\| ≥ 20% | 221 | 5.4% / 1.3% | 11.3% / 33.6% | 21.2% / 66.9% |

### A4. Stale-TWAP edge: open toward spot when spot leads TWAP by |dev| (under MAX_DEV), close at TWAP 1 or 2 min later

Gross of Thyris costs. Round-trip cost is 0.09% fee plus 2 × impact (0.1 × N/Q_real, max 0.3% each side).

| \|spot−TWAP\| at entry | model | n | mean edge, +1 min | median, +1 min | win rate | mean edge, +2 min | mean edge +1 min if fills use worse of spot/TWAP |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0–0.5% | smooth | 136850 | 0.01% | 0.00% | 52% | 0.01% | -0.20% |
| 0–0.5% | jump | 149670 | 0.07% | 0.00% | 32% | 0.07% | -0.02% |
| 0.5–1% | smooth | 18718 | 0.32% | 0.16% | 56% | 0.40% | -0.60% |
| 0.5–1% | jump | 10467 | 0.43% | 0.19% | 52% | 0.47% | -0.40% |
| 1–2% | smooth | 6357 | 1.04% | 0.91% | 64% | 1.17% | -0.77% |
| 1–2% | jump | 3088 | 1.34% | 1.57% | 61% | 1.44% | -0.41% |
| 2–3% | smooth | 1658 | 1.99% | 1.88% | 65% | 2.22% | -1.03% |
| 2–3% | jump | 985 | 2.39% | 2.87% | 64% | 2.46% | -0.56% |

**Reading.**
- **Blocking happens mostly on thin pools.** At ≥ 1500 SOL, opens are almost never blocked. At 120–400 SOL they are blocked 4.9% / 7.0% of the time. Most blocks clear within the 140-slot TTL, so expiries are rare.
- **The two path models disagree on how often a block happens, but agree on how long blocks last.** For "minutes with any block" they differ by 3×: one large swap puts spot 3% away from the TWAP for a moment, and a smooth walk often does not. For "time blocked" they differ much less. 1m candles cannot say which is closer. The hard bound (a block is possible at all) applies to 17% of listable minutes.
- **The window length cuts both ways.** At 70 slots, blocking roughly halves. At 280 slots it rises 1.5–2×. At 700 slots about 2.3% of requests expire. MAX_DEV 2% raises blocking 1.7–2×, and 5% cuts it by more than half.
- **Lag protects, but it can be traded against.** In minutes that move ≥ 20%, the 30 s TWAP trails spot at the worst point of the minute by 11% / 34% (median, smooth / jump). That lag is what protects positions from single-swap wicks (liquidations, manipulation). A4 shows what it costs. If spot already leads the TWAP, a trader who opens toward spot at the TWAP captures the catch-up: at 1–3% deviation, a mean of +1.0–2.4% within one minute, with a 61–65% win rate. The round trip on Thyris costs 0.09% plus at most 2 × 0.3% impact.
- **Fix the edge with worse-of fills, not a lower MAX_DEV.** Filling opens and voluntary closes at the worse of spot and TWAP (max for a long open or short close, min for a short open or long close) makes the edge negative in every bucket. Lowering MAX_DEV does not: at 0.5–1% deviation the edge with TWAP fills is still +0.3–0.4%. Liquidations, TP/SL triggers and Settling should stay on the TWAP. Section C fills entries at candle closes, so it does not include this edge. With TWAP fills, C overstates what the pool earns.

## B. Manipulation cost

**Method.** The attack:
1. Open Thyris longs at the clean TWAP. There is no deviation, so MAX_DEV does not block.
2. Buy on PumpSwap until spot is +d.
3. Hold spot there for the whole TWAP window.
4. Close on Thyris at the lifted TWAP. Closes ignore MAX_DEV.
5. Sell the tokens back.

The PumpSwap leg uses constant product on Q_eff, where price ∝ Q_eff²:
- SOL needed: X = Q_eff·(√(1+d) − 1).
- Round-trip fee cost: 2·f·X, where f is the live PumpSwap fee tier for the pool's market cap. A buy pays fees on the way in, the dump pays them on the way out, and the curve otherwise returns the SOL.
- Counter-flow: any SOL that other traders sell into the pumped price during the hold has to be bought back at the premium. After the unwind, the attacker loses about F·(d/(1+d) + 2f) on F SOL of absorbed net selling.

The Thyris leg uses `@thyris/core` `computeOpen`/`computeClose` exactly:
- 0.045% fee each way;
- impact min(0.3%, 0.1·N/Q_real) per position;
- positions of at most 5 SOL collateral at the tier's L_max;
- OI = min(OI_DEPTH_FRAC·Q_real, OI_POOL_FRAC·pool equity).

F\* is the break-even net selling during the hold. "Observed flow" is gross 1m volume ÷ 2 per 30 s at that depth (the sell half), taken from the 1m data in a ±60% Q_real band around each tier. Net selling is normally smaller than gross selling, so comparing F\* with gross flow is generous to the defence.

### B1. Hold PumpSwap +5% for the 30 s TWAP window, attacker maximises Thyris OI (defaults: OI_DEPTH_FRAC 3%, OI_POOL_FRAC 5%)

f = PumpSwap total fee from the live FeeConfig tier for the estimated market cap (mcap = Q_eff²·1e9/k, k = median Q_eff·B of the universe). Thyris profit uses @thyris/core (0.045% fee each way, impact capped 0.3%, ≤5 SOL collateral per position). F* = net selling by others (SOL, during the 30 s hold) the attacker can absorb before the attack stops paying. Observed flow = gross 1m volume ÷ 2 per 30 s at that depth (p25 / median).

| pool equity | Q_real | Q_eff | mcap (SOL) | f (bps) | L_max | max OI (binding cap) | collateral | Thyris profit | push X | PumpSwap fees | net if no counter-flow | break-even flow F* | observed 30 s flow p25 / p50 | verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 500 | 60 | 78 | 283 | 125 | 3x | 1.8 (depth) | 0.60 | 0.077 | 1.92 | 0.048 | 0.029 | 0.40 | 0.00 / 0.00 | profitable at typical flow |
| 500 | 120 | 138 | 890 | 120 | 3x | 3.6 (depth) | 1.20 | 0.155 | 3.40 | 0.082 | 0.073 | 1.02 | 0.00 / 0.62 | profitable at typical flow |
| 500 | 400 | 418 | 8199 | 100 | 5x | 12.0 (depth) | 2.40 | 0.515 | 10.31 | 0.206 | 0.309 | 4.57 | 0.03 / 0.88 | profitable at typical flow |
| 500 | 1500 | 1518 | 108k | 30 | 10x | 25.0 (pool) | 2.50 | 1.139 | 37.48 | 0.225 | 0.914 | 17.05 | 0.00 / 0.04 | profitable at typical flow |
| 500 | 5000 | 5018 | 1184k | 30 | 10x | 25.0 (pool) | 2.50 | 1.201 | 123.91 | 0.743 | 0.457 | 8.53 | 0.05 / 0.60 | profitable at typical flow |
| 5000 | 60 | 78 | 283 | 125 | 3x | 1.8 (depth) | 0.60 | 0.077 | 1.92 | 0.048 | 0.029 | 0.40 | 0.00 / 0.00 | profitable at typical flow |
| 5000 | 120 | 138 | 890 | 120 | 3x | 3.6 (depth) | 1.20 | 0.155 | 3.40 | 0.082 | 0.073 | 1.02 | 0.00 / 0.62 | profitable at typical flow |
| 5000 | 400 | 418 | 8199 | 100 | 5x | 12.0 (depth) | 2.40 | 0.515 | 10.31 | 0.206 | 0.309 | 4.57 | 0.03 / 0.88 | profitable at typical flow |
| 5000 | 1500 | 1518 | 108k | 30 | 10x | 45.0 (depth) | 4.50 | 1.932 | 37.48 | 0.225 | 1.707 | 31.83 | 0.00 / 0.04 | profitable at typical flow |
| 5000 | 5000 | 5018 | 1184k | 30 | 10x | 150.0 (depth) | 15.00 | 7.046 | 123.91 | 0.743 | 6.303 | 117.55 | 0.05 / 0.60 | profitable at typical flow |

### B2. Largest OI_DEPTH_FRAC that keeps the attack's profit ≤ ½ of its cost (2× safety margin), pool cap not binding

Each cell: no counter-flow / counter-flow at the observed p25 (quiet-period) 30 s flow for that depth. Last column: the attacker also opens shorts at the top and rides the unwind (the sell-back is itself a −d/(1+d) move), so one round trip of PumpSwap fees pays for two Thyris legs; no counter-flow.

| Q_real | f (bps) | d = +3% | d = +5% | d = +10% | d = +20% | d = +5%, long up + short down |
| --- | --- | --- | --- | --- | --- | --- |
| 60 | 125 | 0.88% / 0.88% | 0.84% / 0.84% | 0.81% / 0.81% | 0.78% / 0.78% | 0.42% |
| 120 | 120 | 0.74% / 0.74% | 0.71% / 0.71% | 0.69% / 0.69% | 0.67% / 0.67% | 0.36% |
| 400 | 100 | 0.56% / 0.56% | 0.54% / 0.54% | 0.52% / 0.52% | 0.50% / 0.51% | 0.27% |
| 1500 | 30 | 0.16% / 0.16% | 0.15% / 0.15% | 0.15% / 0.15% | 0.15% / 0.15% | 0.08% |
| 5000 | 30 | 0.16% / 0.16% | 0.15% / 0.15% | 0.15% / 0.15% | 0.14% / 0.15% | 0.08% |

### B3. Attack net P&L (SOL) vs TWAP window, pool equity 5000, OI_DEPTH_FRAC 3%, d = +5%, counter-flow at p25 rate × window

| Q_real | no counter-flow | 15 s | 30 s | 60 s | 150 s | 300 s |
| --- | --- | --- | --- | --- | --- | --- |
| 120 | 0.07 | 0.07 | 0.07 | 0.07 | 0.07 | 0.07 |
| 400 | 0.31 | 0.31 | 0.31 | 0.31 | 0.30 | 0.29 |
| 1500 | 1.71 | 1.71 | 1.71 | 1.71 | 1.71 | 1.71 |
| 5000 | 6.30 | 6.30 | 6.30 | 6.30 | 6.29 | 6.28 |

### B4. Natural counter-flow: how much of a ±5% one-minute move is still there later (listable minutes)

| move | n | retained after 1 min (median) | after 5 min (median) | share keeping ≥ half after 1 min |
| --- | --- | --- | --- | --- |
| +5% or more in 1 min | 2050 | 100% | 94% | 80% |
| −5% or more in 1 min | 1982 | 90% | 91% | 81% |

### B5. PumpSwap fee (bps) the sampled pools pay today, by Q_real tier (market cap = spot × 1e9 tokens)

| Q_real tier | pools | fee range (bps) | median (bps) |
| --- | --- | --- | --- |
| 120–400 | 13 | 100–120 | 110 |
| 400–1500 | 16 | 30–100 | 90 |
| ≥1500 | 27 | 30–80 | 30 |

**Reading.**
- **PumpSwap fee assumed.** f is the total fee from the live FeeConfig tier for the pool's market cap (B5). It is 125 bps below 420 SOL, 100–120 bps up to 9,820 SOL, and then falls step by step to 30 bps from 98,240 SOL, which covers most pools at Q_real ≥ 1500.
- **A coin creator pays much less.** Most of the fee is the creator share: 95 of the 120 bps on young pools, and 5 of the 30 bps on the deepest. An attacker who receives the creator fee pays only the LP + protocol share, which is 25 bps at every tier above 420 SOL market cap. On thin pools that is about 1/5 of the cost shown. The creator is also the natural rug insider (D2b).
- **At the defaults the attack pays at every tier.** At equity 500 it nets 0.03–0.9 SOL per 30-second round; the pool cap of 25 SOL per side binds from Q_real ≈ 830. At equity 5000 it nets up to 6.3 SOL on a 5000 SOL pool. The break-even counter-flow F\* ranges from 1.6× the median 30-second sell flow observed at that depth (Q_real 120) to hundreds of times it (Q_real 1500, where the sampled deep pools trade very little per 30 s).
- **Nothing in the data suggests a quick counter-reaction.** Organic ±5% one-minute moves keep 90–100% of their size after 1 minute and after 5 minutes (B4).
- **Only OI relative to PumpSwap fee × depth matters.** Profit ≈ OI·d, and fee cost ≈ f·Q_eff·d. Both are linear in d, so the safe ratio OI/Q_eff ≈ f/2 ÷ (safety margin) does not depend on the size of the push or the window. B2 shows exactly that: about 0.84% at 125 bps, 0.54% at 100 bps and 0.15% at 30 bps, flat across d = 3–20%. The sell-back after the push is itself a −d/(1+d) move. An attacker who opens shorts at the top rides it for free, which halves the safe fraction (last column of B2).
- **Most knobs do not help.**
  - A longer TWAP window: holding costs only the absorbed counter-flow, which is small (B3).
  - MAX_DEV: the open happens at a clean TWAP, and closes ignore MAX_DEV.
  - Worse-of fills: after a full hold, spot equals the TWAP.
  - The Thyris fee: the attacker raises d until the fee is negligible.
- **What does help:**
  - OI tied to the PumpSwap fee × depth (recommendation in E).
  - A pool cap small enough that the absolute loss per round is tolerable.
  - Counter-flow or cross-venue arbitrage, which this data cannot show. Candles cannot separate a manipulation push from an informed move. Measuring how much selling arrives within 30 s of a large single buy needs swap-level history (pool events), which is the natural next study.

## C. Pool P&L simulation

**Method.** One LP pool, all sampled markets at once, 5m candles over 30 days (younger pools from their migration). `@thyris/core` drives every money movement:
- `computeOpen` with impact;
- `checkOpenLimits`: OI per side, OI_POOL_FRAC, MAX_NET_EXPOSURE, ≤ 5 SOL collateral per position, so a full side is several positions;
- the borrow index from utilisation (`accrueBorrowIndex`, `borrowRateHE9`);
- `computeClose`, `computeLiquidation` with keeper reward, the profit cap, and the 70/30 fee split.

Markets:
- list ≥ 30 min after migration with Q_real ≥ 120 and volume in the last hour;
- go ReduceOnly below 60 and back to Active at 120;
- go Settling on a TWAP drop ≥ 70% (or Q_real −60%) within 5 min, which closes everything at the TWAP with the cap and delists the market.

Pricing inside a candle:
- Entries and time exits are at the candle close.
- TP, SL, liquidation, profit cap and Settling fire where the TWAP crosses their level along o → extreme → extreme → c.
- The TWAP's excursion is the spot wick × κ, with κ calibrated on the 1m data.
- Liquidations and stops fill 10 slots after the crossing with the jump-path TWAP speed (|move|/140 per slot); TP and the cap fill at their level.

Populations: one campaign per market at a time, sized to fill the side's remaining cap.
- **Momentum:** enter in the direction of a ≥ x move over the last 5 min / 15 min / 1 h; x = 5/10/20%.
- **Contrarian:** the same signal, opposite side.
- **Random:** 1 entry per market-hour on average, random side, 3 seeds.

Each population runs at the tier's L_max and at 2x, with:
- TP/SL (price move from entry) ∈ {10/5%, 25/10%, 50/20%, none};
- max hold ∈ {1 h, 6 h, 24 h}.

Stress:
- **All OI on the winning side:** every time a market is flat, open on the side that wins over the next 1/6/24 h at the full cap, and exit at the horizon. This assumes knowledge of the direction, not the path, so liquidations can still happen.
- **Perfect foresight:** also exit at the best TWAP reached before any would-be liquidation.

Accounting check on every run: pool + traders + treasury + keeper rewards sum to zero (max residual is reported). `@thyris/core` `equity()` confirms every simulated liquidation is liquidatable at its fill.

TWAP wick calibration on 1m data (33218 five-minute buckets at Q_real ≥ 120): the 30 s TWAP reaches 71% (jump path) / 73% (smooth path) of the spot wick beyond max/min(open, close). Inside a single 1m candle the TWAP reaches 54% of the wick (jump path). C uses κ = 0.71 on 5m candles (jump, the larger); a κ = 1 row shows raw spot wicks.

### C1. Pool equity 500 SOL, all 61 markets share the pool, default parameters, keeper latency 10 slots, TWAP wick factor κ = 0.71

| population | runs | 30-day pool P&L, median | p5 / worst | p95 | runs losing | worst day, median / worst | max drawdown, median / worst | positions per run | profit-cap closes (+ capped settlements) | liquidations / closes | bad-debt events / median SOL / max SOL |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| momentum, L_max | 108 | 318.5% | 30.3% / 17.8% | 872.8% | 0% | -1.4% / -16.2% | 3.5% / 17.9% | 3165 | 0.13% (+0) | 26.8% | 67 / 0.00 / 11.22 |
| momentum, 2x | 108 | 78.1% | -36.8% / -63.9% | 265.2% | 17% | -6.6% / -33.7% | 8.7% / 64.9% | 4997 | 0.04% (+0) | 0.8% | 58 / 0.00 / 1.72 |
| contrarian, L_max | 108 | 177.9% | 3.3% / -8.8% | 421.5% | 3% | -4.8% / -21.2% | 6.3% / 19.7% | 2961 | 0.05% (+0) | 26.8% | 235 / 0.93 / 5.79 |
| contrarian, 2x | 108 | 0.6% | -42.4% / -52.3% | 74.1% | 49% | -7.1% / -19.9% | 22.1% / 56.6% | 3831 | 0.01% (+0) | 1.8% | 145 / 0.00 / 2.51 |
| random, L_max | 36 | 184.9% | 72.1% / 52.7% | 513.2% | 0% | -2.4% / -11.3% | 4.6% / 10.7% | 4716 | 0.03% (+0) | 16.2% | 123 / 2.24 / 6.51 |
| random, 2x | 36 | 22.5% | 3.0% / 1.2% | 66.3% | 0% | -4.9% / -21.0% | 8.8% / 21.9% | 7057 | 0.01% (+0) | 0.4% | 50 / 0.00 / 3.32 |
| all three, raw spot wicks (κ = 1) | 63 | 279.5% | 21.6% / 4.5% | 787.5% | 0% | -1.6% / -15.9% | 3.6% / 13.7% | 3553 | 0.00% (+0) | 22.5% | 118 / 0.87 / 13.37 |
| stress: all OI on the winning side | 6 | -95.0% | -99.7% / -99.8% | -75.6% | 100% | -20.7% / -37.0% | 95.1% / 99.8% | 2107 | 0.41% (+0) | 7.0% | 0 / 0.00 / 0.00 |
| stress: perfect foresight, best exit | 6 | -99.4% | -99.8% / -99.8% | -99.0% | 100% | -26.3% / -36.6% | 99.4% / 99.8% | 1521 | 0.27% (+0) | 0.0% | 0 / 0.00 / 0.00 |

Where the pool's P&L comes from (median SOL over runs, equity 500 SOL). "Liquidation remainder" is the equity still in a position when it is liquidated (≈ mmr·N − reward, with mmr = 0.5/L_max), which the pool keeps:

| population | pool P&L | fees to pool (70%) | liquidation remainder | trading P&L vs traders (rest) |
| --- | --- | --- | --- | --- |
| momentum, L_max | 1592.6 | 117.6 | 941.0 | 485.8 |
| momentum, 2x | 390.7 | 58.9 | 0.0 | 323.6 |
| contrarian, L_max | 889.4 | 101.2 | 969.6 | -211.8 |
| contrarian, 2x | 3.0 | 49.1 | 0.0 | -89.0 |
| random, L_max | 924.4 | 125.2 | 680.1 | 31.2 |
| random, 2x | 112.5 | 48.9 | 0.0 | 10.5 |

Five worst trader-population runs (equity 500 SOL):

| run | pool P&L | fees to pool | worst day | max DD | positions | liquidations | profit-cap closes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| momentum lb1 x0.2 tp- sl- h288 2x | -319.5 (-63.9%) | 5.2 | -113.8 | 64.9% | 210 | 98 | 16 |
| momentum lb1 x0.2 tp- sl- h72 2x | -291.8 (-58.4%) | 6.3 | -123.1 | 61.5% | 283 | 80 | 9 |
| momentum lb1 x0.1 tp- sl- h288 2x | -279.8 (-56.0%) | 8.8 | -168.6 | 60.0% | 396 | 134 | 17 |
| contrarian lb3 x0.05 tp0.1 sl0.05 h288 2x | -261.7 (-52.3%) | 132.1 | -32.4 | 54.2% | 8927 | 0 | 0 |
| contrarian lb12 x0.1 tp0.5 sl0.2 h12 2x | -254.7 (-50.9%) | 83.9 | -75.0 | 56.6% | 4680 | 0 | 0 |

stress: all OI on the winning side (equity 500 SOL):

| run | pool P&L | trader P&L | fees to pool | worst day | days until pool −50% | positions | TP closes | profit-cap closes | capped settlements | liquidations | Settling events | peak locked OI (SOL) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| winning side h12 max | -497.0 (-99.4%) | 485.2 | 22.0 | -119.6 (-23.9%) | 2.1 | 2768 | 0 | 3 | 0 | 91 | 12 | 150.9 |
| winning side h12 1x | -499.0 (-99.8%) | 493.5 | 12.7 | -119.1 (-23.8%) | 2.1 | 4580 | 0 | 0 | 0 | 0 | 12 | 150.0 |
| winning side h72 max | -466.9 (-93.4%) | 452.6 | 13.8 | -84.0 (-16.8%) | 6.3 | 1868 | 0 | 17 | 0 | 402 | 12 | 151.1 |
| winning side h72 1x | -483.3 (-96.7%) | 480.1 | 7.4 | -82.1 (-16.4%) | 4.6 | 1945 | 0 | 0 | 0 | 0 | 12 | 150.6 |
| winning side h288 max | -348.5 (-69.7%) | 334.2 | 10.3 | -87.7 (-17.5%) | 15.0 | 883 | 0 | 27 | 0 | 385 | 12 | 160.1 |
| winning side h288 1x | -466.1 (-93.2%) | 464.4 | 4.1 | -185.2 (-37.0%) | 4.3 | 599 | 0 | 5 | 0 | 1 | 12 | 152.4 |

Markets contributing most (mean pool P&L per run, SOL): `Ho1a…` -103.8, `Fe7b…` -76.7, `B4Wm…` -61.2, `HAUV…` -51.4, `8ewu…` -20.8, `cb4G…` -19.9

stress: perfect foresight, best exit (equity 500 SOL):

| run | pool P&L | trader P&L | fees to pool | worst day | days until pool −50% | positions | TP closes | profit-cap closes | capped settlements | liquidations | Settling events | peak locked OI (SOL) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| oracle h12 max | -497.0 (-99.4%) | 491.3 | 13.3 | -183.2 (-36.6%) | 0.9 | 1651 | 1649 | 2 | 0 | 0 | 12 | 150.0 |
| oracle h12 1x | -499.0 (-99.8%) | 495.2 | 8.8 | -174.4 (-34.9%) | 1.0 | 3470 | 3470 | 0 | 0 | 0 | 12 | 150.3 |
| oracle h72 max | -497.1 (-99.4%) | 494.8 | 5.4 | -138.5 (-27.7%) | 1.6 | 948 | 943 | 5 | 0 | 0 | 12 | 150.0 |
| oracle h72 1x | -499.0 (-99.8%) | 497.4 | 3.7 | -124.1 (-24.8%) | 2.1 | 1731 | 1731 | 0 | 0 | 0 | 12 | 150.5 |
| oracle h288 max | -497.3 (-99.5%) | 495.6 | 4.0 | -91.1 (-18.2%) | 2.8 | 502 | 487 | 15 | 0 | 0 | 12 | 150.0 |
| oracle h288 1x | -494.0 (-98.8%) | 492.8 | 2.7 | -100.0 (-20.0%) | 4.0 | 823 | 818 | 3 | 0 | 0 | 12 | 150.3 |

Markets contributing most (mean pool P&L per run, SOL): `B4Wm…` -126.3, `Ho1a…` -103.3, `HAUV…` -82.3, `Fe7b…` -63.1, `FnzK…` -33.8, `HMzv…` -20.3

### C2. Pool equity 5000 SOL, all 61 markets share the pool, default parameters, keeper latency 10 slots, TWAP wick factor κ = 0.71

| population | runs | 30-day pool P&L, median | p5 / worst | p95 | runs losing | worst day, median / worst | max drawdown, median / worst | positions per run | profit-cap closes (+ capped settlements) | liquidations / closes | bad-debt events / median SOL / max SOL |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| momentum, L_max | 108 | 40.3% | 3.5% / 1.7% | 103.2% | 0% | -0.4% / -2.5% | 1.9% / 4.6% | 3551 | 0.12% (+0) | 29.1% | 152 / 0.00 / 26.06 |
| momentum, 2x | 108 | 10.6% | -6.2% / -12.0% | 37.3% | 17% | -1.6% / -5.2% | 3.2% / 13.6% | 7333 | 0.03% (+0) | 0.7% | 134 / 0.00 / 16.79 |
| contrarian, L_max | 108 | 28.4% | 2.6% / 0.8% | 71.5% | 0% | -0.8% / -2.1% | 1.6% / 3.6% | 3577 | 0.04% (+0) | 30.2% | 356 / 1.69 / 9.39 |
| contrarian, 2x | 108 | 0.9% | -10.5% / -20.9% | 12.1% | 42% | -1.4% / -4.2% | 5.3% / 22.6% | 7313 | 0.01% (+0) | 1.3% | 341 / 0.00 / 4.84 |
| random, L_max | 36 | 66.7% | 43.6% / 39.7% | 89.6% | 0% | -0.7% / -8.6% | 2.1% / 8.1% | 9142 | 0.04% (+0) | 18.0% | 442 / 13.18 / 36.57 |
| random, 2x | 36 | 9.8% | 0.9% / -2.3% | 18.2% | 3% | -2.0% / -7.2% | 4.1% / 10.3% | 26993 | 0.00% (+0) | 0.3% | 337 / 0.00 / 31.33 |
| all three, raw spot wicks (κ = 1) | 63 | 45.9% | 3.5% / 1.2% | 91.7% | 0% | -0.5% / -4.4% | 1.8% / 4.6% | 4479 | 0.00% (+0) | 24.5% | 258 / 1.99 / 42.56 |
| stress: all OI on the winning side | 6 | -88.7% | -100.0% / -100.0% | -55.2% | 100% | -8.6% / -13.5% | 88.8% / 100.0% | 10829 | 0.14% (+0) | 2.8% | 0 / 0.00 / 0.00 |
| stress: perfect foresight, best exit | 6 | -99.6% | -100.0% / -100.0% | -94.3% | 100% | -14.8% / -23.7% | 99.6% / 100.0% | 8392 | 0.09% (+0) | 0.0% | 0 / 0.00 / 0.00 |

Where the pool's P&L comes from (median SOL over runs, equity 5000 SOL). "Liquidation remainder" is the equity still in a position when it is liquidated (≈ mmr·N − reward, with mmr = 0.5/L_max), which the pool keeps:

| population | pool P&L | fees to pool (70%) | liquidation remainder | trading P&L vs traders (rest) |
| --- | --- | --- | --- | --- |
| momentum, L_max | 2013.5 | 143.6 | 1269.8 | 443.8 |
| momentum, 2x | 532.0 | 76.0 | 0.0 | 406.7 |
| contrarian, L_max | 1421.4 | 146.7 | 1499.1 | -124.3 |
| contrarian, 2x | 47.2 | 75.7 | 0.0 | -65.8 |
| random, L_max | 3335.0 | 460.6 | 2642.4 | -39.1 |
| random, 2x | 489.7 | 240.0 | 0.0 | 111.0 |

### C3. Sensitivity to OI_DEPTH_FRAC and MAX_PROFIT_MULT (stress runs at L_max, holding 1 h / 6 h / 24 h; worst of the three)

| pool equity | OI_DEPTH_FRAC | MAX_PROFIT_MULT | winning side: 30-day pool P&L | winning side: worst day | perfect foresight: worst day | perfect foresight: days to −50% | profit-cap closes (all stress runs) | momentum L_max (15 min, 10%, TP 50%/SL 20%, 6 h): pool P&L | momentum 2x, no stops, 24 h hold (worst of 5/10/20% triggers): pool P&L |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 500 | 0.01 | 5x | -99.4% | -21.6% | -35.6% | 1.2 | 157 | 177.0% | -14.1% (worst day -9.4%, 19 cap closes) |
| 500 | 0.01 | 9x | -99.4% | -22.1% | -37.1% | 1.2 | 63 | 177.0% | -21.4% (worst day -9.3%, 10 cap closes) |
| 500 | 0.01 | 20x | -99.4% | -21.3% | -37.3% | 1.2 | 16 | 177.0% | -26.0% (worst day -17.0%, 4 cap closes) |
| 500 | 0.02 | 5x | -99.4% | -24.6% | -37.6% | 1.1 | 164 | 327.6% | -20.5% (worst day -14.7%, 23 cap closes) |
| 500 | 0.02 | 9x | -99.4% | -24.2% | -38.9% | 1.1 | 77 | 327.6% | -43.6% (worst day -28.0%, 17 cap closes) |
| 500 | 0.02 | 20x | -99.4% | -23.4% | -39.1% | 1.1 | 18 | 327.6% | -58.6% (worst day -35.1%, 5 cap closes) |
| 500 | 0.03 | 5x | -99.4% | -24.9% | -36.3% | 0.9 | 168 | 473.2% | -38.8% (worst day -17.7%, 26 cap closes) |
| 500 | 0.03 | 9x | -99.4% | -23.9% | -36.6% | 0.9 | 69 | 473.2% | -63.9% (worst day -22.8%, 16 cap closes) |
| 500 | 0.03 | 20x | -99.4% | -23.0% | -36.7% | 0.9 | 18 | 473.2% | -89.7% (worst day -47.7%, 7 cap closes) |
| 500 | 0.05 | 5x | -99.4% | -22.6% | -34.6% | 1.0 | 165 | 729.6% | -38.1% (worst day -17.7%, 28 cap closes) |
| 500 | 0.05 | 9x | -99.4% | -21.8% | -34.7% | 1.0 | 77 | 729.6% | -67.6% (worst day -22.8%, 15 cap closes) |
| 500 | 0.05 | 20x | -99.4% | -21.9% | -34.7% | 1.0 | 18 | 729.6% | -90.7% (worst day -47.8%, 7 cap closes) |
| 5000 | 0.01 | 5x | -99.5% | -6.1% | -15.8% | 5.1 | 320 | 16.5% | -6.0% (worst day -2.8%, 22 cap closes) |
| 5000 | 0.01 | 9x | -99.6% | -7.4% | -15.8% | 5.1 | 118 | 16.5% | -7.2% (worst day -2.8%, 12 cap closes) |
| 5000 | 0.01 | 20x | -99.5% | -8.1% | -15.8% | 5.1 | 33 | 16.5% | -7.2% (worst day -3.0%, 4 cap closes) |
| 5000 | 0.02 | 5x | -99.9% | -10.8% | -19.4% | 3.1 | 283 | 34.6% | -7.5% (worst day -3.3%, 27 cap closes) |
| 5000 | 0.02 | 9x | -99.9% | -10.4% | -19.4% | 3.0 | 112 | 34.6% | -10.0% (worst day -3.4%, 15 cap closes) |
| 5000 | 0.02 | 20x | -99.9% | -10.4% | -19.3% | 3.0 | 30 | 34.6% | -9.9% (worst day -3.9%, 5 cap closes) |
| 5000 | 0.03 | 5x | -99.9% | -12.8% | -23.9% | 2.1 | 297 | 53.1% | -7.7% (worst day -4.1%, 32 cap closes) |
| 5000 | 0.03 | 9x | -99.9% | -12.8% | -23.7% | 2.1 | 121 | 53.1% | -12.0% (worst day -4.0%, 18 cap closes) |
| 5000 | 0.03 | 20x | -99.9% | -12.3% | -23.7% | 2.1 | 32 | 53.1% | -11.8% (worst day -5.2%, 7 cap closes) |
| 5000 | 0.05 | 5x | -99.9% | -16.7% | -27.0% | 1.7 | 290 | 90.5% | -7.7% (worst day -4.7%, 44 cap closes) |
| 5000 | 0.05 | 9x | -99.9% | -16.7% | -27.9% | 1.7 | 115 | 90.5% | -13.5% (worst day -6.7%, 24 cap closes) |
| 5000 | 0.05 | 20x | -99.9% | -16.3% | -28.0% | 1.7 | 27 | 90.5% | -13.9% (worst day -8.5%, 10 cap closes) |

### C4. Resolution check: the same configs on the last 3 days, 5m candles (κ = 0.71) / 1m candles (κ = 0.54), equity 500 SOL

| population | configs | 3-day pool P&L, median (5m / 1m) | worst (5m / 1m) | liquidations / closes (5m / 1m) | Settling events (5m / 1m) |
| --- | --- | --- | --- | --- | --- |
| momentum | 6 | 98.2% / 112.1% | 52.9% / 67.7% | 36.1% / 36.1% | 12 / 13 |
| contrarian | 6 | 41.0% / 26.8% | -6.1% / -13.7% | 34.2% / 33.1% | 12 / 13 |
| random | 6 | 12.0% / 14.2% | 5.4% / 7.5% | 14.4% / 15.0% | 12 / 13 |
| stress: winning side | 2 | -54.2% / -49.0% | -77.5% / -78.2% | 20.0% / 19.5% | 12 / 13 |

Accounting check over 1158 runs: max |pool + traders + treasury + keeper rewards| = 1.51e-10 SOL; liquidations where @thyris/core equity() did not confirm liquidatable at the fill: 0.

**Reading.**
- **Against traders at L_max the pool wins in almost every run (3% of contrarian runs lose), mostly through the liquidation remainder.** A liquidated position still holds about mmr·N = ½ of its initial collateral, and the pool keeps it. With mmr = 0.5/L_max, 16–30% of L_max positions end in liquidation. Fees to the pool (70% of 0.09% per round trip) are a small part of the result. This is the protocol's main edge, and it depends on traders running L_max positions into liquidation. Real users may not.
- **Against 2x traders the pool is close to a coin flip with a fat left tail.** At equity 500, up to 49% of runs lose (contrarian 49%, momentum 17%, random 0%). The three worst runs are momentum traders who hold 2x through multi-x pumps for up to 24 h with no stops (−56% to −64%). Next come contrarian traders with tight stops (TP 10% / SL 5%), who beat the pool by more than the 130 SOL of fees they pay. Fees do not cover a population with any directional edge.
- **The fill price in C is generous to contrarians.** C fills entries at the candle close. After a fast move the real TWAP lags spot, so a contrarian filled at the TWAP (or at the worse of spot and TWAP) gets a worse entry than C gives them. For momentum entries under worse-of fills, C's close-price entry is exact. With plain TWAP fills, momentum traders would also collect the A4 edge, which C leaves out.
- **The stress runs are bounds, and they are bad.** Suppose every flat market is immediately filled to its cap on the side that wins. At equity 500, the faster configurations halve the pool in 1–2 days, and the slowest (24 h holds, winning side only) in 15 days. At equity 5000 it takes 2–29 days. Locked OI peaks at the 30% MAX_NET_EXPOSURE cap (150 SOL at equity 500), so that cap sets how fast the pool drains. The pools that cost the most are the established deep pools with long trends (`Ho1a…`, `Fe7b…`, `B4Wm…`, `HAUV…`). Per-side caps hardly matter at equity 500, because the pool cap (5% × 500 = 25 SOL) binds for any market above about 830 SOL.
- **C3.** Lowering OI_DEPTH_FRAC helps the stress results only at equity 5000, where the depth cap binds: under perfect foresight, days to −50% rise from 2.1 at 3% to 5.1 at 1%, and the worst day improves from −24% to −16%. MAX_PROFIT_MULT barely moves the stress runs, which exit at horizons and do not hold for multi-x moves. It does move the tail that matters for real flow: in the worst momentum-2x configuration, the 30-day loss is −39% at 5×, −64% at 9× and −90% at 20× (equity 500, OI_DEPTH_FRAC 3%). At OI_DEPTH_FRAC 1% it is −14% / −21% / −26%.
- **C4.** On the same 3 days, 5m candles with κ give the same sign and similar size as 1m candles. 5m flatters the pool against contrarian traders by about 14 points, understates it against momentum traders by about 14 points, and is within 2 points for random traders and for the stress run.
- **Bad debt in C** uses a 10-slot keeper. At equity 500 it is a median of at most 2.3 SOL per 30-day run (max 11 SOL), small next to the liquidation remainder. D3 shows where it comes from.

## D. Rugs and liquidation gaps

**Method.** Settling counts on 5m candles over 30 days use spot extremes (low vs the previous candle's high), which is an upper bound. On 1m candles over 3 days they use a slot-level 30 s TWAP compared with its own 5-minute maximum, as the program would. Episodes count only after the pool was first listable, while Q_real at the 5-min peak is ≥ 60 SOL, and at most one per hour. Payoffs use `@thyris/core` open/close; longs whose liquidation price is above the settlement TWAP get nothing. Liquidation gaps: every 5 minutes on the 1m data a position is opened at the tier's L_max on each side and followed on the slot-level TWAP for up to 6 h. When the TWAP crosses the core liquidation price, the keeper fills K slots later. Bad debt means the position's value c + PnL is negative at the fill.

### D1. Settling triggers per listed pool-month (listed = was ≥120 SOL Q_real ≥30 min after migration; counted while Q_real at the 5-min peak ≥ 60)

| method | listed pool-months | events | events per pool-month | note |
| --- | --- | --- | --- | --- |
| 5m candles, 30 d, spot extremes (upper bound) | 20.40 | 19 | 0.93 | 15 pools; 0 by depth only |
| 1m candles, 3 d, spot extremes | 3.87 | 17 | 4.39 |  |
| 1m candles, 3 d, 30 s TWAP, jump path | 3.87 | 16 | 4.13 |  |
| 1m candles, 3 d, 30 s TWAP, smooth path | 3.87 | 15 | 3.87 |  |
| slow collapse: −70% within 1 h, no 5-min trigger (5m, 30 d) | 20.40 | 34 | 1.67 | no Settling; longs are liquidated on the way down |

### D2. Settlement price and payoffs (1m TWAP events, jump path; n = 16)

Settlement TWAP / 5-min TWAP peak: median 0.239 (range 0.223–0.296); TWAP 5 min later / peak: median 0.056. Return on collateral (payout/c₀ − 1), median (min … max) over events; −100% = liquidated before settlement.

| leverage | long opened at the 5-min peak | short opened at the 5-min peak | long opened 1 h before | short opened 1 h before |
| --- | --- | --- | --- | --- |
| 1x | -76% (-78% … -70%) | 76% (70% … 78%) | -75% (-81% … 21%) | 75% (-21% … 81%) |
| 3x | -100% (-100% … -100%) | 228% (211% … 233%) | -100% (-100% … 63%) | 226% (-100% … 242%) |
| 5x | -100% (-100% … -100%) | 380% (351% … 388%) | -100% (-100% … 105%) | 376% (-100% … 403%) |
| 10x | -100% (-100% … -100%) | 759% (702% … 776%) | -100% (-100% … 208%) | 752% (-100% … 805%) |

### D2b. What the pool pays at a Settling event if the short side was full (OI cap, tier L_max, entry at the 5-min peak)

| pool equity | events | median payout to shorts (SOL) | max (SOL) | median as % of pool | expected per listed market-month (SOL), at the 5m-30d / 1m-TWAP-3d event rate |
| --- | --- | --- | --- | --- | --- |
| 500 | 16 | 9.26 | 19.42 | 1.85% | 11.0 / 48.6 |
| 5000 | 16 | 9.26 | 194.10 | 0.19% | 63.1 / 279.7 |

### D3. Liquidations that gap past zero equity (bad debt), by tier and keeper latency K (positions at the tier's L_max opened every 5 min, 6 h horizon)

Each cell: share of liquidations with value < 0, jump path / smooth path. Liquidation and fill both at the 30 s TWAP.

| tier (Q_real) | side | starts | liquidated within 6 h | K=2 (0.4 s) | K=10 (2.1 s) | K=47 (10 s) | K=140 (30 s) | K=1400 (300 s) | distinct liquidation events / with bad debt at K=2,10,47,140,1400 (jump) | median shortfall / collateral, K=10 / K=1400 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3x (120–400) | long | 5664 | 49.8% | 0.0% / 0.0% | 0.0% / 0.0% | 8.0% / 5.6% | 11.4% / 11.2% | 17.0% / 17.3% | 546 / 0, 0, 18, 36, 55 | – / 41% |
| 3x (120–400) | short | 5664 | 59.4% | 0.0% / 0.0% | 0.0% / 0.0% | 4.0% / 0.0% | 6.8% / 7.0% | 9.4% / 9.6% | 789 / 0, 0, 12, 39, 95 | – / 29% |
| 5x (400–1500) | long | 10265 | 41.4% | 0.0% / 0.0% | 0.0% / 0.0% | 1.5% / 0.6% | 2.7% / 3.9% | 5.9% / 6.3% | 973 / 0, 1, 14, 36, 61 | 0% / 26% |
| 5x (400–1500) | short | 10265 | 55.3% | 0.0% / 0.0% | 0.0% / 0.0% | 0.5% / 0.2% | 3.0% / 2.4% | 7.5% / 7.6% | 1468 / 0, 0, 13, 46, 101 | – / 36% |
| 10x (≥1500) | long | 17149 | 19.2% | 0.0% / 0.0% | 12.7% / 3.6% | 14.2% / 13.9% | 14.7% / 16.2% | 14.1% / 14.0% | 404 / 0, 8, 10, 16, 14 | 29% / 887% |
| 10x (≥1500) | short | 17149 | 43.7% | 0.0% / 0.0% | 0.0% / 0.0% | 1.1% / 0.0% | 3.4% / 2.4% | 5.2% / 5.2% | 3019 / 0, 0, 2, 12, 26 | – / 78% |

**Reading.**
- **Settling frequency.** On the 30-day sample, a listed market triggers Settling about 0.9 times per pool-month. The 1m-TWAP count over the last 3 days is higher (about 4) because the collapsing group was chosen from today's trending list. Survivorship pushes the 30-day number down: pools that rugged 5–30 days ago and went quiet are not in the sample. Read the true rate as "between 1 and 4 per listed pool-month, uncertain". The TWAP-based and spot-based 1m counts are close, so the 70%-in-5-minutes trigger is robust to the path model. Nearly twice as many collapses are slow (34 events, 1.7 per pool-month: −70% within an hour, never 70% within 5 minutes). Those never trigger Settling, and their longs are liquidated on the way down.
- **The depth trigger never fires first.** Under constant product, a 60% drop in Q_real needs a price drop of ≥ 71%, so the "Q_real −60%" trigger always comes after the "price −70%" trigger (0 depth-only events). It only matters for events outside the model, such as an upgrade or bad pool data.
- **Settlement price.** The 30 s TWAP at the trigger is about 0.24 × the 5-minute peak, while the TWAP 5 minutes later is near 0.06×. Settling at the trigger therefore gives longs back some value at 1x (−76% at the peak, versus about −94% five minutes later). At ≥ 3x they are wiped anyway.
- **Payout to shorts.** At 10x, a short opened at the peak gains +759%, just under the 9× cap. At 5× it would be capped at +400%. 3x and 5x shorts would be unaffected.
- **Insider risk (D2b).** A deployer can short to the side cap and then rug. With a full short side at L_max, the pool pays a median of 9.3 SOL per event at equity 500, and up to about 19 SOL at equity 500 or about 194 SOL at equity 5000 on the deepest pools. Times the event rate, that is 11–49 SOL per listed market-month at equity 500. Neither the OI caps nor the profit cap make this trade unprofitable. Only a smaller short cap or a Settling rule for fresh shorts can. This is a design question, not a parameter (E).
- **Bad debt (D3).** With a 2-slot keeper, no tier gaps past zero. At 10 slots only the 10x tier does, and only for longs: 13% (jump path) / 4% (smooth path) of 10x long liquidations. They come from large single swaps (rugs) that move the TWAP by |jump|/140 per slot, so 10 slots is enough to cross the 5% band between maintenance and zero. At 3x and 5x, bad debt first appears with a 10 s (47-slot) keeper, at 0–8% of liquidations. A 5-minute keeper outage produces bad debt in 5–17% of liquidations at every tier.

## E. Recommendations

| parameter | default | recommended | confidence |
|---|---|---|---|
| `TWAP_WINDOW_SLOTS` | 140 | 140 | high |
| `MAX_DEV` | 3% | 3%, with worse-of(spot, TWAP) fills on opens and voluntary closes | high on the fill rule; medium on 3% |
| tiers (`LIST_MIN` / `TIER_5X` / `TIER_10X`) | 120 / 400 / 1500 | 120 / 400 / 1500; 10x only with ≤ 2-slot keepers, else cap at 5x until keepers are measured | medium |
| `OI_DEPTH_FRAC` | 3% | fee-aware: min(OI_DEPTH_FRAC, 0.25 × f_pumpswap) × Q_real per side; flat fallback ≤ 0.5% with the residual risk accepted | high that 3% is unsafe; medium on the multiplier |
| `MAX_PROFIT_MULT` | 9 | 5 | medium |

**`TWAP_WINDOW_SLOTS = 140`.**
- At 140 slots, opens are blocked 1.3% / 2.1% of listable time, and almost every block clears within the 30 s TTL.
- A2: longer windows block and expire more. A3/A4: they lag more, and a longer lag gives more stale-TWAP edge.
- B3: they do not raise the cost of manipulation, because holding is cheap.
- 70 slots would block less. It would also make the TWAP follow single-swap wicks twice as fast, for liquidations and Settling, and it buys nothing against manipulation.

**`MAX_DEV = 3%` plus worse-of fills.**
- MAX_DEV's job is to stop opens into a TWAP that has not caught up. Section A4 shows that at 3% this protection is incomplete when fills use the TWAP.
- Fill rule: opens and voluntary closes fill at the worse of spot and TWAP for the trader. Liquidations, TP/SL triggers and Settling stay on the TWAP. With that rule, 3% is fine.
- If fills must stay at the TWAP, use MAX_DEV ≤ 1% and charge the remaining edge (about 0.3–0.4% at 0.5–1% deviation) through a higher open fee. This blocks 2.6% / 3.6% of the time at 2%, and more at 1%.

**Tiers 120 / 400 / 1500.**
- No tier shows bad debt with a fast keeper. Blocking at 120–400 (4.9% / 7.0%) is tolerable. For attackers other than the coin creator, thin pools are the most expensive to manipulate relative to their depth, because the fee is 100–125 bps.
- What the 10x tier needs is keeper speed. Bad debt appears at 10 slots for 10x longs and at 47 slots for the other tiers.
- Raising the 10x threshold does not fix this. The gaps come from single large dumps that move the TWAP faster than the keeper reacts, and those happen in deep pools too: `BUg1…`, `4hjo…`, `AU5G…` and `SHB3…` each fell from well above 1500 SOL by 98–100% (5m closes). A faster keeper does fix it.

**`OI_DEPTH_FRAC`.**
- 3% is not supported: the push-and-hold attack pays at every tier at the default (B1).
- The quantity that decides safety is OI / (f·Q_eff), where f is the PumpSwap fee, which falls from 125 to 30 bps as market cap grows. A flat fraction is either too loose for deep pools or too tight for thin ones.
- Recommended: per-side depth cap = min(OI_DEPTH_FRAC, 0.25 × f) × Q_real. Q_real is the `depthSafe` the core already uses, and it is slightly conservative, since the attack cost scales with Q_eff. f is read from the live FeeConfig tier for the pool's market cap (the same tier PumpSwap charges). Because f ≤ 125 bps, the fee term always binds below 0.32%, so OI_DEPTH_FRAC only acts as a backstop. The cap comes to about:
  - 0.3% at 120 bps;
  - 0.25% at 100 bps;
  - 0.075% at 30 bps.
- That is at least a 2× margin against the two-legged attack (B2, last column) and 4× or more against the one-sided attack.
- It does not cover a coin creator. The creator gets the creator share back, so their cost is 25 bps at every tier above 420 SOL market cap. A cap that is safe against creators too would be 0.25 × 25 bps ≈ 0.06% of Q_real everywhere, which leaves no usable product. Creator-run manipulation is therefore a residual risk, like the creator's short-before-rug (D2b). It is bounded only by the absolute caps.
- Cost: deep-pool markets become small. A pool at 5000 SOL gets about 3.8 SOL of OI per side. The pool's fee and liquidation income in C scale down with it.
- If that is unacceptable, the alternative is to accept the attack as a bounded, monitored loss:
  - flat ≤ 0.5%;
  - OI_POOL_FRAC × equity small enough that d × side cap per round is tolerable;
  - alerting on repeated push/close patterns.

  This is a business decision. The data does not make it safe.
- Next study: the one number that could relax this is the counter-flow a pure push attracts within 30 s. Candles cannot measure it. Swap-level pool events (large single buys and the net selling that follows) can.
- The comment on `oiSideCap` in `packages/core/src/limits.ts` describes the depth cap as `OI_DEPTH_FRAC * Q_eff`, while the brief defines depth as Q_real. The function itself takes a `depthSafe` argument, and the backtest passed Q_real. The two differ by the boost (≤ 17.6 SOL, so ≤ 15% at 120 SOL).

**`MAX_PROFIT_MULT = 5`.**
- In ordinary flow the cap binds in ≤ 0.13% of closes at 9×.
- It does bind in the runs that hurt: pump-riding 2x traders (C3: −64% → −39% at equity 500) and 10x shorts at a rug (+759% → +400%).
- 5× still pays a 10x trader for a +50% move and a 3x trader for +167%.
- If the product needs 9×, keep it and lower OI_DEPTH_FRAC instead; C3 shows 1% at 9× does at least as well as 3% at 5×.

**Not parameters, but flagged by the data:**
1. **Pool income depends on liquidations.** With rarely-liquidated (2x) traders, fees of 0.063% of notional per round trip to the pool do not cover even a weak directional edge. Consider a higher fee for low leverage, or a borrow rate that charges for the time OI is held.
2. **Insider short-before-rug.** Settling pays shorts the full drop up to the cap. Options:
   - a lower short-side cap than long-side cap;
   - Settling shorts opened within the last N minutes at their entry price;
   - a short open delay in fresh markets.
3. **MAX_NET_EXPOSURE (30%)** sets how fast informed flow drains the pool (C stress). Lowering it slows the drain proportionally, at the cost of capacity.
4. **The depth Settling trigger is redundant** under constant product (D). Keep it as a guard against events outside the model, not as a risk control.

---

## Data and limitations

**Sources.**
- Candidates: GeckoTerminal `dexes/pumpswap/pools` (volume and tx-count sorts, 14 pages), `trending_pools` (24 h and 6 h, 6 pages), and DexPaprika keyless `pools/search?dex_name=PumpSwap` sorted by liquidity, volume and tx count (first page only). All 373 candidates were checked on mainnet with read-only `getMultipleAccounts` on the public RPC:
  - owner `pAMM…`, Pool discriminator, `quote_mint = WSOL`, not mayhem;
  - canonical: `index = 0`, `creator = PDA(["pool-authority", base_mint], 6EF8…)`, and the pool address equals the re-derived canonical PDA.
- 165 passed. 206 were rejected because their on-chain quote is not WSOL (GeckoTerminal normalises reversed and wash-traded pools to "TOKEN / SOL"); 2 were non-canonical.
- Reserves were read in one slot: base vault, quote vault, `virtual_quote_reserves` (i128), `protocol_fees`, `creator_fees`. From these, `Q_eff = vault + vqr` and `Q_real = vault − fees` (docs/phase0/pumpswap.md §4).
- PumpSwap fee tiers were decoded from the live FeeConfig `5PHi…`: 25 tiers, 125 bps below 420 SOL market cap down to 30 bps at ≥ 98,240 SOL.
- Candles: GeckoTerminal `ohlcv/minute` with `currency=token`. Prices are SOL per token; volume is in SOL, which was checked against 24 h USD volume at SOL ≈ $60. The last 1m close matches the on-chain `Q_eff/B` price within a few percent for most pools (table below).

**Sample.** 61 pools: 21 established, 30 young and 10 collapsing (3 of them controls). See "Pools in the sample" below. The groups were:
- established: ≥ 7 days old, Q_real ≥ 120 SOL;
- young: 1 h–7 days old, Q_real ≥ 120 SOL;
- collapsing: trending today but now thin or down ≥ 50% in 24 h, ranked by implied Q_real 24 h earlier, plus 3 never-listable post-migration dumps as controls.

**Survivorship bias.** Every pool was found through today's lists, so all tokens were alive or trading today.
- Tokens that rugged 5–30 days ago and stopped trading are missing. This biases the 30-day 5m sample toward survivors: fewer rugs, and more of the persistent trends that make momentum traders win.
- The collapsing group and the young pools that dumped today only partly correct for this, and they over-sample *today's* collapses.
- Rug frequencies in D are therefore uncertain in both directions. We could not find dead pools from 1–4 weeks ago through any free endpoint (GeckoTerminal `new_pools` only reaches back hours). A full census would need `getProgramAccounts` plus per-pool history, which the public RPC and the free APIs do not allow at this scale.

**Candle resolution.**
- 1m candles bound intra-minute behaviour only roughly. Section A brackets the unknown path with a smooth path (optimistic) and a jump path (each extreme is one swap, pessimistic), and also gives the hard bound (two-candle range > 3%).
- In C, 5m candles were used with the TWAP wick factor κ calibrated on 1m data. Spot extremes overstate where the 30 s TWAP goes; κ = 1 is shown as a sensitivity.
- Real swaps arrive many times per minute. The jump model is the right worst case for a single large swap (a rug sell or a manipulation buy); the smooth model is closer for organic flow.

**Constant-product depth.**
- Canonical pools cannot add or remove LP after boost (`BoostPoolLiquidityUnsupported`), and older canonical pools have burned LP. Depth is therefore reconstructed from price as `Q_eff(t) = Q_eff_now·√(p(t)/p_now)` and `Q_real(t) = Q_eff(t) − boost` (boost = vqr + waiting fees ≈ 17.58 SOL on boosted pools, 0 on pre-boost pools).
- This is a slight refinement of `Q_real_now·√(p/p_now)`; the two differ only by `boost·(1 − √(p/p_now))`.
- Ignored: LP-fee growth of k (≤ a few % over 30 days on the busiest pools), boost buy-and-burn timing in a pool's first minutes, and fee sweeps.
- Consequence: the "Q_real −60% in 5 min" Settling trigger can never fire before the "price −70%" trigger, because under constant product a 60% depth drop needs a price drop of ≥ 71%. It only matters for events outside the model, such as a program upgrade or invalid pool data.

**What the backtest does not model.**
- Order flow of real Thyris users.
- Cross-venue arbitrage for tokens that also trade outside PumpSwap. This raises manipulation cost, and we cannot see it in pool-level candles.
- Keeper outages beyond the latencies tested.
- Solana congestion.
- The `MAX_NET_EXPOSURE` interaction with markets outside the sample.
- Borrow-fee feedback on trader behaviour.

**Rerun.**
```
pnpm --dir tools/backtest exec tsx src/fetch.ts      # resume-safe; data/ is gitignored
pnpm --dir tools/backtest exec tsx src/run.ts        # writes data/results.md and data/results.json
```
`src/fetch.ts` handles discovery, verification and candles. `src/run.ts` runs A–D: `analysisA.ts`, `analysisB.ts`, `analysisC.ts` + `sim.ts`, and `analysisD.ts`. Helpers are in `src/lib/` (`data.ts` loader and depth, `path.ts` slot paths, `solana.ts` PDA/RPC, `gt.ts` throttled client). All position, fee, limit, liquidation and borrow math is `@thyris/core`.

**Fetch status.** Not complete. 61 of the 66 selected pools were fetched before the candle fetch reached its time-budget deadline. Calls were spaced 7.6–15 s apart, with backoff on 429. The 5 pools that were not fetched are all established pools created between April and September 2025, with Q_real of 1,393–13,625 SOL today (`5wNu…`, `4w2c…`, `8yzZ…`, `HH4D…`, `DMAF…`). As a result, the ≥ 1500 tier's 30-day history leans more on young pools than planned. Every fetched pool has its full window (or its full history, if younger); no pool is partial.

### Pools in the sample

61 pools loaded (5 not fetched). 5m coverage 632.9 pool-days, 1m coverage 126.2 pool-days.

| pool | group | Q_real now (SOL) | tier now | 5m days | 5m buckets with trades | Q_real range over window (constant product) | max drawdown in window (5m closes) | last 1m close vs on-chain price |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `BX46…` | young | 22585 | ≥1500 (10x) | 4.4 | 91% | 13654–22608 | 1% | 0.20% |
| `6uMu…` | young | 13254 | ≥1500 (10x) | 0.4 | 14% | 12147–13271 | 1% | 0.25% |
| `GrgD…` | young | 12806 | ≥1500 (10x) | 1.1 | 72% | 8090–12823 | 0% | 0.26% |
| `HMzv…` | established | 10102 | ≥1500 (10x) | 30.0 | 100% | 8210–11659 | 50% | -0.32% |
| `gsJS…` | young | 9056 | ≥1500 (10x) | 2.5 | 83% | 6870–9065 | 1% | 0.20% |
| `7ieW…` | young | 8011 | ≥1500 (10x) | 2.8 | 88% | 5027–8019 | 1% | 0.20% |
| `FhDH…` | young | 7299 | ≥1500 (10x) | 0.8 | 57% | 6012–7307 | 1% | 0.22% |
| `8byX…` | young | 6043 | ≥1500 (10x) | 2.6 | 82% | 5034–6049 | 1% | 0.20% |
| `3kLC…` | young | 5674 | ≥1500 (10x) | 5.6 | 95% | 5034–5678 | 1% | -0.30% |
| `FnzK…` | established | 5396 | ≥1500 (10x) | 30.0 | 99% | 4957–9596 | 73% | 0.20% |
| `5aRi…` | young | 4448 | ≥1500 (10x) | 2.6 | 90% | 3051–4454 | 2% | 0.21% |
| `Fe7b…` | established | 3886 | ≥1500 (10x) | 30.0 | 99% | 1381–4914 | 60% | -0.48% |
| `FFcY…` | established | 3334 | ≥1500 (10x) | 30.0 | 76% | 2715–4713 | 55% | -0.07% |
| `2T1X…` | young | 3209 | ≥1500 (10x) | 2.2 | 84% | 2023–3213 | 0% | 0.21% |
| `F6Sd…` | young | 3121 | ≥1500 (10x) | 1.6 | 82% | 2601–3119 | 1% | -0.30% |
| `F5iK…` | young | 2572 | ≥1500 (10x) | 1.7 | 88% | 2211–2574 | 1% | -0.29% |
| `GYwa…` | established | 2265 | ≥1500 (10x) | 30.0 | 55% | 1303–2452 | 36% | -0.55% |
| `BUg1…` | young | 2174 | ≥1500 (10x) | 1.6 | 79% | 1378–9993 | 98% | 0.22% |
| `HAUV…` | established | 1987 | ≥1500 (10x) | 30.0 | 97% | 712–2449 | 87% | 0.36% |
| `3KFC…` | established | 1864 | ≥1500 (10x) | 30.0 | 84% | 1533–2408 | 59% | -0.55% |
| `xs4L…` | established | 1798 | ≥1500 (10x) | 30.0 | 99% | 1523–1844 | 27% | 0.20% |
| `Ho1a…` | established | 1675 | ≥1500 (10x) | 30.0 | 100% | 478–4300 | 86% | -1.50% |
| `2DVb…` | established | 1559 | ≥1500 (10x) | 30.0 | 68% | 1314–1959 | 55% | 0.20% |
| `6e3j…` | established | 1461 | 400–1500 (5x) | 30.0 | 74% | 1275–1903 | 55% | -0.04% |
| `4hjo…` | young | 1446 | 400–1500 (5x) | 1.6 | 79% | 804–10171 | 99% | 0.23% |
| `8jUr…` | young | 1382 | 400–1500 (5x) | 1.4 | 83% | 926–1380 | 1% | -0.26% |
| `3dcw…` | established | 1296 | 400–1500 (5x) | 30.0 | 70% | 1088–1824 | 64% | -0.95% |
| `4R8C…` | established | 1162 | 400–1500 (5x) | 30.0 | 80% | 1051–1897 | 69% | -0.85% |
| `3qCi…` | established | 1006 | 400–1500 (5x) | 26.1 | 72% | 31–1271 | 76% | 0.03% |
| `AU5G…` | young | 962 | 400–1500 (5x) | 0.9 | 57% | 832–8853 | 99% | 0.25% |
| `B4Wm…` | established | 926 | 400–1500 (5x) | 30.0 | 99% | 620–1505 | 82% | -0.94% |
| `cb4G…` | established | 845 | 400–1500 (5x) | 30.0 | 65% | 203–1345 | 76% | -0.96% |
| `BW6Q…` | young | 813 | 400–1500 (5x) | 2.6 | 100% | 340–1207 | 70% | -0.28% |
| `8ewu…` | established | 588 | 400–1500 (5x) | 30.0 | 87% | 514–941 | 69% | 0.09% |
| `3QEj…` | young | 586 | 400–1500 (5x) | 0.8 | 100% | 271–1255 | 79% | -1.13% |
| `DjbL…` | established | 521 | 400–1500 (5x) | 16.8 | 100% | 240–1877 | 95% | -0.35% |
| `5fQa…` | young | 413 | 400–1500 (5x) | 0.6 | 100% | 375–703 | 70% | 0.52% |
| `44L4…` | young | 406 | 400–1500 (5x) | 0.2 | 100% | 106–455 | 53% | -2.11% |
| `8ymF…` | established | 346 | 120–400 (3x) | 12.1 | 98% | 83–470 | 91% | 0.00% |
| `FnHW…` | established | 300 | 120–400 (3x) | 12.8 | 99% | 74–1071 | 96% | 0.20% |
| `8J8P…` | young | 289 | 120–400 (3x) | 2.2 | 100% | 194–417 | 76% | 0.15% |
| `6QBZ…` | young | 278 | 120–400 (3x) | 2.5 | 100% | 64–757 | 87% | -1.05% |
| `DNbi…` | young | 267 | 120–400 (3x) | 5.1 | 97% | 82–297 | 45% | -0.99% |
| `7X13…` | young | 243 | 120–400 (3x) | 5.5 | 89% | 45–336 | 93% | 0.20% |
| `HDdR…` | young | 241 | 120–400 (3x) | 1.7 | 100% | 104–857 | 92% | -1.29% |
| `5GgU…` | young | 211 | 120–400 (3x) | 0.6 | 100% | 49–223 | 91% | 3.12% |
| `5paZ…` | established | 167 | 120–400 (3x) | 13.3 | 8% | 11–253 | 66% | 0.21% |
| `BKwC…` | young | 166 | 120–400 (3x) | 1.0 | 100% | 131–259 | 71% | -34.19% |
| `2kL8…` | young | 163 | 120–400 (3x) | 2.0 | 93% | 50–316 | 71% | 2.34% |
| `8S87…` | young | 157 | 120–400 (3x) | 0.5 | 100% | 155–637 | 93% | -2.26% |
| `Anrs…` | young | 129 | 120–400 (3x) | 1.0 | 100% | 61–344 | 86% | 0.20% |
| `GmQM…` | collapsing | 89 | 60–120 (RO) | 0.5 | 100% | 71–283 | 91% | 0.21% |
| `4p7B…` | collapsing | 67 | 60–120 (RO) | 1.6 | 100% | 67–1213 | 100% | 0.08% |
| `4Ugz…` | collapsing | 53 | <60 | 0.8 | 100% | 42–314 | 97% | -5.74% |
| `2RSf…` | collapsing | 11 | <60 | 1.6 | 70% | 4–690 | 100% | -1.25% |
| `SHB3…` | collapsing | 7 | <60 | 2.8 | 78% | 4–33360 | 100% | -3.94% |
| `hSYP…` | collapsing | 5 | <60 | 0.9 | 95% | 4–408 | 100% | -1.25% |
| `DgtF…` | collapsing | 2 | <60 | 0.8 | 13% | 2–340 | 100% | -1.25% |
| `2hEL…` | collapsing | 2 | <60 | 1.0 | 34% | 2–390 | 100% | -1.25% |
| `BBFq…` | collapsing | 1 | <60 | 1.6 | 45% | 1–2849 | 100% | -0.05% |
| `CEir…` | collapsing | 1 | <60 | 0.5 | 15% | 1–170 | 99% | -0.03% |

"Last 1m close vs on-chain price" compares the last 1m close with the reserve price read at the snapshot. A gap of more than a few percent means the pool traded inside the snapshot minute after the read. `BKwC…` is the extreme case: it dumped 35% in the seconds after the read. Depth is anchored to the on-chain price, which comes from the same slot as the reserves, so these gaps do not distort the depth reconstruction.

Many young pools went from the migration price (about 4×10⁻⁷ SOL per token) to several thousand SOL of Q_eff within their first hour. Under constant product that takes thousands of SOL of net buying. It looks implausible, but the survivors' reserves today confirm it on chain: `BX46…` holds 22.6k SOL, `6uMu…` 13.3k and `GrgD…` 12.8k, all a few days old. `SHB3…` did the same (an implied Q_real peak of 33k SOL) and then collapsed to 7 SOL. Because of the 30-minute listing delay, none of these first-hour moves enter A–D directly. "Max drawdown" is measured on 5m closes, because the first candle's low is the migration price.
