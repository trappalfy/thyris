//! Thyris perps math in integers. Mirrors `packages/core` (TypeScript) one to one;
//! parity is proven by the shared vectors in `packages/core/vectors/*.json`.
//!
//! Units: SOL amounts in lamports (u64), token sizes in raw base units (u64),
//! prices in lamports per raw unit scaled by 1e18 (u128), fractions scaled by 1e9.
//! Rounding is explicit and always in favour of the pool. No floats.
#![cfg_attr(not(test), no_std)]

pub const E9: u128 = 1_000_000_000;
pub const X18: u128 = 1_000_000_000_000_000_000;
pub const SECONDS_PER_HOUR: u128 = 3600;
pub const PRICE_BUFFER_LEN: usize = 256;
pub const HISTORY_LEN: usize = 16;
pub const HISTORY_SPACING_SLOTS: u64 = 280;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MathError {
    Overflow,
    DivByZero,
    Negative,
}

pub type R<T> = Result<T, MathError>;

#[inline]
pub fn mul_div_floor(a: u128, b: u128, d: u128) -> R<u128> {
    if d == 0 {
        return Err(MathError::DivByZero);
    }
    a.checked_mul(b).map(|p| p / d).ok_or(MathError::Overflow)
}

#[inline]
pub fn mul_div_ceil(a: u128, b: u128, d: u128) -> R<u128> {
    if d == 0 {
        return Err(MathError::DivByZero);
    }
    let p = a.checked_mul(b).ok_or(MathError::Overflow)?;
    Ok(p / d + if p % d != 0 { 1 } else { 0 })
}

/// floor division toward -inf, positive denominator
#[inline]
pub fn div_floor_signed(n: i128, d: i128) -> R<i128> {
    if d <= 0 {
        return Err(MathError::DivByZero);
    }
    let q = n / d;
    Ok(if n % d != 0 && n < 0 { q - 1 } else { q })
}

#[inline]
fn to_i128(v: u128) -> R<i128> {
    i128::try_from(v).map_err(|_| MathError::Overflow)
}

/// Protocol parameters in on-chain integer form. Field order and meaning match `ProtocolParams` in TS.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(test, derive(Default))]
pub struct Params {
    pub fee_bps_x10: u64,
    pub impact_k_e9: u64,
    pub impact_max_e9: u64,
    pub borrow_base_h_e9: u64,
    pub borrow_slope_h_e9: u64,
    pub fee_to_pool_e9: u64,
    pub twap_window_slots: u64,
    pub max_dev_e9: u64,
    pub stale_slots: u64,
    pub min_delay_slots: u64,
    pub request_ttl_slots: u64,
    pub list_min_quote_lamports: u64,
    pub tier_5x_quote_lamports: u64,
    pub tier_10x_quote_lamports: u64,
    pub reduce_only_quote_lamports: u64,
    pub settle_price_drop_e9: u64,
    pub settle_liq_drop_e9: u64,
    pub settle_window_slots: u64,
    pub reduce_only_stale_slots: u64,
    pub oi_depth_frac_e9: u64,
    pub oi_pool_frac_e9: u64,
    pub max_net_exposure_e9: u64,
    pub max_profit_mult: u64,
    pub liq_reward_e9: u64,
    pub min_collateral_lamports: u64,
    pub max_collateral_lamports: u64,
    /// Most markets that may carry open interest at once (see `MAX_ACTIVE_OI_MARKETS_LIMIT`).
    pub max_active_oi_markets: u64,
}

const SOL: u64 = 1_000_000_000;

/// Upper bound for `max_active_oi_markets`. lp_deposit / lp_withdraw take a (market, price_buffer) pair
/// per market with open interest and must fit one legacy transaction without a lookup table (1,232 B):
///   signature count 1 + signature 64 + header 3 + key count 1 + blockhash 32 + ix count 1      = 102 B
///   keys: lp, config, pool, lp_mint, lp_token, token, system, thyris-perps, ComputeBudget,
///         associated token program: 10 x 32                                                  = 320 B
///   SetComputeUnitLimit 8 + SetComputeUnitPrice 12 + ATA create_idempotent 10
///   + LP instruction 26 (program 1, account count 1, 7 indices, data length 1, data 16)          =  56 B
///   each active market: 2 keys (64 B) + 2 account indices (2 B)                                 =  66 B
///   478 + 66 n <= 1232: n <= 11 with the ATA instruction; n <= 12 when the LP token account exists
///   (436 + 66 n). The account limit (64) is not binding: 10 + 2 x 12 = 34 keys.
/// The default (10) leaves 94 B for a wallet-added instruction in the full deposit transaction.
pub const MAX_ACTIVE_OI_MARKETS_LIMIT: u64 = 12;

impl Params {
    pub const DEFAULT: Params = Params {
        fee_bps_x10: 45,
        impact_k_e9: 100_000_000,
        impact_max_e9: 3_000_000,
        borrow_base_h_e9: 20_000,
        borrow_slope_h_e9: 200_000,
        fee_to_pool_e9: 700_000_000,
        twap_window_slots: 140,
        max_dev_e9: 30_000_000,
        stale_slots: 47,
        min_delay_slots: 2,
        request_ttl_slots: 140,
        list_min_quote_lamports: 120 * SOL,
        tier_5x_quote_lamports: 400 * SOL,
        tier_10x_quote_lamports: 1_500 * SOL,
        reduce_only_quote_lamports: 60 * SOL,
        settle_price_drop_e9: 700_000_000,
        settle_liq_drop_e9: 600_000_000,
        settle_window_slots: 1400,
        reduce_only_stale_slots: 1400,
        oi_depth_frac_e9: 30_000_000,
        oi_pool_frac_e9: 50_000_000,
        max_net_exposure_e9: 300_000_000,
        max_profit_mult: 9,
        liq_reward_e9: 5_000_000,
        min_collateral_lamports: 50_000_000,
        max_collateral_lamports: 5 * SOL,
        max_active_oi_markets: 10,
    };

    /// Lowest accepted value per field. Mirrors `PARAM_BOUNDS` in packages/core (the ops tool checks
    /// the same table before it builds `init_config` / `update_params`).
    pub const MIN: Params = Params {
        fee_bps_x10: 0,
        impact_k_e9: 0,
        impact_max_e9: 0,
        borrow_base_h_e9: 0,
        borrow_slope_h_e9: 0,
        fee_to_pool_e9: 0,
        // a TWAP shorter than ~6 s is cheap to steer
        twap_window_slots: 30,
        max_dev_e9: 1_000_000,
        stale_slots: 1,
        min_delay_slots: 1,
        request_ttl_slots: 2,
        // 0 would let any pool list
        list_min_quote_lamports: 50 * SOL,
        tier_5x_quote_lamports: 50 * SOL,
        tier_10x_quote_lamports: 50 * SOL,
        reduce_only_quote_lamports: 10 * SOL,
        // Settling is irreversible: a small drop threshold would settle every market on the next status call
        settle_price_drop_e9: 500_000_000,
        settle_liq_drop_e9: 500_000_000,
        settle_window_slots: 280,
        reduce_only_stale_slots: 300,
        oi_depth_frac_e9: 0,
        oi_pool_frac_e9: 0,
        max_net_exposure_e9: 0,
        // lowering the multiple is retroactive (open positions hit the new cap at once): keep a floor
        max_profit_mult: 5,
        liq_reward_e9: 0,
        min_collateral_lamports: SOL / 100,
        max_collateral_lamports: SOL / 100,
        max_active_oi_markets: 1,
    };

    /// Highest accepted value per field.
    pub const MAX: Params = Params {
        fee_bps_x10: 1_000,
        impact_k_e9: 1_000_000_000,
        impact_max_e9: 50_000_000,
        // 0.05 %/h + 0.5 %/h at full utilisation: a 10x position needs about 9 h of borrow alone to liquidate
        borrow_base_h_e9: 500_000,
        borrow_slope_h_e9: 5_000_000,
        fee_to_pool_e9: 1_000_000_000,
        twap_window_slots: (PRICE_BUFFER_LEN - 1) as u64,
        max_dev_e9: 100_000_000,
        stale_slots: 300,
        min_delay_slots: 30,
        request_ttl_slots: 600,
        list_min_quote_lamports: 100_000 * SOL,
        tier_5x_quote_lamports: 1_000_000 * SOL,
        tier_10x_quote_lamports: 1_000_000 * SOL,
        reduce_only_quote_lamports: 100_000 * SOL,
        settle_price_drop_e9: 1_000_000_000,
        settle_liq_drop_e9: 1_000_000_000,
        // the history ring covers HISTORY_LEN x HISTORY_SPACING_SLOTS
        settle_window_slots: HISTORY_LEN as u64 * HISTORY_SPACING_SLOTS,
        reduce_only_stale_slots: 14_000,
        oi_depth_frac_e9: 100_000_000,
        oi_pool_frac_e9: 300_000_000,
        max_net_exposure_e9: 1_000_000_000,
        max_profit_mult: 20,
        liq_reward_e9: 20_000_000,
        min_collateral_lamports: 1_000 * SOL,
        max_collateral_lamports: 1_000 * SOL,
        max_active_oi_markets: MAX_ACTIVE_OI_MARKETS_LIMIT,
    };

    /// Fields in declaration order (for the bounds check).
    pub fn fields(&self) -> [u64; 27] {
        [
            self.fee_bps_x10,
            self.impact_k_e9,
            self.impact_max_e9,
            self.borrow_base_h_e9,
            self.borrow_slope_h_e9,
            self.fee_to_pool_e9,
            self.twap_window_slots,
            self.max_dev_e9,
            self.stale_slots,
            self.min_delay_slots,
            self.request_ttl_slots,
            self.list_min_quote_lamports,
            self.tier_5x_quote_lamports,
            self.tier_10x_quote_lamports,
            self.reduce_only_quote_lamports,
            self.settle_price_drop_e9,
            self.settle_liq_drop_e9,
            self.settle_window_slots,
            self.reduce_only_stale_slots,
            self.oi_depth_frac_e9,
            self.oi_pool_frac_e9,
            self.max_net_exposure_e9,
            self.max_profit_mult,
            self.liq_reward_e9,
            self.min_collateral_lamports,
            self.max_collateral_lamports,
            self.max_active_oi_markets,
        ]
    }

    /// Enforced by `init_config` / `update_params`: every field inside [MIN, MAX] plus the cross-field
    /// rules. Mirrors `validateParams` in TS.
    pub fn validate(&self) -> bool {
        let (v, lo, hi) = (self.fields(), Self::MIN.fields(), Self::MAX.fields());
        (0..v.len()).all(|i| v[i] >= lo[i] && v[i] <= hi[i])
            // the newest sample must lie inside the TWAP window
            && self.stale_slots < self.twap_window_slots
            && self.min_delay_slots < self.request_ttl_slots
            && self.list_min_quote_lamports <= self.tier_5x_quote_lamports
            && self.tier_5x_quote_lamports <= self.tier_10x_quote_lamports
            && self.reduce_only_quote_lamports <= self.list_min_quote_lamports
            && self.stale_slots <= self.reduce_only_stale_slots
            && self.min_collateral_lamports <= self.max_collateral_lamports
    }
}

// ------------------------------------------------------------------ price

/// Spot price X18 from effective quote reserves Q_eff (lamports, vault + virtual) and raw base reserves.
pub fn spot_price_x18(q_eff: u64, base: u64) -> R<u128> {
    if base == 0 {
        return Err(MathError::DivByZero);
    }
    mul_div_floor(q_eff as u128, X18, base as u128)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Sample {
    pub slot: u64,
    pub price_x18: u128,
    pub depth: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Twap {
    pub price_x18: u128,
    pub depth: u64,
}

/// TWAP over `window` slots ending at `slot_now` inclusive. `newest_first` yields samples newest first.
/// Gaps are filled with the last known sample. None when history does not reach the window start.
pub fn twap<I: Iterator<Item = Sample>>(newest_first: I, slot_now: u64, window: u64) -> R<Option<Twap>> {
    if window == 0 {
        return Err(MathError::DivByZero);
    }
    let start = (slot_now + 1).saturating_sub(window);
    let mut end = slot_now as u128 + 1;
    let mut sum_p: u128 = 0;
    let mut sum_q: u128 = 0;
    let mut covered: u128 = 0;
    for s in newest_first {
        if s.slot > slot_now {
            continue;
        }
        let from = core::cmp::max(s.slot, start) as u128;
        if from < end {
            let n = end - from;
            sum_p = sum_p.checked_add(s.price_x18.checked_mul(n).ok_or(MathError::Overflow)?).ok_or(MathError::Overflow)?;
            sum_q = sum_q.checked_add((s.depth as u128) * n).ok_or(MathError::Overflow)?;
            covered += n;
        }
        end = s.slot as u128;
        if s.slot <= start {
            break;
        }
    }
    if covered < window as u128 {
        return Ok(None);
    }
    Ok(Some(Twap { price_x18: sum_p / window as u128, depth: (sum_q / window as u128) as u64 }))
}

/// |spot - twap| / twap, E9
pub fn deviation_e9(spot_x18: u128, twap_x18: u128) -> R<u128> {
    if twap_x18 == 0 {
        return Err(MathError::DivByZero);
    }
    mul_div_floor(spot_x18.abs_diff(twap_x18), E9, twap_x18)
}

/// PumpSwap reserves (docs/phase0/pumpswap.md), mirrors `pumpswapReserves` in TS.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Reserves {
    /// Q_eff = quote_vault + virtual_quote_reserves (signed): prices the AMM
    pub q_eff: u64,
    /// Q_real = quote_vault - protocol_fees - creator_fees, floored at 0: tiers, listing, OI caps, impact, status
    pub depth: u64,
    pub price_x18: u128,
}

pub fn pumpswap_reserves(quote_vault: u64, base_vault: u64, virtual_quote_reserves: i128, protocol_fees: u64, creator_fees: u64) -> R<Reserves> {
    let q_eff = (quote_vault as i128).checked_add(virtual_quote_reserves).ok_or(MathError::Overflow)?;
    if q_eff < 0 {
        return Err(MathError::Negative);
    }
    let q_eff = u64::try_from(q_eff).map_err(|_| MathError::Overflow)?;
    let real = quote_vault as i128 - protocol_fees as i128 - creator_fees as i128;
    let depth = if real > 0 { real as u64 } else { 0 };
    Ok(Reserves { q_eff, depth, price_x18: spot_price_x18(q_eff, base_vault)? })
}

/// What the program sees when it reads the price buffer at `slot_now`. Mirrors `readOracle` in TS.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OracleRead {
    pub spot: Sample,
    pub twap: Twap,
    /// conservative liquidity for tiers, limits and impact: min(spot depth, twap depth)
    pub depth_safe: u64,
    /// last sample older than STALE_SLOTS: no new opens
    pub stale: bool,
    /// |spot - twap| / twap > MAX_DEV: no new opens
    pub deviation: bool,
}

impl OracleRead {
    /// Opens need a fresh, non-deviating oracle. Closes and liquidations only need history.
    pub fn open_ok(&self) -> bool {
        !self.stale && !self.deviation
    }

    /// Replace the newest buffer sample with the pool read inside the instruction (H2). Deviation and
    /// depth_safe then use the live spot; `stale` still describes the buffer the TWAP comes from.
    /// In TS the newest sample is the live read already, so `readOracle` needs no counterpart.
    pub fn with_spot(self, spot: Sample, p: &Params) -> R<OracleRead> {
        Ok(OracleRead {
            spot,
            twap: self.twap,
            depth_safe: core::cmp::min(spot.depth, self.twap.depth),
            stale: self.stale,
            deviation: deviation_e9(spot.price_x18, self.twap.price_x18)? > p.max_dev_e9 as u128,
        })
    }
}

/// None when the buffer is empty or does not cover the TWAP window.
pub fn read_oracle<I: Iterator<Item = Sample> + Clone>(newest_first: I, slot_now: u64, p: &Params) -> R<Option<OracleRead>> {
    let spot = match newest_first.clone().next() {
        Some(s) => s,
        None => return Ok(None),
    };
    let tw = match twap(newest_first, slot_now, p.twap_window_slots)? {
        Some(t) => t,
        None => return Ok(None),
    };
    Ok(Some(OracleRead {
        spot,
        twap: tw,
        depth_safe: core::cmp::min(spot.depth, tw.depth),
        stale: slot_now.saturating_sub(spot.slot) > p.stale_slots,
        deviation: deviation_e9(spot.price_x18, tw.price_x18)? > p.max_dev_e9 as u128,
    }))
}

// ------------------------------------------------------------------ tiers and fees

pub fn max_leverage(depth: u64, p: &Params) -> u64 {
    if depth >= p.tier_10x_quote_lamports {
        10
    } else if depth >= p.tier_5x_quote_lamports {
        5
    } else if depth >= p.list_min_quote_lamports {
        3
    } else {
        0
    }
}

/// 0.5 / L_max, E9, rounded up
pub fn mmr_e9(l_max: u64) -> R<u128> {
    if l_max == 0 {
        return Err(MathError::DivByZero);
    }
    let l = l_max as u128;
    Ok((E9 / 2 + l - 1) / l)
}

pub fn trade_fee(notional: u128, p: &Params) -> R<u128> {
    mul_div_ceil(notional, p.fee_bps_x10 as u128, 100_000)
}

pub fn trade_fee_rate_e9(p: &Params) -> u128 {
    (p.fee_bps_x10 as u128) * E9 / 100_000
}

pub fn impact_rate_e9(notional: u128, depth: u64, p: &Params) -> R<u128> {
    if depth == 0 {
        return Ok(p.impact_max_e9 as u128);
    }
    Ok(core::cmp::min(p.impact_max_e9 as u128, mul_div_ceil(p.impact_k_e9 as u128, notional, depth as u128)?))
}

pub fn impact_fee(notional: u128, depth: u64, p: &Params) -> R<u128> {
    mul_div_ceil(notional, impact_rate_e9(notional, depth, p)?, E9)
}

/// (pool, treasury)
pub fn split_fee(fee: u128, p: &Params) -> R<(u128, u128)> {
    let pool = mul_div_floor(fee, p.fee_to_pool_e9 as u128, E9)?;
    Ok((pool, fee - pool))
}

// ------------------------------------------------------------------ borrow

pub fn utilization_e9(locked: u128, pool: u128) -> R<u128> {
    if pool == 0 {
        return Ok(if locked > 0 { E9 } else { 0 });
    }
    Ok(core::cmp::min(E9, mul_div_floor(locked, E9, pool)?))
}

pub fn borrow_rate_h_e9(u_e9: u128, p: &Params) -> R<u128> {
    Ok(p.borrow_base_h_e9 as u128 + mul_div_floor(p.borrow_slope_h_e9 as u128, u_e9, E9)?)
}

pub fn accrue_borrow_index(index_x18: u128, rate_h_e9: u128, elapsed_secs: u64) -> R<u128> {
    if elapsed_secs == 0 {
        return Ok(index_x18);
    }
    let add = mul_div_floor(rate_h_e9.checked_mul(E9).ok_or(MathError::Overflow)?, elapsed_secs as u128, SECONDS_PER_HOUR)?;
    index_x18.checked_add(add).ok_or(MathError::Overflow)
}

pub fn borrow_accrued(entry_notional: u128, entry_index_x18: u128, now_index_x18: u128) -> R<u128> {
    if now_index_x18 <= entry_index_x18 {
        return Ok(0);
    }
    mul_div_ceil(entry_notional, now_index_x18 - entry_index_x18, X18)
}

// ------------------------------------------------------------------ positions

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Long,
    Short,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OpenResult {
    pub notional: u128,
    pub size: u128,
    pub open_fee: u128,
    pub impact_fee: u128,
    pub collateral: u128,
    pub entry_notional: u128,
}

pub fn compute_open(collateral: u64, leverage: u64, price_x18: u128, depth: u64, p: &Params) -> R<OpenResult> {
    if price_x18 == 0 {
        return Err(MathError::DivByZero);
    }
    let notional = (collateral as u128).checked_mul(leverage as u128).ok_or(MathError::Overflow)?;
    let size = mul_div_floor(notional, X18, price_x18)?;
    let open_fee = trade_fee(notional, p)?;
    let impact = impact_fee(notional, depth, p)?;
    let c = (collateral as u128)
        .checked_sub(open_fee + impact)
        .filter(|c| *c > 0)
        .ok_or(MathError::Negative)?;
    Ok(OpenResult {
        notional,
        size,
        open_fee,
        impact_fee: impact,
        collateral: c,
        entry_notional: mul_div_floor(size, price_x18, X18)?,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pos {
    pub side: Side,
    pub size: u128,
    pub entry_price_x18: u128,
    pub collateral: u128,
    pub initial_collateral: u128,
    pub entry_notional: u128,
    pub borrow_index_x18: u128,
}

pub fn pnl(side: Side, size: u128, entry_x18: u128, price_x18: u128) -> R<i128> {
    let (a, b) = match side {
        Side::Long => (price_x18, entry_x18),
        Side::Short => (entry_x18, price_x18),
    };
    let diff = to_i128(a)? - to_i128(b)?;
    let prod = to_i128(size)?.checked_mul(diff).ok_or(MathError::Overflow)?;
    div_floor_signed(prod, X18 as i128)
}

pub fn notional_at(size: u128, price_x18: u128) -> R<u128> {
    mul_div_floor(size, price_x18, X18)
}

pub fn profit_cap(initial_collateral: u128, p: &Params) -> u128 {
    initial_collateral * p.max_profit_mult as u128
}

pub fn capped_pnl(pos: &Pos, price_x18: u128, p: &Params) -> R<(i128, bool)> {
    let raw = pnl(pos.side, pos.size, pos.entry_price_x18, price_x18)?;
    let cap = to_i128(profit_cap(pos.initial_collateral, p))?;
    Ok((core::cmp::min(raw, cap), raw >= cap))
}

/// PnL at `price_x18` has reached the profit cap. An increase at such a price is refused (L2).
pub fn at_profit_cap(pos: &Pos, price_x18: u128, p: &Params) -> R<bool> {
    Ok(capped_pnl(pos, price_x18, p)?.1)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Equity {
    pub pnl: i128,
    pub borrow: u128,
    pub close_fee_est: u128,
    pub equity: i128,
    pub maintenance: u128,
    pub liquidatable: bool,
    pub profit_cap_hit: bool,
}

pub fn equity(pos: &Pos, price_x18: u128, index_now_x18: u128, l_max: u64, p: &Params) -> R<Equity> {
    let (pnl_c, cap_hit) = capped_pnl(pos, price_x18, p)?;
    let borrow = borrow_accrued(pos.entry_notional, pos.borrow_index_x18, index_now_x18)?;
    let notional = notional_at(pos.size, price_x18)?;
    let close_fee_est = trade_fee(notional, p)?;
    let eq = to_i128(pos.collateral)? + pnl_c - to_i128(borrow)? - to_i128(close_fee_est)?;
    let maintenance = mul_div_ceil(notional, mmr_e9(l_max)?, E9)?;
    Ok(Equity {
        pnl: pnl_c,
        borrow,
        close_fee_est,
        equity: eq,
        maintenance,
        liquidatable: eq < to_i128(maintenance)?,
        profit_cap_hit: cap_hit,
    })
}

/// Estimated liquidation price without borrow, X18. 0 when a long cannot be liquidated by price.
pub fn liquidation_price_x18(side: Side, size: u128, entry_x18: u128, collateral: u128, l_max: u64, p: &Params) -> R<u128> {
    if size == 0 {
        return Ok(0);
    }
    let c_per_q = mul_div_floor(collateral, X18, size)?;
    let m = mmr_e9(l_max)?;
    let f = trade_fee_rate_e9(p);
    match side {
        Side::Long => {
            if entry_x18 <= c_per_q {
                return Ok(0);
            }
            mul_div_floor(entry_x18 - c_per_q, E9, E9 - m - f)
        }
        Side::Short => mul_div_floor(entry_x18 + c_per_q, E9, E9 + m + f),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CloseResult {
    pub pnl: i128,
    pub exit_notional: u128,
    pub close_fee: u128,
    pub impact_fee: u128,
    pub borrow: u128,
    pub payout: u128,
    /// signed: + pool receives, - pool pays (fees included, before treasury split)
    pub pool_delta: i128,
    pub fees: u128,
    pub bad_debt: u128,
}

pub fn compute_close(pos: &Pos, price_x18: u128, depth: u64, index_now_x18: u128, p: &Params) -> R<CloseResult> {
    let (pnl_c, _) = capped_pnl(pos, price_x18, p)?;
    let exit_notional = notional_at(pos.size, price_x18)?;
    let close_fee = trade_fee(exit_notional, p)?;
    let impact = impact_fee(exit_notional, depth, p)?;
    let borrow = borrow_accrued(pos.entry_notional, pos.borrow_index_x18, index_now_x18)?;
    let c = to_i128(pos.collateral)?;
    let value = c + pnl_c;
    let fees_wanted = close_fee + impact + borrow;
    let gross = value - to_i128(fees_wanted)?;
    let payout = if gross > 0 { gross as u128 } else { 0 };
    let available = if value > 0 { value as u128 } else { 0 };
    let fees = core::cmp::min(fees_wanted, available);
    let bad_debt = if gross < 0 && value < 0 { (-value) as u128 } else { 0 };
    Ok(CloseResult {
        pnl: pnl_c,
        exit_notional,
        close_fee,
        impact_fee: impact,
        borrow,
        payout,
        pool_delta: c - to_i128(payout)?,
        fees,
        bad_debt,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LiquidationResult {
    pub pnl: i128,
    pub exit_notional: u128,
    pub borrow: u128,
    pub close_fee: u128,
    pub reward: u128,
    pub remainder: i128,
    pub pool_delta: i128,
    pub fees: u128,
    pub bad_debt: u128,
}

pub fn compute_liquidation(pos: &Pos, price_x18: u128, index_now_x18: u128, p: &Params) -> R<LiquidationResult> {
    let (pnl_c, _) = capped_pnl(pos, price_x18, p)?;
    let exit_notional = notional_at(pos.size, price_x18)?;
    let borrow = borrow_accrued(pos.entry_notional, pos.borrow_index_x18, index_now_x18)?;
    let close_fee = trade_fee(exit_notional, p)?;
    let reward = mul_div_floor(exit_notional, p.liq_reward_e9 as u128, E9)?;
    let value = to_i128(pos.collateral)? + pnl_c;
    let reward_i = to_i128(reward)?;
    let room = value - reward_i;
    let fees = core::cmp::min(close_fee + borrow, if room > 0 { room as u128 } else { 0 });
    Ok(LiquidationResult {
        pnl: pnl_c,
        exit_notional,
        borrow,
        close_fee,
        reward,
        remainder: room - to_i128(fees)?,
        pool_delta: to_i128(pos.collateral)? - reward_i,
        fees,
        bad_debt: if value < reward_i { (reward_i - value) as u128 } else { 0 },
    })
}

// ------------------------------------------------------------------ increase / decrease

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IncreaseResult {
    /// open math for the added slice
    pub open: OpenResult,
    /// borrow accrued so far, settled out of collateral at the increase
    pub borrow_settled: u128,
    pub next: Pos,
}

/// Add collateral and size at a new price. Mirrors `computeIncrease` in TS.
pub fn compute_increase(
    pos: &Pos,
    collateral: u64,
    leverage: u64,
    price_x18: u128,
    depth: u64,
    index_now_x18: u128,
    p: &Params,
) -> R<IncreaseResult> {
    let o = compute_open(collateral, leverage, price_x18, depth, p)?;
    let borrow_settled = borrow_accrued(pos.entry_notional, pos.borrow_index_x18, index_now_x18)?;
    let size = pos.size.checked_add(o.size).ok_or(MathError::Overflow)?;
    let entry_notional = pos.entry_notional.checked_add(o.entry_notional).ok_or(MathError::Overflow)?;
    let entry_price_x18 = mul_div_floor(entry_notional, X18, size)?;
    let c = pos
        .collateral
        .checked_add(o.collateral)
        .ok_or(MathError::Overflow)?
        .checked_sub(borrow_settled)
        .filter(|c| *c > 0)
        .ok_or(MathError::Negative)?;
    Ok(IncreaseResult {
        open: o,
        borrow_settled,
        next: Pos {
            side: pos.side,
            size,
            entry_price_x18,
            collateral: c,
            initial_collateral: increased_cap_base(pos, o.size, collateral, price_x18, p)?,
            entry_notional,
            borrow_index_x18: index_now_x18,
        },
    })
}

/// Profit-cap base (c0) after an increase (L2). The existing piece keeps its own cap: the merged
/// position reaches its cap at the same price at which the old piece alone would reach its cap,
/// i.e. cap = cap_old + room_old * q_new / q_old with room_old = cap_old - PnL_old at the fill price,
/// and never more than the sum of both caps (MAX_PROFIT_MULT x all margin put in). A position already
/// at its cap gains no room (the program refuses that increase before it gets here).
/// Mirrors `increasedCapBase` in TS.
pub fn increased_cap_base(pos: &Pos, add_size: u128, add_collateral: u64, price_x18: u128, p: &Params) -> R<u128> {
    let sum = pos.initial_collateral.checked_add(add_collateral as u128).ok_or(MathError::Overflow)?;
    if pos.size == 0 {
        return Ok(sum);
    }
    let cap_old = profit_cap(pos.initial_collateral, p);
    let room = to_i128(cap_old)? - pnl(pos.side, pos.size, pos.entry_price_x18, price_x18)?;
    if room <= 0 {
        return Ok(pos.initial_collateral);
    }
    let cap = cap_old.checked_add(mul_div_floor(room as u128, add_size, pos.size)?).ok_or(MathError::Overflow)?;
    let mult = core::cmp::max(p.max_profit_mult, 1) as u128;
    Ok(core::cmp::min(sum, cap / mult))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DecreaseResult {
    /// the removed slice (size, collateral, c0, entry notional are its share)
    pub slice_pos: Pos,
    /// close result for the slice
    pub slice: CloseResult,
    /// remaining position, None when fully closed
    pub next: Option<Pos>,
}

/// Close `fraction_e9` of the position (1e9 = all). Mirrors `computeDecrease` in TS.
pub fn compute_decrease(pos: &Pos, fraction_e9: u128, price_x18: u128, depth: u64, index_now_x18: u128, p: &Params) -> R<DecreaseResult> {
    if fraction_e9 == 0 || fraction_e9 > E9 {
        return Err(MathError::Overflow);
    }
    if fraction_e9 == E9 {
        return Ok(DecreaseResult { slice_pos: *pos, slice: compute_close(pos, price_x18, depth, index_now_x18, p)?, next: None });
    }
    let part = |v: u128| mul_div_floor(v, fraction_e9, E9);
    let slice_pos = Pos {
        side: pos.side,
        size: part(pos.size)?,
        entry_price_x18: pos.entry_price_x18,
        collateral: part(pos.collateral)?,
        initial_collateral: part(pos.initial_collateral)?,
        entry_notional: part(pos.entry_notional)?,
        borrow_index_x18: pos.borrow_index_x18,
    };
    let slice = compute_close(&slice_pos, price_x18, depth, index_now_x18, p)?;
    Ok(DecreaseResult {
        slice_pos,
        slice,
        next: Some(Pos {
            size: pos.size - slice_pos.size,
            collateral: pos.collateral - slice_pos.collateral,
            initial_collateral: pos.initial_collateral - slice_pos.initial_collateral,
            entry_notional: pos.entry_notional - slice_pos.entry_notional,
            ..*pos
        }),
    })
}

// ------------------------------------------------------------------ triggers / slippage

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TriggerKind {
    LimitOpen,
    TakeProfit,
    StopLoss,
}

pub fn trigger_fires(side: Side, kind: TriggerKind, twap_x18: u128, level_x18: u128) -> bool {
    match (kind, side) {
        (TriggerKind::LimitOpen, Side::Long) | (TriggerKind::StopLoss, Side::Long) => twap_x18 <= level_x18,
        (TriggerKind::LimitOpen, Side::Short) | (TriggerKind::StopLoss, Side::Short) => twap_x18 >= level_x18,
        (TriggerKind::TakeProfit, Side::Long) => twap_x18 >= level_x18,
        (TriggerKind::TakeProfit, Side::Short) => twap_x18 <= level_x18,
    }
}

pub fn trigger_fill_price(side: Side, kind: TriggerKind, twap_x18: u128, level_x18: u128) -> u128 {
    let trader_buys = match kind {
        TriggerKind::LimitOpen => side == Side::Long,
        _ => side == Side::Short,
    };
    if trader_buys {
        core::cmp::max(twap_x18, level_x18)
    } else {
        core::cmp::min(twap_x18, level_x18)
    }
}

fn trader_buys(side: Side, is_open: bool) -> bool {
    if is_open {
        side == Side::Long
    } else {
        side == Side::Short
    }
}

/// Fill price of a market open or a voluntary close (H2): the worse of spot and TWAP for the trader,
/// so a lagging TWAP is never a free option against the pool. `spot_x18` is None when there is no
/// fresh spot (pool unreadable in the instruction, or a stale oracle in TS): closes then fill at the
/// TWAP (brief R10). Mirrors `fillPriceX18` in TS.
pub fn fill_price(side: Side, is_open: bool, spot_x18: Option<u128>, twap_x18: u128) -> u128 {
    match spot_x18 {
        None => twap_x18,
        Some(spot) if trader_buys(side, is_open) => core::cmp::max(spot, twap_x18),
        Some(spot) => core::cmp::min(spot, twap_x18),
    }
}

/// Trigger check and fill price (H2). None = does not fire. Mirrors `triggerFill` in TS.
/// - Limit opens and take profits act like resting limit orders: they fire only when the worse of
///   spot and TWAP has reached the level, and fill at the level. Moving spot can delay them, never
///   worsen their fill.
/// - Stop losses fire on the TWAP (a one-slot spot move cannot trigger them) and fill at the worse of
///   spot and TWAP (at or past the level).
pub fn trigger_fill(side: Side, kind: TriggerKind, spot_x18: Option<u128>, twap_x18: u128, level_x18: u128) -> Option<u128> {
    let px = fill_price(side, kind == TriggerKind::LimitOpen, spot_x18, twap_x18);
    let fires = match kind {
        TriggerKind::StopLoss => trigger_fires(side, kind, twap_x18, level_x18),
        _ => trigger_fires(side, kind, px, level_x18),
    };
    if fires {
        Some(trigger_fill_price(side, kind, px, level_x18))
    } else {
        None
    }
}

pub fn within_slippage(side: Side, is_open: bool, fill_x18: u128, acceptable_x18: u128) -> bool {
    if trader_buys(side, is_open) {
        fill_x18 <= acceptable_x18
    } else {
        fill_x18 >= acceptable_x18
    }
}

/// Acceptable price from a reference price and a slippage tolerance (E9). Mirrors `acceptablePrice` in TS.
pub fn acceptable_price(side: Side, is_open: bool, ref_x18: u128, slippage_e9: u128) -> R<u128> {
    if trader_buys(side, is_open) {
        mul_div_ceil(ref_x18, E9 + slippage_e9, E9)
    } else {
        mul_div_floor(ref_x18, E9.checked_sub(slippage_e9).ok_or(MathError::Negative)?, E9)
    }
}

// ------------------------------------------------------------------ limits

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LimitError {
    BelowMinCollateral,
    AboveMaxCollateral,
    LeverageTooHigh,
    PoolTooThin,
    SideFull,
    NetExposure,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LimitCheck {
    pub error: Option<LimitError>,
    pub max_notional: u128,
    pub max_collateral: u128,
}

#[allow(clippy::too_many_arguments)]
pub fn check_open_limits(
    side: Side,
    collateral: u64,
    leverage: u64,
    l_max: u64,
    depth_safe: u64,
    pool_equity: i128,
    long_notional: u128,
    short_notional: u128,
    pool_abs_net_exposure: u128,
    p: &Params,
) -> R<LimitCheck> {
    let notional = (collateral as u128) * (leverage as u128);
    let eq = if pool_equity > 0 { pool_equity as u128 } else { 0 };
    let depth_cap = mul_div_floor(depth_safe as u128, p.oi_depth_frac_e9 as u128, E9)?;
    let pool_cap = mul_div_floor(eq, p.oi_pool_frac_e9 as u128, E9)?;
    let side_oi = match side {
        Side::Long => long_notional,
        Side::Short => short_notional,
    };
    let depth_room = depth_cap.saturating_sub(side_oi);
    let pool_room = pool_cap.saturating_sub(side_oi);

    let net_before = to_i128(long_notional)? - to_i128(short_notional)?;
    let abs_before = net_before.unsigned_abs();
    let exp_cap = mul_div_floor(eq, p.max_net_exposure_e9 as u128, E9)?;
    let other = pool_abs_net_exposure.saturating_sub(abs_before);
    let allowed_abs = exp_cap.saturating_sub(other);
    let reduces = match side {
        Side::Long => net_before < 0,
        Side::Short => net_before > 0,
    };
    let exp_room = if reduces { abs_before + allowed_abs } else { allowed_abs.saturating_sub(abs_before) };

    let max_notional = core::cmp::min(core::cmp::min(depth_room, pool_room), exp_room);
    let lev = if leverage > 0 { leverage as u128 } else { 1 };
    let max_collateral = core::cmp::min(max_notional / lev, p.max_collateral_lamports as u128);
    let error = if collateral < p.min_collateral_lamports {
        Some(LimitError::BelowMinCollateral)
    } else if collateral > p.max_collateral_lamports {
        Some(LimitError::AboveMaxCollateral)
    } else if leverage < 1 || leverage > l_max {
        Some(LimitError::LeverageTooHigh)
    } else if notional > depth_room {
        Some(LimitError::PoolTooThin)
    } else if notional > pool_room {
        Some(LimitError::SideFull)
    } else if notional > exp_room {
        Some(LimitError::NetExposure)
    } else {
        None
    };
    Ok(LimitCheck { error, max_notional, max_collateral })
}

// ------------------------------------------------------------------ market status

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Active,
    ReduceOnly,
    Settling,
    Delisted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatusReason {
    Unchanged,
    PoolInvalid,
    PriceCollapse,
    LiquidityCollapse,
    LowLiquidity,
    StalePrice,
    Admin,
    Recovered,
    Settled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct HistoryPoint {
    pub slot: u64,
    pub price_x18: u128,
    pub depth: u64,
}

/// What a market status allows: (open, reduce). Mirrors `statusAllows` in TS.
pub fn status_allows(status: Status) -> (bool, bool) {
    match status {
        Status::Active => (true, true),
        Status::ReduceOnly | Status::Settling => (false, true),
        Status::Delisted => (false, false),
    }
}

fn drop_e9(max_v: u128, now: u128) -> R<u128> {
    if max_v == 0 || now >= max_v {
        return Ok(0);
    }
    mul_div_floor(max_v - now, E9, max_v)
}

#[allow(clippy::too_many_arguments)]
pub fn next_market_status<'a, I: Iterator<Item = &'a HistoryPoint>>(
    status: Status,
    admin_reduce_only: bool,
    slot_now: u64,
    last_sample_slot: u64,
    price_x18: u128,
    depth_safe: u64,
    twap_depth: u64,
    history: I,
    pool_valid: bool,
    oi_long: u128,
    oi_short: u128,
    p: &Params,
) -> R<(Status, StatusReason)> {
    use Status::*;
    use StatusReason as Re;
    match status {
        Delisted => return Ok((Delisted, Re::Unchanged)),
        Settling => {
            return Ok(if oi_long == 0 && oi_short == 0 { (Delisted, Re::Settled) } else { (Settling, Re::Unchanged) })
        }
        _ => {}
    }
    if !pool_valid {
        return Ok((Settling, Re::PoolInvalid));
    }
    let from = slot_now.saturating_sub(p.settle_window_slots);
    let mut max_p = price_x18;
    // L5: the collapse checks use TWAP depth (one manipulated sample cannot settle a market);
    // ReduceOnly keeps the conservative min(spot, twap)
    let mut max_q = twap_depth;
    for h in history {
        if h.slot < from || h.slot > slot_now || h.slot == 0 {
            continue;
        }
        max_p = core::cmp::max(max_p, h.price_x18);
        max_q = core::cmp::max(max_q, h.depth);
    }
    if drop_e9(max_p, price_x18)? >= p.settle_price_drop_e9 as u128 {
        return Ok((Settling, Re::PriceCollapse));
    }
    if drop_e9(max_q as u128, twap_depth as u128)? >= p.settle_liq_drop_e9 as u128 {
        return Ok((Settling, Re::LiquidityCollapse));
    }
    let keep = |r: Re| if status == ReduceOnly { Re::Unchanged } else { r };
    if admin_reduce_only {
        return Ok((ReduceOnly, keep(Re::Admin)));
    }
    if slot_now.saturating_sub(last_sample_slot) > p.reduce_only_stale_slots {
        return Ok((ReduceOnly, keep(Re::StalePrice)));
    }
    if depth_safe < p.reduce_only_quote_lamports {
        return Ok((ReduceOnly, keep(Re::LowLiquidity)));
    }
    if status == ReduceOnly {
        return Ok(if depth_safe >= p.list_min_quote_lamports {
            (Active, Re::Recovered)
        } else {
            (ReduceOnly, Re::Unchanged)
        });
    }
    Ok((Active, Re::Unchanged))
}
