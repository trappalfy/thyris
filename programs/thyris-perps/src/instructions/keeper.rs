use crate::constants::*;
use crate::error::PerpsError;
use crate::events::*;
use crate::instructions::market::live_sample;
use crate::logic::*;
use crate::state::*;
use anchor_lang::prelude::*;
use thyris_math as m;

/// Accounts of `liquidate` (auto_close adds the PumpSwap accounts, see `AutoClose`).
/// Allowed while paused and in every market status: closing must never be blocked.
#[derive(Accounts)]
pub struct KeeperPosition<'info> {
    /// Liquidator / keeper. Receives the liquidation reward.
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [POOL_SEED], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, has_one = price_buffer @ PerpsError::MarketMismatch)]
    pub market: Box<Account<'info, Market>>,
    pub price_buffer: AccountLoader<'info, PriceBuffer>,
    #[account(mut, has_one = market @ PerpsError::PositionMismatch, has_one = vault @ PerpsError::WrongDestination)]
    pub position: Box<Account<'info, Position>>,
    /// CHECK: == position.vault (has_one); the only destination of payouts and the position rent
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,
}

/// Permissionless liquidation at the TWAP when E < mmr * notional (§3.4).
/// The liquidator gets LIQ_REWARD of the exit notional (out of the collateral first, the pool covers
/// the rest); the remaining collateral goes to the pool; a shortfall is the pool's bad debt.
/// The position's rent goes back to the vault.
pub fn liquidate(ctx: Context<KeeperPosition>) -> Result<()> {
    let clock = Clock::get()?;
    let slot = clock.slot;
    let p = ctx.accounts.config.params();
    accrue(&mut ctx.accounts.pool, clock.unix_timestamp, &p)?;
    let o = {
        let buf = ctx.accounts.price_buffer.load()?;
        read_oracle(&buf, slot, &p)?
    };
    let price = o.twap.price_x18;
    let pos = (**ctx.accounts.position).clone();
    let mp = pos.to_math();
    let index = ctx.accounts.pool.borrow_index_x18;
    let eq = m::equity(&mp, price, index, pos.l_max as u64, &p).map_err(math_err)?;
    require!(eq.liquidatable, PerpsError::NotLiquidatable);
    let lq = m::compute_liquidation(&mp, price, index, &p).map_err(math_err)?;

    let position_info = ctx.accounts.position.to_account_info();
    let pool_info = ctx.accounts.pool.to_account_info();
    let keeper_info = ctx.accounts.keeper.to_account_info();
    let reward = to_u64(lq.reward)?;
    let from_position = reward.min(pos.collateral);
    move_lamports(&position_info, &keeper_info, from_position)?;
    move_lamports(&pool_info, &keeper_info, reward - from_position)?;
    move_lamports(&position_info, &pool_info, pos.collateral - from_position)?;
    settle_pool(&mut ctx.accounts.pool, lq.pool_delta, lq.fees, lq.bad_debt, &p)?;
    apply_oi(&mut ctx.accounts.market, &mut ctx.accounts.pool, pos.side, (0, 0), (pos.size, pos.entry_notional), -1)?;
    let returned = close_account(&position_info, &ctx.accounts.vault.to_account_info())?;
    emit!(PositionLiquidated {
        position: position_info.key(),
        vault: pos.vault,
        market: pos.market,
        side: pos.side,
        liquidator: keeper_info.key(),
        price_x18: price,
        size: pos.size,
        collateral: pos.collateral,
        reward,
        fees: to_u64(lq.fees)?,
        bad_debt: to_u64(lq.bad_debt)?,
        returned,
    });
    Ok(())
}

/// auto_close: the keeper accounts plus the market's PumpSwap accounts for the live spot (H2).
#[derive(Accounts)]
pub struct AutoClose<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [POOL_SEED], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(
        mut,
        has_one = price_buffer @ PerpsError::MarketMismatch,
        has_one = pump_pool @ PerpsError::MarketMismatch,
        has_one = base_vault @ PerpsError::MarketMismatch,
        has_one = quote_vault @ PerpsError::MarketMismatch
    )]
    pub market: Box<Account<'info, Market>>,
    pub price_buffer: AccountLoader<'info, PriceBuffer>,
    #[account(mut, has_one = market @ PerpsError::PositionMismatch, has_one = vault @ PerpsError::WrongDestination)]
    pub position: Box<Account<'info, Position>>,
    /// CHECK: == position.vault (has_one); the only destination of payouts and the position rent
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: == market.pump_pool, decoded read-only
    pub pump_pool: UncheckedAccount<'info>,
    /// CHECK: == market.base_vault
    pub base_vault: UncheckedAccount<'info>,
    /// CHECK: == market.quote_vault
    pub quote_vault: UncheckedAccount<'info>,
}

pub const REASON_TP: u8 = 2;
pub const REASON_SL: u8 = 3;
pub const REASON_PROFIT_CAP: u8 = 4;
pub const REASON_SETTLED: u8 = 5;

/// Permissionless keeper close (§3.6, §3.7, TP/SL):
/// - market Settling (or Delisted): close at the TWAP (last sample if the window is not covered);
/// - profit cap hit on the TWAP (PnL >= MAX_PROFIT_MULT * c0): close at the worse of spot and TWAP,
///   payout capped;
/// - stop loss crossed by the TWAP: close at the worse of spot and TWAP; take profit reached by the
///   worse of spot and TWAP: close at the level (H2). Not in the slot TP/SL were set.
/// A liquidatable position must go through `liquidate`.
pub fn auto_close(ctx: Context<AutoClose>) -> Result<()> {
    let clock = Clock::get()?;
    let slot = clock.slot;
    let p = ctx.accounts.config.params();
    accrue(&mut ctx.accounts.pool, clock.unix_timestamp, &p)?;
    let pos = (**ctx.accounts.position).clone();
    let mp = pos.to_math();
    let side: m::Side = pos.side.into();
    let index = ctx.accounts.pool.borrow_index_x18;
    let settling = matches!(ctx.accounts.market.status, MarketStatus::Settling | MarketStatus::Delisted);

    let (reason, fill, depth) = if settling {
        let buf = ctx.accounts.price_buffer.load()?;
        let (price, depth) = mark_price(&buf, slot, &p)?;
        (REASON_SETTLED, price, depth)
    } else {
        let live = live_sample(
            &ctx.accounts.market,
            &ctx.accounts.pump_pool.to_account_info(),
            &ctx.accounts.base_vault.to_account_info(),
            &ctx.accounts.quote_vault.to_account_info(),
            slot,
        );
        let o = {
            let buf = ctx.accounts.price_buffer.load()?;
            read_oracle(&buf, slot, &p)?
        };
        let o = match live {
            Some(s) => o.with_spot(s, &p).map_err(math_err)?,
            None => o,
        };
        let (spot, twap) = (live.map(|s| s.price_x18), o.twap.price_x18);
        // liquidation and the profit cap are judged on the TWAP
        let eq = m::equity(&mp, twap, index, pos.l_max as u64, &p).map_err(math_err)?;
        require!(!eq.liquidatable, PerpsError::UseLiquidate);
        let level = |l: u128, k: m::TriggerKind| if l > 0 { m::trigger_fill(side, k, spot, twap, l) } else { None };
        let sl = level(pos.sl_x18, m::TriggerKind::StopLoss);
        let tp = level(pos.tp_x18, m::TriggerKind::TakeProfit);
        if eq.profit_cap_hit {
            (REASON_PROFIT_CAP, m::fill_price(side, false, spot, twap), o.depth_safe)
        } else if sl.is_some() || tp.is_some() {
            // set_tp_sl + auto_close in one slot would pick the fill price after seeing it
            require!(slot > pos.tp_sl_slot, PerpsError::TriggerJustSet);
            match (sl, tp) {
                (Some(px), _) => (REASON_SL, px, o.depth_safe),
                (None, Some(px)) => (REASON_TP, px, o.depth_safe),
                _ => unreachable!(),
            }
        } else {
            return err!(PerpsError::NothingToClose);
        }
    };

    let r = m::compute_close(&mp, fill, depth, index, &p).map_err(math_err)?;
    let position_info = ctx.accounts.position.to_account_info();
    let pool_info = ctx.accounts.pool.to_account_info();
    let vault_info = ctx.accounts.vault.to_account_info();
    pay_close(&position_info, &pool_info, &vault_info, pos.collateral, &r)?;
    settle_pool(&mut ctx.accounts.pool, r.pool_delta, r.fees, r.bad_debt, &p)?;
    apply_oi(&mut ctx.accounts.market, &mut ctx.accounts.pool, pos.side, (0, 0), (pos.size, pos.entry_notional), -1)?;
    close_account(&position_info, &vault_info)?;
    emit!(PositionClosed {
        position: position_info.key(),
        vault: pos.vault,
        market: pos.market,
        side: pos.side,
        reason,
        price_x18: fill,
        size_closed: pos.size,
        size_left: 0,
        pnl: to_i64_sat(r.pnl),
        payout: to_u64(r.payout)?,
        fees: to_u64(r.fees)?,
        borrow: to_u64(r.borrow)?,
        bad_debt: to_u64(r.bad_debt)?,
    });
    Ok(())
}
