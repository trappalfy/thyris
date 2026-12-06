use crate::constants::*;
use crate::error::PerpsError;
use crate::events::*;
use crate::logic::*;
use crate::state::*;
use crate::instructions::market::live_sample;
use crate::vault_view::read_vault;
use anchor_lang::prelude::*;
use thyris_math as m;

#[derive(Accounts)]
pub struct Fulfill<'info> {
    /// Anyone (keeper). Pays only the transaction fee.
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [POOL_SEED], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(
        mut,
        address = request.market @ PerpsError::MarketMismatch,
        has_one = price_buffer @ PerpsError::MarketMismatch,
        has_one = pump_pool @ PerpsError::MarketMismatch,
        has_one = base_vault @ PerpsError::MarketMismatch,
        has_one = quote_vault @ PerpsError::MarketMismatch
    )]
    pub market: Box<Account<'info, Market>>,
    pub price_buffer: AccountLoader<'info, PriceBuffer>,
    #[account(mut)]
    pub request: Box<Account<'info, Request>>,
    /// CHECK: == request.position; created here for a new position, otherwise deserialized and checked
    #[account(mut, address = request.position @ PerpsError::PositionMismatch)]
    pub position: UncheckedAccount<'info>,
    /// CHECK: == request.vault; the only place refunds, payouts and rents go
    #[account(mut, address = request.vault @ PerpsError::WrongDestination)]
    pub vault: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: == market.pump_pool; live spot for the fill price (H2), decoded read-only
    pub pump_pool: UncheckedAccount<'info>,
    /// CHECK: == market.base_vault
    pub base_vault: UncheckedAccount<'info>,
    /// CHECK: == market.quote_vault
    pub quote_vault: UncheckedAccount<'info>,
}

/// RequestRefunded reasons (1 expired and 3 cancelled come from request.rs).
pub const R_SLIPPAGE: u8 = 0;
pub const R_MARKET: u8 = 2;
pub const R_RECOVERY: u8 = 4;
pub const R_POSITION_GONE: u8 = 5;
/// a new market would exceed max_active_oi_markets (H1)
pub const R_MARKET_CAP: u8 = 6;
/// the vault was closed after the request (M1)
pub const R_VAULT_CLOSED: u8 = 7;
/// increase of a position whose PnL is at its profit cap (L2)
pub const R_AT_PROFIT_CAP: u8 = 8;

fn refund(ctx: &Context<Fulfill>, reason: u8) -> Result<()> {
    let r = &ctx.accounts.request;
    let (key, vault, kind) = (r.key(), r.vault, r.kind);
    let refunded = close_account(&r.to_account_info(), &ctx.accounts.vault.to_account_info())?;
    emit!(RequestRefunded { request: key, vault, kind, refunded, reason });
    Ok(())
}

/// Keeper fills a request (§3.3). Market opens and closes fill at the worse of live spot and TWAP for
/// the trader (H2); MIN_DELAY <= age <= TTL; a slippage failure refunds the vault. Limit opens fire
/// when the worse of spot and TWAP reaches the level and fill at the level.
pub fn fulfill(ctx: Context<Fulfill>) -> Result<()> {
    let clock = Clock::get()?;
    let slot = clock.slot;
    let p = ctx.accounts.config.params();
    let req = &ctx.accounts.request;
    require!(slot >= req.created_slot.saturating_add(p.min_delay_slots), PerpsError::TooEarly);
    if req.kind.has_ttl() {
        require!(slot <= req.created_slot.saturating_add(p.request_ttl_slots), PerpsError::RequestExpired);
    }
    let rent_req = Rent::get()?.minimum_balance(REQUEST_SPACE);
    let needed = rent_req
        .checked_add(req.collateral)
        .and_then(|v| v.checked_add(req.rent_reserve))
        .ok_or(error!(PerpsError::Math))?;
    require!(req.to_account_info().lamports() >= needed, PerpsError::EscrowUnderfunded);
    accrue(&mut ctx.accounts.pool, clock.unix_timestamp, &p)?;
    if req.kind.is_open() {
        fill_open(ctx, slot, &p)
    } else {
        fill_close(ctx, slot, &p)
    }
}

fn fill_open(ctx: Context<Fulfill>, slot: u64, p: &m::Params) -> Result<()> {
    let cfg = &ctx.accounts.config;
    require!(!cfg.pause_all, PerpsError::AllPaused);
    require!(!cfg.pause_opens, PerpsError::OpensPaused);
    match ctx.accounts.market.status {
        MarketStatus::Active => {}
        MarketStatus::ReduceOnly => return err!(PerpsError::MarketStatus),
        MarketStatus::Settling | MarketStatus::Delisted => return refund(&ctx, R_MARKET),
    }
    let vault = read_vault(&ctx.accounts.vault.to_account_info())?;
    if vault.recovery_active {
        return refund(&ctx, R_RECOVERY);
    }
    if vault.closed {
        return refund(&ctx, R_VAULT_CLOSED);
    }
    let live = live_sample(
        &ctx.accounts.market,
        &ctx.accounts.pump_pool.to_account_info(),
        &ctx.accounts.base_vault.to_account_info(),
        &ctx.accounts.quote_vault.to_account_info(),
        slot,
    )
    .ok_or(error!(PerpsError::OracleNotReady))?;
    let o = {
        let buf = ctx.accounts.price_buffer.load()?;
        read_oracle(&buf, slot, p)?
    }
    .with_spot(live, p)
    .map_err(math_err)?;
    require!(o.open_ok(), PerpsError::OracleNotReady);
    let req = (**ctx.accounts.request).clone();
    let side: m::Side = req.side.into();
    let (spot, twap) = (Some(live.price_x18), o.twap.price_x18);
    let fill = if req.kind == RequestKind::LimitOpen {
        m::trigger_fill(side, m::TriggerKind::LimitOpen, spot, twap, req.price_x18).ok_or(error!(PerpsError::NotTriggered))?
    } else {
        let fill = m::fill_price(side, true, spot, twap);
        if !m::within_slippage(side, true, fill, req.price_x18) {
            return refund(&ctx, R_SLIPPAGE);
        }
        fill
    };
    // H1: a market without open interest may become active only below the cap (checked after the
    // trigger so nobody can cancel a resting limit order with it)
    if !ctx.accounts.market.has_oi() && ctx.accounts.pool.active_oi_markets as u64 >= p.max_active_oi_markets {
        return refund(&ctx, R_MARKET_CAP);
    }
    let depth = o.depth_safe;
    let l_max = m::max_leverage(depth, p);
    let market = &ctx.accounts.market;
    let pool = &ctx.accounts.pool;
    let lim = m::check_open_limits(
        side,
        req.collateral,
        req.leverage,
        l_max,
        depth,
        pool.balance as i128,
        market.oi_long,
        market.oi_short,
        pool.abs_net_exposure,
        p,
    )
    .map_err(math_err)?;
    match lim.error {
        None => {}
        Some(m::LimitError::BelowMinCollateral) | Some(m::LimitError::AboveMaxCollateral) => return err!(PerpsError::CollateralOutOfBounds),
        Some(m::LimitError::LeverageTooHigh) => return err!(PerpsError::LeverageTooHigh),
        Some(_) => return err!(PerpsError::LimitExceeded),
    }

    let position_info = ctx.accounts.position.to_account_info();
    let request_info = ctx.accounts.request.to_account_info();
    let pool_info = ctx.accounts.pool.to_account_info();
    let existing: Option<Position> = load_optional(&position_info)?;
    if existing.is_none() && req.kind == RequestKind::Increase {
        // the position was closed or liquidated after the request: nothing to increase
        return refund(&ctx, R_POSITION_GONE);
    }
    let (pos, added, fees_open, impact, borrow_settled, increased) = match existing {
        Some(mut pos) => {
            require!(pos.vault == req.vault && pos.market == req.market && pos.side == req.side, PerpsError::PositionMismatch);
            // L2: new margin must not lift the cap over profit the position already has
            if m::at_profit_cap(&pos.to_math(), fill, p).map_err(math_err)? {
                return refund(&ctx, R_AT_PROFIT_CAP);
            }
            let inc = m::compute_increase(&pos.to_math(), req.collateral, req.leverage, fill, depth, ctx.accounts.pool.borrow_index_x18, p)
                .map_err(math_err)?;
            require!(inc.open.size > 0, PerpsError::SizeTooSmall);
            // escrow -> pool: open + impact fees; escrow -> position: c of the slice; position -> pool: settled borrow
            move_lamports(&request_info, &pool_info, to_u64(inc.open.open_fee + inc.open.impact_fee)?)?;
            move_lamports(&request_info, &position_info, to_u64(inc.open.collateral)?)?;
            move_lamports(&position_info, &pool_info, to_u64(inc.borrow_settled)?)?;
            pos.apply_math(&inc.next)?;
            pos.l_max = l_max as u8;
            if req.tp_x18 > 0 {
                pos.tp_x18 = req.tp_x18;
            }
            if req.sl_x18 > 0 {
                pos.sl_x18 = req.sl_x18;
            }
            if req.tp_x18 > 0 || req.sl_x18 > 0 {
                pos.tp_sl_slot = slot;
            }
            pos.updated_slot = slot;
            (pos, inc.open, inc.open.open_fee, inc.open.impact_fee, inc.borrow_settled, true)
        }
        None => {
            let o2 = m::compute_open(req.collateral, req.leverage, fill, depth, p).map_err(math_err)?;
            require!(o2.size > 0, PerpsError::SizeTooSmall);
            let rent_pos = Rent::get()?.minimum_balance(POSITION_SPACE);
            require!(req.rent_reserve >= rent_pos, PerpsError::EscrowUnderfunded);
            let side_seed = [req.side.seed()];
            let bump = [req.position_bump];
            let seeds: [&[u8]; 5] = [POSITION_SEED, req.vault.as_ref(), req.market.as_ref(), &side_seed, &bump];
            create_pda_from_escrow(&position_info, &request_info, &ctx.accounts.system_program.to_account_info(), POSITION_SPACE, &seeds, rent_pos)?;
            move_lamports(&request_info, &pool_info, to_u64(o2.open_fee + o2.impact_fee)?)?;
            move_lamports(&request_info, &position_info, to_u64(o2.collateral)?)?;
            let pos = Position {
                vault: req.vault,
                owner_wallet: req.owner_wallet,
                market: req.market,
                side: req.side,
                size: o2.size,
                entry_price_x18: fill,
                collateral: to_u64(o2.collateral)?,
                initial_collateral: req.collateral,
                entry_notional: o2.entry_notional,
                borrow_index_x18: ctx.accounts.pool.borrow_index_x18,
                l_max: l_max as u8,
                tp_x18: req.tp_x18,
                sl_x18: req.sl_x18,
                opened_slot: slot,
                updated_slot: slot,
                bump: req.position_bump,
                tp_sl_slot: if req.tp_x18 > 0 || req.sl_x18 > 0 { slot } else { 0 },
            };
            (pos, o2, o2.open_fee, o2.impact_fee, 0, false)
        }
    };
    write_account(&position_info, &pos)?;
    let fees = fees_open + impact + borrow_settled;
    settle_pool(&mut ctx.accounts.pool, fees as i128, fees, 0, p)?;
    apply_oi(
        &mut ctx.accounts.market,
        &mut ctx.accounts.pool,
        req.side,
        (added.size, added.entry_notional),
        (0, 0),
        if increased { 0 } else { 1 },
    )?;
    ctx.accounts.market.l_max = l_max as u8;
    emit!(PositionOpened {
        position: position_info.key(),
        vault: req.vault,
        market: req.market,
        side: req.side,
        request: request_info.key(),
        increased,
        price_x18: fill,
        size_added: added.size,
        size: pos.size,
        collateral: pos.collateral,
        open_fee: to_u64(fees_open)?,
        impact_fee: to_u64(impact)?,
        borrow_settled: to_u64(borrow_settled)?,
        l_max: l_max as u8,
    });
    // the rest of the escrow (request rent, unused position rent) goes back to the vault
    close_account(&request_info, &ctx.accounts.vault.to_account_info())?;
    Ok(())
}

fn fill_close(ctx: Context<Fulfill>, slot: u64, p: &m::Params) -> Result<()> {
    require!(ctx.accounts.market.status != MarketStatus::Delisted, PerpsError::MarketStatus);
    let position_info = ctx.accounts.position.to_account_info();
    let request_info = ctx.accounts.request.to_account_info();
    let pool_info = ctx.accounts.pool.to_account_info();
    let vault_info = ctx.accounts.vault.to_account_info();
    let req = (**ctx.accounts.request).clone();
    let mut pos: Position = match load_optional(&position_info)? {
        Some(pos) => pos,
        // liquidated or auto-closed in the meantime
        None => return refund(&ctx, R_POSITION_GONE),
    };
    require!(pos.vault == req.vault && pos.market == req.market && pos.side == req.side, PerpsError::PositionMismatch);
    if pos.opened_slot != req.position_opened_slot {
        // L3: the position the request was made for is gone; this one opened later on the same PDA
        return refund(&ctx, R_POSITION_GONE);
    }
    // H2: the worse of live spot and TWAP; no readable pool (or no fresh read) -> TWAP, closes never block
    let live = live_sample(
        &ctx.accounts.market,
        &ctx.accounts.pump_pool.to_account_info(),
        &ctx.accounts.base_vault.to_account_info(),
        &ctx.accounts.quote_vault.to_account_info(),
        slot,
    );
    let o = {
        let buf = ctx.accounts.price_buffer.load()?;
        read_oracle(&buf, slot, p)?
    };
    let o = match live {
        Some(s) => o.with_spot(s, p).map_err(math_err)?,
        None => o,
    };
    let fill = m::fill_price(pos.side.into(), false, live.map(|s| s.price_x18), o.twap.price_x18);
    if !m::within_slippage(pos.side.into(), false, fill, req.price_x18) {
        return refund(&ctx, R_SLIPPAGE);
    }
    let fraction = if req.kind == RequestKind::Decrease { req.fraction_e9 } else { FULL_E9 };
    let d = m::compute_decrease(&pos.to_math(), fraction as u128, fill, o.depth_safe, ctx.accounts.pool.borrow_index_x18, p).map_err(math_err)?;
    let slice_c = to_u64(d.slice_pos.collateral)?;
    pay_close(&position_info, &pool_info, &vault_info, slice_c, &d.slice)?;
    settle_pool(&mut ctx.accounts.pool, d.slice.pool_delta, d.slice.fees, d.slice.bad_debt, p)?;
    let closing = d.next.is_none();
    apply_oi(
        &mut ctx.accounts.market,
        &mut ctx.accounts.pool,
        pos.side,
        (0, 0),
        (d.slice_pos.size, d.slice_pos.entry_notional),
        if closing { -1 } else { 0 },
    )?;
    let size_left = d.next.map(|n| n.size).unwrap_or(0);
    emit!(PositionClosed {
        position: position_info.key(),
        vault: pos.vault,
        market: pos.market,
        side: pos.side,
        reason: if closing { 0 } else { 1 },
        price_x18: fill,
        size_closed: d.slice_pos.size,
        size_left,
        pnl: to_i64_sat(d.slice.pnl),
        payout: to_u64(d.slice.payout)?,
        fees: to_u64(d.slice.fees)?,
        borrow: to_u64(d.slice.borrow)?,
        bad_debt: to_u64(d.slice.bad_debt)?,
    });
    match d.next {
        None => {
            close_account(&position_info, &vault_info)?;
        }
        Some(next) => {
            pos.apply_math(&next)?;
            pos.updated_slot = slot;
            write_account(&position_info, &pos)?;
        }
    }
    close_account(&request_info, &vault_info)?;
    Ok(())
}
