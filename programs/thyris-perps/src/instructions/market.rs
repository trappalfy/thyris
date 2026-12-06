use crate::constants::*;
use crate::error::PerpsError;
use crate::events::*;
use crate::logic::*;
use crate::pumpswap::{self, PoolView};
use crate::state::*;
use anchor_lang::prelude::*;
use thyris_math as m;

#[derive(Accounts)]
pub struct ListMarket<'info> {
    /// config.lister (the keeper) or config.admin: the warm-up and volume rules are checked off chain (D9)
    #[account(mut, constraint = payer.key() == config.lister || payer.key() == config.admin @ PerpsError::NotLister)]
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: base mint, validated in the handler (program, authorities, extensions)
    pub token_mint: UncheckedAccount<'info>,
    #[account(init, payer = payer, space = 8 + Market::INIT_SPACE, seeds = [MARKET_SEED, token_mint.key().as_ref()], bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(init, payer = payer, space = PRICE_BUFFER_SPACE, seeds = [PRICES_SEED, market.key().as_ref()], bump)]
    pub price_buffer: AccountLoader<'info, PriceBuffer>,
    /// CHECK: PumpSwap pool, validated in the handler (owner, layout, canonical PDA, WSOL quote, not mayhem)
    pub pump_pool: UncheckedAccount<'info>,
    /// CHECK: must equal pool.pool_base_token_account
    pub base_vault: UncheckedAccount<'info>,
    /// CHECK: must equal pool.pool_quote_token_account
    pub quote_vault: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Spot sample read from the PumpSwap accounts stored in `market` (the caller checks the keys with
/// has_one). None when they no longer form a readable pool: unclear layout, changed mints or vaults,
/// mayhem, or bad token accounts. Used by fills (H2): opens need it, closes fall back to the TWAP.
pub fn live_sample(market: &Market, pool_info: &AccountInfo, base_vault: &AccountInfo, quote_vault: &AccountInfo, slot: u64) -> Option<m::Sample> {
    let v = pumpswap::parse_pool(pool_info)?;
    let same = v.layout_clear
        && v.base_mint == market.token_mint
        && v.quote_mint == pumpswap::WSOL_MINT
        && v.base_vault == market.base_vault
        && v.quote_vault == market.quote_vault
        && !v.is_mayhem;
    if !same {
        return None;
    }
    let r = read_reserves(pool_info, &v, base_vault, quote_vault, &market.token_mint, &market.token_program)?;
    Some(m::Sample { slot, price_x18: r.price_x18, depth: r.depth })
}

/// Reserves read from the pool and both vaults. None = the accounts no longer form a valid pool.
fn read_reserves(pool_info: &AccountInfo, v: &PoolView, base_vault: &AccountInfo, quote_vault: &AccountInfo, token_mint: &Pubkey, token_program: &Pubkey) -> Option<m::Reserves> {
    let base = pumpswap::vault_amount(base_vault, token_mint, pool_info.key, token_program)?;
    let quote = pumpswap::vault_amount(quote_vault, &pumpswap::WSOL_MINT, pool_info.key, &pumpswap::TOKEN_PROGRAM_ID)?;
    m::pumpswap_reserves(quote, base, v.virtual_quote_reserves, v.protocol_fees, v.creator_fees).ok()
}

/// Listing of a canonical WSOL PumpSwap pool with Q_real >= LIST_MIN_QUOTE, by the lister or the admin.
/// The "30 min after migration" and "volume in the last hour" rules are checked off chain by the keeper.
pub fn list_market(ctx: Context<ListMarket>) -> Result<()> {
    let cfg = &ctx.accounts.config;
    require!(!cfg.pause_all, PerpsError::AllPaused);
    let p = cfg.params();
    let pool_info = ctx.accounts.pump_pool.to_account_info();
    let v = pumpswap::parse_pool(&pool_info).ok_or(error!(PerpsError::InvalidPool))?;
    require!(v.layout_clear, PerpsError::PoolLayoutUnclear);
    require_keys_eq!(v.quote_mint, pumpswap::WSOL_MINT, PerpsError::QuoteNotWsol);
    require_keys_eq!(v.base_mint, ctx.accounts.token_mint.key(), PerpsError::MarketMismatch);
    require!(!v.is_mayhem, PerpsError::MayhemPool);
    require!(pumpswap::is_canonical(pool_info.key, &v), PerpsError::NotCanonicalPool);
    require_keys_eq!(v.base_vault, ctx.accounts.base_vault.key(), PerpsError::InvalidPoolVault);
    require_keys_eq!(v.quote_vault, ctx.accounts.quote_vault.key(), PerpsError::InvalidPoolVault);
    let mint = pumpswap::check_mint(&ctx.accounts.token_mint.to_account_info()).ok_or(error!(PerpsError::InvalidMint))?;
    let r = read_reserves(
        &pool_info,
        &v,
        &ctx.accounts.base_vault.to_account_info(),
        &ctx.accounts.quote_vault.to_account_info(),
        &v.base_mint,
        &mint.token_program,
    )
    .ok_or(error!(PerpsError::InvalidPoolVault))?;
    require!(r.depth >= p.list_min_quote_lamports, PerpsError::ListingLiquidityTooLow);

    let slot = Clock::get()?.slot;
    let l_max = m::max_leverage(r.depth, &p) as u8;
    let market_key = ctx.accounts.market.key();
    let market = &mut ctx.accounts.market;
    market.token_mint = v.base_mint;
    market.token_program = mint.token_program;
    market.pump_pool = *pool_info.key;
    market.base_vault = v.base_vault;
    market.quote_vault = v.quote_vault;
    market.price_buffer = ctx.accounts.price_buffer.key();
    market.decimals = mint.decimals;
    market.l_max = l_max;
    market.status = MarketStatus::Active;
    market.admin_reduce_only = false;
    market.listed_slot = slot;
    market.status_slot = slot;
    market.bump = ctx.bumps.market;

    let mut buf = ctx.accounts.price_buffer.load_init()?;
    buf.market = market_key;
    buf.push(PriceSample::new(slot, r.price_x18, r.depth));

    emit!(MarketListed {
        market: market_key,
        token_mint: v.base_mint,
        pump_pool: *pool_info.key,
        depth: r.depth,
        price_x18: r.price_x18,
        l_max,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CrankPrice<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(has_one = price_buffer, has_one = pump_pool, has_one = base_vault, has_one = quote_vault)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut)]
    pub price_buffer: AccountLoader<'info, PriceBuffer>,
    /// CHECK: == market.pump_pool, decoded read-only
    pub pump_pool: UncheckedAccount<'info>,
    /// CHECK: == market.base_vault
    pub base_vault: UncheckedAccount<'info>,
    /// CHECK: == market.quote_vault
    pub quote_vault: UncheckedAccount<'info>,
}

/// Permissionless: one spot sample per slot from the pool reserves stored in the Market. A second
/// crank in the same slot is a successful no-op (keepers race; the first sample wins).
pub fn crank_price(ctx: Context<CrankPrice>) -> Result<()> {
    let market = &ctx.accounts.market;
    require!(market.status != MarketStatus::Delisted, PerpsError::MarketStatus);
    let p = ctx.accounts.config.params();
    let pool_info = ctx.accounts.pump_pool.to_account_info();
    let v = pumpswap::parse_pool(&pool_info).ok_or(error!(PerpsError::InvalidPool))?;
    require!(v.layout_clear, PerpsError::PoolLayoutUnclear);
    require!(
        v.base_mint == market.token_mint && v.quote_mint == pumpswap::WSOL_MINT && v.base_vault == market.base_vault && v.quote_vault == market.quote_vault,
        PerpsError::InvalidPool
    );
    let r = read_reserves(
        &pool_info,
        &v,
        &ctx.accounts.base_vault.to_account_info(),
        &ctx.accounts.quote_vault.to_account_info(),
        &market.token_mint,
        &market.token_program,
    )
    .ok_or(error!(PerpsError::InvalidPoolVault))?;
    let slot = Clock::get()?.slot;
    let mut buf = ctx.accounts.price_buffer.load_mut()?;
    if !buf.push(PriceSample::new(slot, r.price_x18, r.depth)) {
        return Ok(());
    }
    // coarse TWAP history for the Settling checks (a single-slot spike cannot create a "drop")
    if slot.saturating_sub(buf.last_history_slot) >= m::HISTORY_SPACING_SLOTS {
        if let Some(t) = m::twap(buf.iter_newest(), slot, p.twap_window_slots).map_err(math_err)? {
            buf.push_history(PriceSample::new(slot, t.price_x18, t.depth));
        }
    }
    Ok(())
}

#[derive(Accounts)]
pub struct UpdateMarketStatus<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, has_one = price_buffer, has_one = pump_pool, has_one = base_vault, has_one = quote_vault)]
    pub market: Box<Account<'info, Market>>,
    pub price_buffer: AccountLoader<'info, PriceBuffer>,
    /// CHECK: == market.pump_pool; may be closed or reassigned (that is what we detect)
    pub pump_pool: UncheckedAccount<'info>,
    /// CHECK: == market.base_vault
    pub base_vault: UncheckedAccount<'info>,
    /// CHECK: == market.quote_vault
    pub quote_vault: UncheckedAccount<'info>,
}

fn reason_code(r: m::StatusReason) -> u8 {
    use m::StatusReason::*;
    match r {
        Unchanged => 0,
        PoolInvalid => 1,
        PriceCollapse => 2,
        LiquidityCollapse => 3,
        LowLiquidity => 4,
        StalePrice => 5,
        Admin => 6,
        Recovered => 7,
        Settled => 8,
    }
}

/// Permissionless status crank (§3.7): the program re-derives the transition from on-chain state.
pub fn update_market_status(ctx: Context<UpdateMarketStatus>) -> Result<()> {
    let p = ctx.accounts.config.params();
    let slot = Clock::get()?.slot;
    let market_key = ctx.accounts.market.key();
    let market = &mut ctx.accounts.market;
    let pool_info = ctx.accounts.pump_pool.to_account_info();

    // I1: only a pool that is gone (no longer owned by PumpSwap) or that a readable layout shows as
    // changed is invalid (Settling, irreversible). A PumpSwap account whose layout we cannot read is
    // "unclear": ReduceOnly until an upgrade understands it.
    let (pool_valid, unclear) = match pumpswap::parse_pool(&pool_info) {
        None if *pool_info.owner == pumpswap::PUMPSWAP_PROGRAM_ID => (true, true),
        None => (false, false),
        Some(v) if !v.layout_clear => (true, true),
        Some(v) => {
            let same = v.base_mint == market.token_mint
                && v.quote_mint == pumpswap::WSOL_MINT
                && v.base_vault == market.base_vault
                && v.quote_vault == market.quote_vault
                && !v.is_mayhem;
            let vaults_ok = same
                && read_reserves(
                    &pool_info,
                    &v,
                    &ctx.accounts.base_vault.to_account_info(),
                    &ctx.accounts.quote_vault.to_account_info(),
                    &market.token_mint,
                    &market.token_program,
                )
                .is_some();
            (vaults_ok, false)
        }
    };

    let buf = ctx.accounts.price_buffer.load()?;
    let (price, depth, twap_depth, last_slot) = match m::read_oracle(buf.iter_newest(), slot, &p).map_err(math_err)? {
        Some(o) => {
            market.l_max = m::max_leverage(o.depth_safe, &p) as u8;
            (o.twap.price_x18, o.depth_safe, o.twap.depth, o.spot.slot)
        }
        None => match buf.latest() {
            Some(s) => (s.price_x18(), s.depth, s.depth, s.slot),
            None => (0, 0, 0, 0),
        },
    };
    let hist = buf.history_points();
    let (next, reason) = m::next_market_status(
        market.status.into(),
        market.admin_reduce_only || unclear,
        slot,
        last_slot,
        price,
        depth,
        twap_depth,
        hist.iter(),
        pool_valid,
        market.oi_long,
        market.oi_short,
        &p,
    )
    .map_err(math_err)?;
    let mut next: MarketStatus = next.into();
    // dust positions can carry zero entry notional: never delist while any position is open
    if next == MarketStatus::Delisted && market.open_positions > 0 {
        next = MarketStatus::Settling;
    }
    if next != market.status {
        emit!(MarketStatusChanged { market: market_key, from: market.status, to: next, reason: reason_code(reason), slot });
        market.status = next;
        market.status_slot = slot;
    }
    Ok(())
}
