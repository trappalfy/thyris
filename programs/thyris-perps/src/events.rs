use crate::state::{MarketStatus, RequestKind, Side};
use anchor_lang::prelude::*;

#[event]
pub struct ConfigInitialized {
    pub admin: Pubkey,
    pub treasury: Pubkey,
    pub lister: Pubkey,
}

#[event]
pub struct ParamsUpdated {
    pub admin: Pubkey,
}

/// set_roles (treasury set, admin proposed) and accept_admin (admin handed over, pending cleared).
#[event]
pub struct RolesUpdated {
    pub admin: Pubkey,
    pub treasury: Pubkey,
    pub pending_admin: Pubkey,
}

#[event]
pub struct ListerSet {
    pub lister: Pubkey,
}

#[event]
pub struct MarketFlagsSet {
    pub market: Pubkey,
    pub admin_reduce_only: bool,
}

#[event]
pub struct PauseSet {
    pub pause_opens: bool,
    pub pause_all: bool,
}

#[event]
pub struct MarketListed {
    pub market: Pubkey,
    pub token_mint: Pubkey,
    pub pump_pool: Pubkey,
    pub depth: u64,
    pub price_x18: u128,
    pub l_max: u8,
}

/// status reason codes: 0 unchanged, 1 pool invalid, 2 price collapse, 3 liquidity collapse,
/// 4 low liquidity, 5 stale price, 6 admin / unclear pool layout, 7 recovered, 8 settled
#[event]
pub struct MarketStatusChanged {
    pub market: Pubkey,
    pub from: MarketStatus,
    pub to: MarketStatus,
    pub reason: u8,
    pub slot: u64,
}

#[event]
pub struct RequestCreated {
    pub request: Pubkey,
    pub vault: Pubkey,
    pub market: Pubkey,
    pub kind: RequestKind,
    pub side: Side,
    pub collateral: u64,
    pub leverage: u64,
    pub price_x18: u128,
    pub fraction_e9: u64,
    pub slot: u64,
}

/// reason: 0 slippage, 1 expired, 2 market not open, 3 cancelled by owner, 4 vault in recovery, 5 position gone
#[event]
pub struct RequestRefunded {
    pub request: Pubkey,
    pub vault: Pubkey,
    pub kind: RequestKind,
    /// lamports returned to the vault (collateral + rents)
    pub refunded: u64,
    pub reason: u8,
}

#[event]
pub struct PositionOpened {
    pub position: Pubkey,
    pub vault: Pubkey,
    pub market: Pubkey,
    pub side: Side,
    pub request: Pubkey,
    pub increased: bool,
    pub price_x18: u128,
    pub size_added: u128,
    pub size: u128,
    pub collateral: u64,
    pub open_fee: u64,
    pub impact_fee: u64,
    pub borrow_settled: u64,
    pub l_max: u8,
}

/// reason: 0 user close, 1 user decrease, 2 take profit, 3 stop loss, 4 profit cap, 5 settled
#[event]
pub struct PositionClosed {
    pub position: Pubkey,
    pub vault: Pubkey,
    pub market: Pubkey,
    pub side: Side,
    pub reason: u8,
    pub price_x18: u128,
    pub size_closed: u128,
    pub size_left: u128,
    pub pnl: i64,
    pub payout: u64,
    pub fees: u64,
    pub borrow: u64,
    pub bad_debt: u64,
}

#[event]
pub struct PositionLiquidated {
    pub position: Pubkey,
    pub vault: Pubkey,
    pub market: Pubkey,
    pub side: Side,
    pub liquidator: Pubkey,
    pub price_x18: u128,
    pub size: u128,
    pub collateral: u64,
    pub reward: u64,
    pub fees: u64,
    pub bad_debt: u64,
    /// lamports returned to the vault (account rent)
    pub returned: u64,
}

#[event]
pub struct TpSlSet {
    pub position: Pubkey,
    pub tp_x18: u128,
    pub sl_x18: u128,
}

#[event]
pub struct LpDeposited {
    pub lp: Pubkey,
    pub amount: u64,
    pub shares: u64,
    pub equity: u64,
}

#[event]
pub struct LpWithdrawn {
    pub lp: Pubkey,
    pub amount: u64,
    pub shares: u64,
    pub equity: u64,
}

#[event]
pub struct FeesCollected {
    pub treasury: Pubkey,
    pub amount: u64,
}
