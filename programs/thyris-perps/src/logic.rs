//! Shared bookkeeping: lamport moves, pool accounting, open interest, oracle reads.
//! All formulas come from `thyris_math`; this module only moves the results around.
use crate::error::PerpsError;
use crate::state::*;
use anchor_lang::prelude::*;
use thyris_math as m;

pub fn math_err(_: m::MathError) -> Error {
    error!(PerpsError::Math)
}

pub fn to_u64(v: u128) -> Result<u64> {
    u64::try_from(v).map_err(|_| error!(PerpsError::Math))
}

pub fn to_i64_sat(v: i128) -> i64 {
    v.clamp(i64::MIN as i128, i64::MAX as i128) as i64
}

/// Move lamports out of an account this program owns (or that was just credited) into any writable account.
pub fn move_lamports(from: &AccountInfo, to: &AccountInfo, amount: u64) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let have = from.lamports();
    require!(have >= amount, PerpsError::EscrowUnderfunded);
    **from.try_borrow_mut_lamports()? = have - amount;
    let to_have = to.lamports();
    **to.try_borrow_mut_lamports()? = to_have.checked_add(amount).ok_or(error!(PerpsError::Math))?;
    Ok(())
}

/// Close a program-owned account: every lamport goes to `dest`, data is released. Returns lamports moved.
pub fn close_account(info: &AccountInfo, dest: &AccountInfo) -> Result<u64> {
    require_keys_neq!(*info.key, *dest.key, PerpsError::WrongDestination);
    let amount = info.lamports();
    move_lamports(info, dest, amount)?;
    info.assign(&anchor_lang::solana_program::system_program::ID);
    info.resize(0)?;
    Ok(amount)
}

/// Create a program-owned PDA without a system-owned payer: allocate + assign via invoke_signed,
/// then fund it from a program-owned escrow. Used for positions (rent prepaid in the request escrow).
pub fn create_pda_from_escrow<'info>(
    target: &AccountInfo<'info>,
    escrow: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    space: usize,
    seeds: &[&[u8]],
    rent_lamports: u64,
) -> Result<()> {
    require!(*target.owner == anchor_lang::solana_program::system_program::ID && target.data_is_empty(), PerpsError::PositionMismatch);
    anchor_lang::system_program::allocate(
        CpiContext::new_with_signer(
            anchor_lang::solana_program::system_program::ID,
            anchor_lang::system_program::Allocate { account_to_allocate: target.clone() },
            &[seeds],
        ),
        space as u64,
    )?;
    let _ = system_program;
    anchor_lang::system_program::assign(
        CpiContext::new_with_signer(
            anchor_lang::solana_program::system_program::ID,
            anchor_lang::system_program::Assign { account_to_assign: target.clone() },
            &[seeds],
        ),
        &crate::ID,
    )?;
    let need = rent_lamports.saturating_sub(target.lamports());
    move_lamports(escrow, target, need)
}

/// Write an Anchor account (discriminator + Borsh) into raw account data.
pub fn write_account<T: AccountSerialize>(info: &AccountInfo, value: &T) -> Result<()> {
    let mut data = info.try_borrow_mut_data()?;
    let mut w: &mut [u8] = &mut data;
    value.try_serialize(&mut w)
}

/// Load an optional program account (positions may not exist).
pub fn load_optional<T: AccountDeserialize>(info: &AccountInfo) -> Result<Option<T>> {
    if *info.owner != crate::ID || info.data_is_empty() {
        return Ok(None);
    }
    let data = info.try_borrow_data()?;
    Ok(Some(T::try_deserialize(&mut &data[..])?))
}

/// Accrue the cumulative borrow index up to `now` at the current utilization.
pub fn accrue(pool: &mut Pool, now: i64, p: &m::Params) -> Result<()> {
    if now <= pool.last_accrual_ts {
        return Ok(());
    }
    let u = m::utilization_e9(pool.locked_notional, pool.balance as u128).map_err(math_err)?;
    let rate = m::borrow_rate_h_e9(u, p).map_err(math_err)?;
    let elapsed = (now - pool.last_accrual_ts) as u64;
    pool.borrow_index_x18 = m::accrue_borrow_index(pool.borrow_index_x18, rate, elapsed).map_err(math_err)?;
    pool.last_accrual_ts = now;
    Ok(())
}

/// Book a cash flow into the pool. `pool_delta` is what entered (+) or left (-) the pool account,
/// fees included; the treasury's share of `fees` is carved out of it. Returns (pool_fee, treasury_fee).
pub fn settle_pool(pool: &mut Pool, pool_delta: i128, fees: u128, bad_debt: u128, p: &m::Params) -> Result<(u64, u64)> {
    let (to_pool, to_treasury) = m::split_fee(fees, p).map_err(math_err)?;
    let new_balance = (pool.balance as i128)
        .checked_add(pool_delta)
        .and_then(|b| b.checked_sub(to_treasury as i128))
        .ok_or(error!(PerpsError::Math))?;
    require!(new_balance >= 0, PerpsError::PoolInsolvent);
    pool.balance = u64::try_from(new_balance).map_err(|_| error!(PerpsError::Math))?;
    pool.treasury_accrued = pool.treasury_accrued.checked_add(to_u64(to_treasury)?).ok_or(error!(PerpsError::Math))?;
    pool.fees_pool_total = pool.fees_pool_total.saturating_add(to_u64(to_pool)?);
    pool.fees_treasury_total = pool.fees_treasury_total.saturating_add(to_u64(to_treasury)?);
    pool.bad_debt_total = pool.bad_debt_total.saturating_add(to_u64(bad_debt).unwrap_or(u64::MAX));
    Ok((to_u64(to_pool)?, to_u64(to_treasury)?))
}

/// Update market OI and the pool-wide locked notional, net exposure and active-market count.
pub fn apply_oi(market: &mut Market, pool: &mut Pool, side: Side, add: (u128, u128), sub: (u128, u128), positions_delta: i32) -> Result<()> {
    let had = market.has_oi();
    let before_abs = market.oi_long.abs_diff(market.oi_short);
    let (size, oi) = match side {
        Side::Long => (&mut market.size_long, &mut market.oi_long),
        Side::Short => (&mut market.size_short, &mut market.oi_short),
    };
    *size = size.checked_add(add.0).and_then(|v| v.checked_sub(sub.0)).ok_or(error!(PerpsError::Math))?;
    *oi = oi.checked_add(add.1).and_then(|v| v.checked_sub(sub.1)).ok_or(error!(PerpsError::Math))?;
    market.open_positions = (market.open_positions as i64 + positions_delta as i64).max(0) as u32;
    let after_abs = market.oi_long.abs_diff(market.oi_short);
    pool.abs_net_exposure = pool
        .abs_net_exposure
        .checked_sub(before_abs)
        .and_then(|v| v.checked_add(after_abs))
        .ok_or(error!(PerpsError::Math))?;
    pool.locked_notional = pool
        .locked_notional
        .checked_add(add.1)
        .and_then(|v| v.checked_sub(sub.1))
        .ok_or(error!(PerpsError::Math))?;
    let has = market.has_oi();
    if !had && has {
        pool.active_oi_markets += 1;
    } else if had && !has {
        pool.active_oi_markets = pool.active_oi_markets.saturating_sub(1);
    }
    Ok(())
}

/// Oracle read at `slot` (TWAP over the window, depth_safe = min(spot, twap) depth). Err when no history.
pub fn read_oracle(buf: &PriceBuffer, slot: u64, p: &m::Params) -> Result<m::OracleRead> {
    m::read_oracle(buf.iter_newest(), slot, p).map_err(math_err)?.ok_or(error!(PerpsError::NoOracle))
}

/// Pay out a (partial) close: the position holds `slice_collateral` for this slice.
/// pool_delta >= 0: position -> pool (pool_delta) and position -> vault (payout).
/// pool_delta < 0: position -> vault (slice collateral) and pool -> vault (-pool_delta).
pub fn pay_close(position: &AccountInfo, pool: &AccountInfo, vault: &AccountInfo, slice_collateral: u64, r: &m::CloseResult) -> Result<()> {
    let payout = to_u64(r.payout)?;
    if r.pool_delta >= 0 {
        move_lamports(position, pool, to_u64(r.pool_delta as u128)?)?;
        move_lamports(position, vault, payout)
    } else {
        move_lamports(position, vault, slice_collateral)?;
        move_lamports(pool, vault, to_u64(r.pool_delta.unsigned_abs())?)
    }
}

/// Read a PriceBuffer from a raw account (owner + discriminator checked), zero-copy.
pub fn price_buffer_ref<'a>(info: &'a AccountInfo) -> Result<core::cell::Ref<'a, PriceBuffer>> {
    require_keys_eq!(*info.owner, crate::ID, PerpsError::BadMarketList);
    let data = info.try_borrow_data()?;
    let disc = <PriceBuffer as Discriminator>::DISCRIMINATOR;
    let size = core::mem::size_of::<PriceBuffer>();
    require!(data.len() >= disc.len() + size && &data[..disc.len()] == disc, PerpsError::BadMarketList);
    Ok(core::cell::Ref::map(data, |d| bytemuck::from_bytes::<PriceBuffer>(&d[disc.len()..disc.len() + size])))
}

/// Mark price for valuations that must not fail: TWAP when the history covers the window,
/// otherwise the latest sample. Err only when the buffer is empty.
pub fn mark_price(buf: &PriceBuffer, slot: u64, p: &m::Params) -> Result<(u128, u64)> {
    match m::twap(buf.iter_newest(), slot, p.twap_window_slots).map_err(math_err)? {
        Some(t) => Ok((t.price_x18, t.depth)),
        None => buf.latest().map(|s| (s.price_x18(), s.depth)).ok_or(error!(PerpsError::NoOracle)),
    }
}

/// Aggregate traders' unrealized PnL over `pairs` of (market, price_buffer) remaining accounts.
/// Requires every market with open interest exactly once, sorted by key.
/// Returns (signed sum, sum of positive per-market PnL).
pub fn sum_unrealized(remaining: &[AccountInfo], active_oi_markets: u32, slot: u64, p: &m::Params) -> Result<(i128, i128)> {
    require!(remaining.len() == 2 * active_oi_markets as usize, PerpsError::BadMarketList);
    let mut last: Option<Pubkey> = None;
    let mut signed: i128 = 0;
    let mut positive: i128 = 0;
    for pair in remaining.chunks(2) {
        let (mi, bi) = (&pair[0], &pair[1]);
        require_keys_eq!(*mi.owner, crate::ID, PerpsError::BadMarketList);
        let market = {
            let data = mi.try_borrow_data()?;
            Market::try_deserialize(&mut &data[..])?
        };
        require!(market.has_oi(), PerpsError::BadMarketList);
        if let Some(l) = last {
            require!(mi.key.to_bytes() > l.to_bytes(), PerpsError::BadMarketList);
        }
        last = Some(*mi.key);
        require_keys_eq!(*bi.key, market.price_buffer, PerpsError::BadMarketList);
        let buf = price_buffer_ref(bi)?;
        let (price, _) = mark_price(&buf, slot, p)?;
        let u = market.unrealized_pnl(price)?;
        signed = signed.checked_add(u).ok_or(error!(PerpsError::Math))?;
        positive = positive.checked_add(u.max(0)).ok_or(error!(PerpsError::Math))?;
    }
    Ok((signed, positive))
}
