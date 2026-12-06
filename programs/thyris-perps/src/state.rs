use anchor_lang::prelude::*;
use thyris_math as m;

/// Protocol parameters as stored on chain. Same fields and units as `thyris_math::Params`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct ParamsData {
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
    /// most markets with open interest at once (bounds the LP transaction, see thyris_math)
    pub max_active_oi_markets: u64,
}

impl From<ParamsData> for m::Params {
    fn from(d: ParamsData) -> Self {
        m::Params {
            fee_bps_x10: d.fee_bps_x10,
            impact_k_e9: d.impact_k_e9,
            impact_max_e9: d.impact_max_e9,
            borrow_base_h_e9: d.borrow_base_h_e9,
            borrow_slope_h_e9: d.borrow_slope_h_e9,
            fee_to_pool_e9: d.fee_to_pool_e9,
            twap_window_slots: d.twap_window_slots,
            max_dev_e9: d.max_dev_e9,
            stale_slots: d.stale_slots,
            min_delay_slots: d.min_delay_slots,
            request_ttl_slots: d.request_ttl_slots,
            list_min_quote_lamports: d.list_min_quote_lamports,
            tier_5x_quote_lamports: d.tier_5x_quote_lamports,
            tier_10x_quote_lamports: d.tier_10x_quote_lamports,
            reduce_only_quote_lamports: d.reduce_only_quote_lamports,
            settle_price_drop_e9: d.settle_price_drop_e9,
            settle_liq_drop_e9: d.settle_liq_drop_e9,
            settle_window_slots: d.settle_window_slots,
            reduce_only_stale_slots: d.reduce_only_stale_slots,
            oi_depth_frac_e9: d.oi_depth_frac_e9,
            oi_pool_frac_e9: d.oi_pool_frac_e9,
            max_net_exposure_e9: d.max_net_exposure_e9,
            max_profit_mult: d.max_profit_mult,
            liq_reward_e9: d.liq_reward_e9,
            min_collateral_lamports: d.min_collateral_lamports,
            max_collateral_lamports: d.max_collateral_lamports,
            max_active_oi_markets: d.max_active_oi_markets,
        }
    }
}

impl From<m::Params> for ParamsData {
    fn from(p: m::Params) -> Self {
        ParamsData {
            fee_bps_x10: p.fee_bps_x10,
            impact_k_e9: p.impact_k_e9,
            impact_max_e9: p.impact_max_e9,
            borrow_base_h_e9: p.borrow_base_h_e9,
            borrow_slope_h_e9: p.borrow_slope_h_e9,
            fee_to_pool_e9: p.fee_to_pool_e9,
            twap_window_slots: p.twap_window_slots,
            max_dev_e9: p.max_dev_e9,
            stale_slots: p.stale_slots,
            min_delay_slots: p.min_delay_slots,
            request_ttl_slots: p.request_ttl_slots,
            list_min_quote_lamports: p.list_min_quote_lamports,
            tier_5x_quote_lamports: p.tier_5x_quote_lamports,
            tier_10x_quote_lamports: p.tier_10x_quote_lamports,
            reduce_only_quote_lamports: p.reduce_only_quote_lamports,
            settle_price_drop_e9: p.settle_price_drop_e9,
            settle_liq_drop_e9: p.settle_liq_drop_e9,
            settle_window_slots: p.settle_window_slots,
            reduce_only_stale_slots: p.reduce_only_stale_slots,
            oi_depth_frac_e9: p.oi_depth_frac_e9,
            oi_pool_frac_e9: p.oi_pool_frac_e9,
            max_net_exposure_e9: p.max_net_exposure_e9,
            max_profit_mult: p.max_profit_mult,
            liq_reward_e9: p.liq_reward_e9,
            min_collateral_lamports: p.min_collateral_lamports,
            max_collateral_lamports: p.max_collateral_lamports,
            max_active_oi_markets: p.max_active_oi_markets,
        }
    }
}

/// PDA ["config"].
#[account]
#[derive(InitSpace, Debug)]
pub struct Config {
    /// Squads multisig in production [OWNER].
    pub admin: Pubkey,
    /// Receives the treasury share of fees (collect_fees) [OWNER].
    pub treasury: Pubkey,
    /// May list markets besides the admin (the keeper key): listing rules are checked off chain.
    pub lister: Pubkey,
    /// Proposed by set_roles, becomes admin when it signs accept_admin. Default = none.
    pub pending_admin: Pubkey,
    pub params: ParamsData,
    /// No new positions; everything else works.
    pub pause_opens: bool,
    /// Only closes (user closes, TP/SL, liquidations, settling, refunds) work.
    pub pause_all: bool,
    pub bump: u8,
}

impl Config {
    pub fn params(&self) -> m::Params {
        self.params.into()
    }
}

/// PDA ["pool"]. The pool account itself is the SOL custody:
/// lamports = rent + balance + treasury_accrued (+ unsolicited donations, never counted).
#[account]
#[derive(InitSpace, Debug)]
pub struct Pool {
    pub lp_mint: Pubkey,
    /// LP capital: deposits + realized trader losses + 70% of fees - trader profits - bad debt.
    pub balance: u64,
    /// 30% of fees not yet sent to the treasury.
    pub treasury_accrued: u64,
    /// Sum of entry notionals of open positions (utilization numerator).
    pub locked_notional: u128,
    /// Sum over markets of |long - short| entry notional.
    pub abs_net_exposure: u128,
    /// Markets with any open interest (lp_deposit / lp_withdraw must list them all).
    pub active_oi_markets: u32,
    pub borrow_index_x18: u128,
    pub last_accrual_ts: i64,
    pub bad_debt_total: u64,
    pub fees_pool_total: u64,
    pub fees_treasury_total: u64,
    pub bump: u8,
    pub lp_mint_bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum MarketStatus {
    Active,
    ReduceOnly,
    Settling,
    Delisted,
}

impl From<MarketStatus> for m::Status {
    fn from(s: MarketStatus) -> Self {
        match s {
            MarketStatus::Active => m::Status::Active,
            MarketStatus::ReduceOnly => m::Status::ReduceOnly,
            MarketStatus::Settling => m::Status::Settling,
            MarketStatus::Delisted => m::Status::Delisted,
        }
    }
}

impl From<m::Status> for MarketStatus {
    fn from(s: m::Status) -> Self {
        match s {
            m::Status::Active => MarketStatus::Active,
            m::Status::ReduceOnly => MarketStatus::ReduceOnly,
            m::Status::Settling => MarketStatus::Settling,
            m::Status::Delisted => MarketStatus::Delisted,
        }
    }
}

/// PDA ["market", token_mint]. PumpSwap addresses are copied here at listing and never taken from args.
#[account]
#[derive(InitSpace, Debug)]
pub struct Market {
    pub token_mint: Pubkey,
    /// SPL Token or Token-2022 (owner of the mint and the base vault)
    pub token_program: Pubkey,
    pub pump_pool: Pubkey,
    pub base_vault: Pubkey,
    pub quote_vault: Pubkey,
    pub price_buffer: Pubkey,
    pub decimals: u8,
    /// Last computed max leverage (display / request pre-check); fills recompute it.
    pub l_max: u8,
    pub status: MarketStatus,
    pub admin_reduce_only: bool,
    /// Sum of entry notionals, lamports
    pub oi_long: u128,
    pub oi_short: u128,
    /// Sum of sizes (raw token units), for unrealized PnL at a price
    pub size_long: u128,
    pub size_short: u128,
    pub open_positions: u32,
    pub listed_slot: u64,
    pub status_slot: u64,
    pub bump: u8,
}

impl Market {
    pub fn has_oi(&self) -> bool {
        self.oi_long > 0 || self.oi_short > 0 || self.open_positions > 0
    }

    /// Traders' aggregate unrealized PnL at `price_x18` (signed, uncapped, before fees and borrow).
    pub fn unrealized_pnl(&self, price_x18: u128) -> Result<i128> {
        let long_value = m::notional_at(self.size_long, price_x18).map_err(crate::math_err)?;
        let short_value = m::notional_at(self.size_short, price_x18).map_err(crate::math_err)?;
        let i = |v: u128| i128::try_from(v).map_err(|_| error!(crate::error::PerpsError::Math));
        Ok(i(long_value)? - i(self.oi_long)? + i(self.oi_short)? - i(short_value)?)
    }
}

/// One price sample. u128 price split in two u64 so the zero-copy layout is identical on host and SBF.
#[zero_copy]
#[derive(Default, Debug)]
pub struct PriceSample {
    pub slot: u64,
    /// Q_real (lamports) at the sample
    pub depth: u64,
    pub price_lo: u64,
    pub price_hi: u64,
}

impl PriceSample {
    pub fn new(slot: u64, price_x18: u128, depth: u64) -> Self {
        Self { slot, depth, price_lo: price_x18 as u64, price_hi: (price_x18 >> 64) as u64 }
    }
    pub fn price_x18(&self) -> u128 {
        (self.price_hi as u128) << 64 | self.price_lo as u128
    }
    pub fn to_math(&self) -> m::Sample {
        m::Sample { slot: self.slot, price_x18: self.price_x18(), depth: self.depth }
    }
}

pub const PRICE_RING: usize = m::PRICE_BUFFER_LEN;
pub const HISTORY_RING: usize = m::HISTORY_LEN;

/// PDA ["prices", market]. Ring of spot samples (at most one per slot) and a coarse history of TWAP
/// points (one per HISTORY_SPACING_SLOTS) for the Settling checks.
#[account(zero_copy)]
#[derive(Debug)]
pub struct PriceBuffer {
    pub market: Pubkey,
    /// index the next sample is written to
    pub head: u32,
    pub count: u32,
    pub hist_head: u32,
    pub hist_count: u32,
    pub last_history_slot: u64,
    pub samples: [PriceSample; PRICE_RING],
    pub history: [PriceSample; HISTORY_RING],
}

impl PriceBuffer {
    pub fn latest(&self) -> Option<&PriceSample> {
        if self.count == 0 {
            return None;
        }
        Some(&self.samples[(self.head as usize + PRICE_RING - 1) % PRICE_RING])
    }

    pub fn push(&mut self, s: PriceSample) -> bool {
        if let Some(last) = self.latest() {
            if s.slot <= last.slot {
                return false;
            }
        }
        let h = self.head as usize % PRICE_RING;
        self.samples[h] = s;
        self.head = ((h + 1) % PRICE_RING) as u32;
        self.count = core::cmp::min(self.count + 1, PRICE_RING as u32);
        true
    }

    /// Newest first, as thyris_math::twap expects.
    pub fn iter_newest(&self) -> impl Iterator<Item = m::Sample> + Clone + '_ {
        let head = self.head as usize;
        (0..self.count as usize).map(move |i| self.samples[(head + 2 * PRICE_RING - 1 - i) % PRICE_RING].to_math())
    }

    pub fn push_history(&mut self, s: PriceSample) {
        let h = self.hist_head as usize % HISTORY_RING;
        self.history[h] = s;
        self.hist_head = ((h + 1) % HISTORY_RING) as u32;
        self.hist_count = core::cmp::min(self.hist_count + 1, HISTORY_RING as u32);
        self.last_history_slot = s.slot;
    }

    pub fn history_points(&self) -> [m::HistoryPoint; HISTORY_RING] {
        let mut out = [m::HistoryPoint::default(); HISTORY_RING];
        for (i, o) in out.iter_mut().enumerate().take(self.hist_count as usize) {
            let s = &self.history[i];
            *o = m::HistoryPoint { slot: s.slot, price_x18: s.price_x18(), depth: s.depth };
        }
        out
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum Side {
    Long,
    Short,
}

impl Side {
    pub fn seed(&self) -> u8 {
        match self {
            Side::Long => 0,
            Side::Short => 1,
        }
    }
}

impl From<Side> for m::Side {
    fn from(s: Side) -> Self {
        match s {
            Side::Long => m::Side::Long,
            Side::Short => m::Side::Short,
        }
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum RequestKind {
    /// market open (adds to the position if it already exists at fill time)
    Open,
    /// market increase of an existing position
    Increase,
    /// market close
    Close,
    /// market partial close (fraction_e9)
    Decrease,
    /// trigger: open (or add) when the TWAP crosses `price_x18`; no TTL
    LimitOpen,
}

impl RequestKind {
    pub fn is_open(&self) -> bool {
        matches!(self, RequestKind::Open | RequestKind::Increase | RequestKind::LimitOpen)
    }
    pub fn has_ttl(&self) -> bool {
        !matches!(self, RequestKind::LimitOpen)
    }
}

/// Parameters of an escrowed request (open, increase, limit open). Sent by thyris-vault in its CPI.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct OpenParams {
    /// client-chosen, unique per vault while the request is alive
    pub request_id: u64,
    pub side: Side,
    /// lamports the vault moves into the escrow right after this instruction
    pub collateral: u64,
    pub leverage: u64,
    /// acceptable price (market) or trigger level (LimitOpen), X18
    pub price_x18: u128,
    /// 0 = none
    pub tp_x18: u128,
    /// 0 = none
    pub sl_x18: u128,
}

/// PDA ["request", vault, u64le(request_id)]. Escrow for opens: lamports = rent + rent_reserve + collateral.
#[account]
#[derive(InitSpace, Debug)]
pub struct Request {
    pub vault: Pubkey,
    pub owner_wallet: Pubkey,
    pub market: Pubkey,
    pub position: Pubkey,
    pub request_id: u64,
    pub kind: RequestKind,
    pub side: Side,
    /// escrowed margin (lamports), funded by thyris-vault after the request is created
    pub collateral: u64,
    /// prepaid rent for the Position account (opens only)
    pub rent_reserve: u64,
    pub leverage: u64,
    /// acceptable price (market kinds) or trigger level (LimitOpen), X18
    pub price_x18: u128,
    pub tp_x18: u128,
    pub sl_x18: u128,
    /// Decrease only
    pub fraction_e9: u64,
    pub created_slot: u64,
    pub bump: u8,
    pub position_bump: u8,
    /// Close / Decrease: `opened_slot` of the position the request was made for (a later position on
    /// the same PDA is a different position). 0 for opens.
    pub position_opened_slot: u64,
}

/// PDA ["position", vault, market, [side]]. Lamports = rent + collateral.
#[account]
#[derive(InitSpace, Debug)]
pub struct Position {
    pub vault: Pubkey,
    pub owner_wallet: Pubkey,
    pub market: Pubkey,
    pub side: Side,
    /// q, raw token units
    pub size: u128,
    pub entry_price_x18: u128,
    /// c, lamports held by this account on top of rent
    pub collateral: u64,
    /// c0, for the profit cap
    pub initial_collateral: u64,
    pub entry_notional: u128,
    pub borrow_index_x18: u128,
    /// market L_max when opened / last increased: maintenance margin = 0.5 / l_max
    pub l_max: u8,
    pub tp_x18: u128,
    pub sl_x18: u128,
    pub opened_slot: u64,
    pub updated_slot: u64,
    pub bump: u8,
    /// Slot TP/SL were last set: auto_close acts on them only in a later slot.
    pub tp_sl_slot: u64,
}

impl Position {
    pub fn to_math(&self) -> m::Pos {
        m::Pos {
            side: self.side.into(),
            size: self.size,
            entry_price_x18: self.entry_price_x18,
            collateral: self.collateral as u128,
            initial_collateral: self.initial_collateral as u128,
            entry_notional: self.entry_notional,
            borrow_index_x18: self.borrow_index_x18,
        }
    }

    pub fn apply_math(&mut self, p: &m::Pos) -> Result<()> {
        self.size = p.size;
        self.entry_price_x18 = p.entry_price_x18;
        self.collateral = u64::try_from(p.collateral).map_err(|_| error!(crate::error::PerpsError::Math))?;
        self.initial_collateral = u64::try_from(p.initial_collateral).map_err(|_| error!(crate::error::PerpsError::Math))?;
        self.entry_notional = p.entry_notional;
        self.borrow_index_x18 = p.borrow_index_x18;
        Ok(())
    }
}

pub const POSITION_SPACE: usize = 8 + Position::INIT_SPACE;
pub const REQUEST_SPACE: usize = 8 + Request::INIT_SPACE;
pub const PRICE_BUFFER_SPACE: usize = 8 + core::mem::size_of::<PriceBuffer>();
