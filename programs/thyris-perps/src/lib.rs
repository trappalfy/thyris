//! thyris-perps: perpetuals on PumpSwap tokens against one SOL pool (THYRIS-BRIEF §3, §10).
//! Margin enters only from thyris-vault (escrowed requests, vault PDA signs via CPI) and every
//! refund, payout and rent goes back to the originating vault account. This program never CPIs
//! into thyris-vault.
#![allow(unexpected_cfgs)]
#![allow(clippy::too_many_arguments)]
use anchor_lang::prelude::*;

pub mod constants;
pub mod error;
pub mod events;
pub mod instructions;
pub mod logic;
pub mod pumpswap;
pub mod state;
pub mod vault_view;

pub use constants::*;
pub use error::PerpsError;
#[allow(ambiguous_glob_reexports)]
pub use instructions::*;
pub use logic::math_err;
pub use state::*;

declare_id!("4XCP9brv5fcVPAZsnng6JrbhUCYVnMFDHuTSh7LyTgkF");

#[program]
pub mod thyris_perps {
    use super::*;

    // ---------------------------------------------------------------- admin

    /// One time. Signer must be the program's upgrade authority.
    pub fn init_config(ctx: Context<InitConfig>, admin: Pubkey, treasury: Pubkey, lister: Pubkey, params: ParamsData) -> Result<()> {
        instructions::admin::init_config(ctx, admin, treasury, lister, params)
    }

    pub fn update_params(ctx: Context<AdminOnly>, params: ParamsData) -> Result<()> {
        instructions::admin::update_params(ctx, params)
    }

    pub fn set_pause(ctx: Context<AdminOnly>, pause_opens: bool, pause_all: bool) -> Result<()> {
        instructions::admin::set_pause(ctx, pause_opens, pause_all)
    }

    /// Sets the treasury and proposes `admin` (two-step: the proposed key calls accept_admin).
    pub fn set_roles(ctx: Context<AdminOnly>, admin: Pubkey, treasury: Pubkey) -> Result<()> {
        instructions::admin::set_roles(ctx, admin, treasury)
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        instructions::admin::accept_admin(ctx)
    }

    pub fn set_lister(ctx: Context<AdminOnly>, lister: Pubkey) -> Result<()> {
        instructions::admin::set_lister(ctx, lister)
    }

    pub fn set_market_flags(ctx: Context<SetMarketFlags>, admin_reduce_only: bool) -> Result<()> {
        instructions::admin::set_market_flags(ctx, admin_reduce_only)
    }

    pub fn collect_fees(ctx: Context<CollectFees>) -> Result<()> {
        instructions::admin::collect_fees(ctx)
    }

    // ---------------------------------------------------------------- markets

    /// config.lister or config.admin only.
    pub fn list_market(ctx: Context<ListMarket>) -> Result<()> {
        instructions::market::list_market(ctx)
    }

    pub fn crank_price(ctx: Context<CrankPrice>) -> Result<()> {
        instructions::market::crank_price(ctx)
    }

    pub fn update_market_status(ctx: Context<UpdateMarketStatus>) -> Result<()> {
        instructions::market::update_market_status(ctx)
    }

    // ---------------------------------------------------------------- requests (vault CPI)

    /// CPI from thyris-vault `transfer_to_perps` only (vault PDA signer).
    pub fn request_open(ctx: Context<VaultRequest>, params: OpenParams) -> Result<()> {
        instructions::request::vault_request(ctx, params, RequestKind::Open)
    }

    /// CPI from thyris-vault `transfer_to_perps` only (vault PDA signer).
    pub fn request_increase(ctx: Context<VaultRequest>, params: OpenParams) -> Result<()> {
        instructions::request::vault_request(ctx, params, RequestKind::Increase)
    }

    /// Limit open (trigger). CPI from thyris-vault `transfer_to_perps` only (vault PDA signer).
    pub fn place_trigger(ctx: Context<VaultRequest>, params: OpenParams) -> Result<()> {
        instructions::request::vault_request(ctx, params, RequestKind::LimitOpen)
    }

    // ---------------------------------------------------------------- requests (owner wallet)

    pub fn request_close(ctx: Context<OwnerRequest>, request_id: u64, acceptable_price_x18: u128) -> Result<()> {
        instructions::request::owner_request(ctx, request_id, RequestKind::Close, FULL_E9, acceptable_price_x18)
    }

    pub fn request_decrease(ctx: Context<OwnerRequest>, request_id: u64, fraction_e9: u64, acceptable_price_x18: u128) -> Result<()> {
        instructions::request::owner_request(ctx, request_id, RequestKind::Decrease, fraction_e9, acceptable_price_x18)
    }

    pub fn cancel_trigger(ctx: Context<CancelTrigger>) -> Result<()> {
        instructions::request::cancel_trigger(ctx)
    }

    pub fn set_tp_sl(ctx: Context<SetTpSl>, tp_x18: u128, sl_x18: u128) -> Result<()> {
        instructions::request::set_tp_sl(ctx, tp_x18, sl_x18)
    }

    // ---------------------------------------------------------------- keepers

    pub fn cancel_expired(ctx: Context<CancelExpired>) -> Result<()> {
        instructions::request::cancel_expired(ctx)
    }

    pub fn fulfill(ctx: Context<Fulfill>) -> Result<()> {
        instructions::fulfill::fulfill(ctx)
    }

    pub fn liquidate(ctx: Context<KeeperPosition>) -> Result<()> {
        instructions::keeper::liquidate(ctx)
    }

    /// TP / SL / profit cap / Settling close.
    pub fn auto_close(ctx: Context<AutoClose>) -> Result<()> {
        instructions::keeper::auto_close(ctx)
    }

    // ---------------------------------------------------------------- LP

    pub fn lp_deposit(ctx: Context<Lp>, amount: u64) -> Result<()> {
        instructions::lp::lp_deposit(ctx, amount)
    }

    pub fn lp_withdraw(ctx: Context<Lp>, shares: u64) -> Result<()> {
        instructions::lp::lp_withdraw(ctx, shares)
    }
}
