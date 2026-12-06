use crate::constants::*;
use crate::error::PerpsError;
use crate::events::*;
use crate::logic::*;
use crate::state::*;
use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount};
use thyris_math as m;

/// First deposit floor: makes share-price manipulation of an empty pool pointless.
pub const MIN_FIRST_DEPOSIT_LAMPORTS: u64 = 10_000_000;

/// remaining_accounts: (market, price_buffer) for every market with open interest, sorted by market key.
/// `max_active_oi_markets` bounds their number so the transaction always fits (H1).
#[derive(Accounts)]
pub struct Lp<'info> {
    #[account(mut)]
    pub lp: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [POOL_SEED], bump = pool.bump, has_one = lp_mint @ PerpsError::InvalidMint)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = lp_mint, token::authority = lp)]
    pub lp_token: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

fn to_u64_floor(v: u128) -> Result<u64> {
    u64::try_from(v).map_err(|_| error!(PerpsError::Math))
}

/// Deposit SOL into the pool for tLP. Pool equity = balance - traders' unrealized PnL (signed);
/// shares are rounded down (in the pool's favour).
pub fn lp_deposit(ctx: Context<Lp>, amount: u64) -> Result<()> {
    let cfg = &ctx.accounts.config;
    require!(!cfg.pause_all, PerpsError::AllPaused);
    let p = cfg.params();
    let clock = Clock::get()?;
    let slot = clock.slot;
    // price the time since the last accrual at the utilisation before this deposit
    accrue(&mut ctx.accounts.pool, clock.unix_timestamp, &p)?;
    let pool = &ctx.accounts.pool;
    let supply = ctx.accounts.lp_mint.supply;
    let (upnl, _) = sum_unrealized(ctx.remaining_accounts, pool.active_oi_markets, slot, &p)?;
    let equity = (pool.balance as i128).checked_sub(upnl).ok_or(error!(PerpsError::Math))?;
    let shares = if supply == 0 {
        require!(amount >= MIN_FIRST_DEPOSIT_LAMPORTS, PerpsError::LpAmount);
        amount
    } else {
        require!(equity > 0, PerpsError::PoolInsolvent);
        to_u64_floor(m::mul_div_floor(amount as u128, supply as u128, equity as u128).map_err(math_err)?)?
    };
    require!(amount > 0 && shares > 0, PerpsError::LpAmount);

    anchor_lang::system_program::transfer(
        CpiContext::new(
            anchor_lang::solana_program::system_program::ID,
            anchor_lang::system_program::Transfer { from: ctx.accounts.lp.to_account_info(), to: ctx.accounts.pool.to_account_info() },
        ),
        amount,
    )?;
    let bump = [ctx.accounts.pool.bump];
    let seeds: [&[u8]; 2] = [POOL_SEED, &bump];
    token::mint_to(
        CpiContext::new_with_signer(
            token::ID,
            MintTo {
                mint: ctx.accounts.lp_mint.to_account_info(),
                to: ctx.accounts.lp_token.to_account_info(),
                authority: ctx.accounts.pool.to_account_info(),
            },
            &[&seeds],
        ),
        shares,
    )?;
    let pool = &mut ctx.accounts.pool;
    pool.balance = pool.balance.checked_add(amount).ok_or(error!(PerpsError::Math))?;
    emit!(LpDeposited { lp: ctx.accounts.lp.key(), amount, shares, equity: to_u64_floor(equity.max(0) as u128).unwrap_or(u64::MAX) });
    Ok(())
}

/// Burn tLP for SOL. Equity for withdrawals = balance - sum of positive per-market trader PnL
/// (losses owed to the pool are not counted until realized); amount rounded down. Only the
/// unlocked part of the pool (balance - locked notional) can leave (§3.6).
pub fn lp_withdraw(ctx: Context<Lp>, shares: u64) -> Result<()> {
    let cfg = &ctx.accounts.config;
    require!(!cfg.pause_all, PerpsError::AllPaused);
    let p = cfg.params();
    let clock = Clock::get()?;
    let slot = clock.slot;
    accrue(&mut ctx.accounts.pool, clock.unix_timestamp, &p)?;
    let pool = &ctx.accounts.pool;
    let supply = ctx.accounts.lp_mint.supply;
    require!(shares > 0 && shares <= supply, PerpsError::LpAmount);
    let (_, positive) = sum_unrealized(ctx.remaining_accounts, pool.active_oi_markets, slot, &p)?;
    let equity = (pool.balance as i128).checked_sub(positive).ok_or(error!(PerpsError::Math))?;
    require!(equity > 0, PerpsError::PoolInsolvent);
    let amount = to_u64_floor(m::mul_div_floor(shares as u128, equity as u128, supply as u128).map_err(math_err)?)?;
    require!(amount > 0, PerpsError::LpAmount);
    let unlocked = (pool.balance as u128).saturating_sub(pool.locked_notional);
    require!(amount as u128 <= unlocked, PerpsError::LpWithdrawLocked);

    token::burn(
        CpiContext::new(
            token::ID,
            Burn {
                mint: ctx.accounts.lp_mint.to_account_info(),
                from: ctx.accounts.lp_token.to_account_info(),
                authority: ctx.accounts.lp.to_account_info(),
            },
        ),
        shares,
    )?;
    move_lamports(&ctx.accounts.pool.to_account_info(), &ctx.accounts.lp.to_account_info(), amount)?;
    let pool = &mut ctx.accounts.pool;
    pool.balance -= amount;
    emit!(LpWithdrawn { lp: ctx.accounts.lp.key(), amount, shares, equity: to_u64_floor(equity as u128).unwrap_or(u64::MAX) });
    Ok(())
}
