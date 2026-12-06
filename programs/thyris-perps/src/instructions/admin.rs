use crate::constants::*;
use crate::error::PerpsError;
use crate::events::*;
use crate::logic::*;
use crate::state::*;
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token};
use thyris_math as m;

const BPF_LOADER_UPGRADEABLE: Pubkey = pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");

#[derive(Accounts)]
pub struct InitConfig<'info> {
    /// Must be this program's upgrade authority (stops a front-run of the one-time init).
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(init, payer = authority, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = authority, space = 8 + Pool::INIT_SPACE, seeds = [POOL_SEED], bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(init, payer = authority, seeds = [LP_MINT_SEED], bump, mint::decimals = LP_DECIMALS, mint::authority = pool)]
    pub lp_mint: Box<Account<'info, Mint>>,
    /// CHECK: ProgramData of this program (address and upgrade authority checked in the handler)
    pub program_data: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn init_config(ctx: Context<InitConfig>, admin: Pubkey, treasury: Pubkey, lister: Pubkey, params: ParamsData) -> Result<()> {
    let (pd, _) = Pubkey::find_program_address(&[crate::ID.as_ref()], &BPF_LOADER_UPGRADEABLE);
    require_keys_eq!(ctx.accounts.program_data.key(), pd, PerpsError::NotUpgradeAuthority);
    {
        // UpgradeableLoaderState::ProgramData = u32 tag 3, u64 slot, Option<Pubkey> authority
        let d = ctx.accounts.program_data.try_borrow_data()?;
        require!(d.len() >= 45 && d[0..4] == [3, 0, 0, 0] && d[12] == 1, PerpsError::NotUpgradeAuthority);
        require!(d[13..45] == ctx.accounts.authority.key().to_bytes(), PerpsError::NotUpgradeAuthority);
    }
    let p: m::Params = params.into();
    require!(p.validate(), PerpsError::InvalidParams);

    let config = &mut ctx.accounts.config;
    config.admin = admin;
    config.treasury = treasury;
    config.lister = lister;
    config.pending_admin = Pubkey::default();
    config.params = params;
    config.pause_opens = false;
    config.pause_all = false;
    config.bump = ctx.bumps.config;

    let pool = &mut ctx.accounts.pool;
    pool.lp_mint = ctx.accounts.lp_mint.key();
    pool.borrow_index_x18 = 0;
    pool.last_accrual_ts = Clock::get()?.unix_timestamp;
    pool.bump = ctx.bumps.pool;
    pool.lp_mint_bump = ctx.bumps.lp_mint;
    emit!(ConfigInitialized { admin, treasury, lister });
    Ok(())
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ PerpsError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [POOL_SEED], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
}

/// Multisig only. Accrues borrow at the old rates first.
pub fn update_params(ctx: Context<AdminOnly>, params: ParamsData) -> Result<()> {
    let p: m::Params = params.into();
    require!(p.validate(), PerpsError::InvalidParams);
    let old = ctx.accounts.config.params();
    accrue(&mut ctx.accounts.pool, Clock::get()?.unix_timestamp, &old)?;
    ctx.accounts.config.params = params;
    emit!(ParamsUpdated { admin: ctx.accounts.admin.key() });
    Ok(())
}

pub fn set_pause(ctx: Context<AdminOnly>, pause_opens: bool, pause_all: bool) -> Result<()> {
    let c = &mut ctx.accounts.config;
    c.pause_opens = pause_opens;
    c.pause_all = pause_all;
    emit!(PauseSet { pause_opens, pause_all });
    Ok(())
}

/// Change the treasury address and propose a new admin [OWNER]. The admin changes only when the
/// proposed key signs `accept_admin`, so a mistyped address cannot lock the config. Proposing the
/// current admin clears a pending proposal.
pub fn set_roles(ctx: Context<AdminOnly>, admin: Pubkey, treasury: Pubkey) -> Result<()> {
    let c = &mut ctx.accounts.config;
    c.treasury = treasury;
    c.pending_admin = if admin == c.admin { Pubkey::default() } else { admin };
    emit!(RolesUpdated { admin: c.admin, treasury, pending_admin: c.pending_admin });
    Ok(())
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub pending_admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
}

/// Second step of the admin hand-over: signed by `config.pending_admin`.
pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
    let c = &mut ctx.accounts.config;
    let signer = ctx.accounts.pending_admin.key();
    require!(c.pending_admin != Pubkey::default() && c.pending_admin == signer, PerpsError::NotPendingAdmin);
    c.admin = signer;
    c.pending_admin = Pubkey::default();
    emit!(RolesUpdated { admin: c.admin, treasury: c.treasury, pending_admin: c.pending_admin });
    Ok(())
}

/// Key that may call list_market besides the admin (the keeper).
pub fn set_lister(ctx: Context<AdminOnly>, lister: Pubkey) -> Result<()> {
    ctx.accounts.config.lister = lister;
    emit!(ListerSet { lister });
    Ok(())
}

#[derive(Accounts)]
pub struct SetMarketFlags<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ PerpsError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
}

/// Manual ReduceOnly flag (status changes on the next update_market_status).
pub fn set_market_flags(ctx: Context<SetMarketFlags>, admin_reduce_only: bool) -> Result<()> {
    ctx.accounts.market.admin_reduce_only = admin_reduce_only;
    emit!(MarketFlagsSet { market: ctx.accounts.market.key(), admin_reduce_only });
    Ok(())
}

#[derive(Accounts)]
pub struct CollectFees<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = treasury @ PerpsError::WrongDestination)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [POOL_SEED], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    /// CHECK: equals config.treasury
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
}

/// Permissionless: sends the accrued treasury share (30% of fees) to config.treasury.
pub fn collect_fees(ctx: Context<CollectFees>) -> Result<()> {
    require!(!ctx.accounts.config.pause_all, PerpsError::AllPaused);
    let amount = ctx.accounts.pool.treasury_accrued;
    require!(amount > 0, PerpsError::NothingToCollect);
    move_lamports(&ctx.accounts.pool.to_account_info(), &ctx.accounts.treasury.to_account_info(), amount)?;
    ctx.accounts.pool.treasury_accrued = 0;
    emit!(FeesCollected { treasury: ctx.accounts.treasury.key(), amount });
    Ok(())
}
