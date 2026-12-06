use crate::constants::*;
use crate::error::PerpsError;
use crate::events::*;
use crate::logic::*;
use crate::state::*;
use crate::vault_view::{read_vault, verify_vault_signer};
use anchor_lang::prelude::*;

/// Escrowed requests. Only thyris-vault can sign for `vault` (invoke_signed from `transfer_to_perps`,
/// after the owner wallet signed); the vault moves `params.collateral` into `request` right after this.
#[derive(Accounts)]
#[instruction(params: OpenParams)]
pub struct VaultRequest<'info> {
    pub vault: Signer<'info>,
    #[account(mut)]
    pub owner_wallet: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub market: Box<Account<'info, Market>>,
    /// CHECK: position PDA; may not exist yet (validated in the handler when it does)
    #[account(seeds = [POSITION_SEED, vault.key().as_ref(), market.key().as_ref(), &[params.side.seed()]], bump)]
    pub position: UncheckedAccount<'info>,
    #[account(init, payer = owner_wallet, space = REQUEST_SPACE, seeds = [REQUEST_SEED, vault.key().as_ref(), &params.request_id.to_le_bytes()], bump)]
    pub request: Box<Account<'info, Request>>,
    pub system_program: Program<'info, System>,
}

pub fn vault_request(ctx: Context<VaultRequest>, params: OpenParams, kind: RequestKind) -> Result<()> {
    let v = verify_vault_signer(&ctx.accounts.vault.to_account_info(), ctx.accounts.owner_wallet.key)?;
    require!(!v.recovery_active, PerpsError::VaultInRecovery);
    require!(!v.closed, PerpsError::VaultClosed);
    let cfg = &ctx.accounts.config;
    require!(!cfg.pause_all, PerpsError::AllPaused);
    require!(!cfg.pause_opens, PerpsError::OpensPaused);
    let p = cfg.params();
    let market = &ctx.accounts.market;
    require!(market.status == MarketStatus::Active, PerpsError::MarketStatus);
    require!(
        params.collateral >= p.min_collateral_lamports && params.collateral <= p.max_collateral_lamports,
        PerpsError::CollateralOutOfBounds
    );
    require!(params.leverage >= 1 && params.leverage <= market.l_max as u64, PerpsError::LeverageTooHigh);
    require!(params.price_x18 > 0, PerpsError::InvalidPrice);

    let existing: Option<Position> = load_optional(&ctx.accounts.position.to_account_info())?;
    if let Some(pos) = &existing {
        require!(
            pos.vault == ctx.accounts.vault.key() && pos.market == market.key() && pos.side == params.side,
            PerpsError::PositionMismatch
        );
    }
    if kind == RequestKind::Increase {
        require!(existing.is_some(), PerpsError::PositionMismatch);
    }
    // a new position's rent is prepaid by the owner wallet into the escrow (returned to the vault if unused)
    let rent_reserve = if kind == RequestKind::Increase { 0 } else { Rent::get()?.minimum_balance(POSITION_SPACE) };
    if rent_reserve > 0 {
        anchor_lang::system_program::transfer(
            CpiContext::new(
                anchor_lang::solana_program::system_program::ID,
                anchor_lang::system_program::Transfer {
                    from: ctx.accounts.owner_wallet.to_account_info(),
                    to: ctx.accounts.request.to_account_info(),
                },
            ),
            rent_reserve,
        )?;
    }
    let slot = Clock::get()?.slot;
    let r = &mut ctx.accounts.request;
    r.vault = ctx.accounts.vault.key();
    r.owner_wallet = ctx.accounts.owner_wallet.key();
    r.market = market.key();
    r.position = ctx.accounts.position.key();
    r.request_id = params.request_id;
    r.kind = kind;
    r.side = params.side;
    r.collateral = params.collateral;
    r.rent_reserve = rent_reserve;
    r.leverage = params.leverage;
    r.price_x18 = params.price_x18;
    r.tp_x18 = params.tp_x18;
    r.sl_x18 = params.sl_x18;
    r.fraction_e9 = 0;
    r.created_slot = slot;
    r.bump = ctx.bumps.request;
    r.position_bump = ctx.bumps.position;
    r.position_opened_slot = 0;
    emit!(RequestCreated {
        request: r.key(),
        vault: r.vault,
        market: r.market,
        kind,
        side: params.side,
        collateral: params.collateral,
        leverage: params.leverage,
        price_x18: params.price_x18,
        fraction_e9: 0,
        slot,
    });
    Ok(())
}

/// Close / decrease requests: signed by the owner wallet directly (no money leaves the vault).
#[derive(Accounts)]
#[instruction(request_id: u64)]
pub struct OwnerRequest<'info> {
    #[account(mut)]
    pub owner_wallet: Signer<'info>,
    /// CHECK: thyris-vault account, verified in the handler (owner program, discriminator, seeds, owner wallet)
    pub vault: UncheckedAccount<'info>,
    pub market: Box<Account<'info, Market>>,
    #[account(has_one = vault @ PerpsError::PositionMismatch, has_one = market @ PerpsError::PositionMismatch, has_one = owner_wallet @ PerpsError::NotOwner)]
    pub position: Box<Account<'info, Position>>,
    #[account(init, payer = owner_wallet, space = REQUEST_SPACE, seeds = [REQUEST_SEED, vault.key().as_ref(), &request_id.to_le_bytes()], bump)]
    pub request: Box<Account<'info, Request>>,
    pub system_program: Program<'info, System>,
}

pub fn owner_request(ctx: Context<OwnerRequest>, request_id: u64, kind: RequestKind, fraction_e9: u64, acceptable_price_x18: u128) -> Result<()> {
    let v = read_vault(&ctx.accounts.vault.to_account_info())?;
    require_keys_eq!(v.owner_wallet, ctx.accounts.owner_wallet.key(), PerpsError::NotOwner);
    require!(ctx.accounts.market.status != MarketStatus::Delisted, PerpsError::MarketStatus);
    require!(acceptable_price_x18 > 0, PerpsError::InvalidPrice);
    if kind == RequestKind::Decrease {
        require!(fraction_e9 > 0 && fraction_e9 <= FULL_E9, PerpsError::InvalidFraction);
    }
    let slot = Clock::get()?.slot;
    let pos = &ctx.accounts.position;
    let r = &mut ctx.accounts.request;
    r.vault = pos.vault;
    r.owner_wallet = pos.owner_wallet;
    r.market = pos.market;
    r.position = pos.key();
    r.request_id = request_id;
    r.kind = kind;
    r.side = pos.side;
    r.collateral = 0;
    r.rent_reserve = 0;
    r.leverage = 0;
    r.price_x18 = acceptable_price_x18;
    r.tp_x18 = 0;
    r.sl_x18 = 0;
    r.fraction_e9 = if kind == RequestKind::Decrease { fraction_e9 } else { FULL_E9 };
    r.created_slot = slot;
    r.bump = ctx.bumps.request;
    r.position_bump = pos.bump;
    r.position_opened_slot = pos.opened_slot;
    emit!(RequestCreated {
        request: r.key(),
        vault: r.vault,
        market: r.market,
        kind,
        side: r.side,
        collateral: 0,
        leverage: 0,
        price_x18: acceptable_price_x18,
        fraction_e9: r.fraction_e9,
        slot,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CancelTrigger<'info> {
    pub owner_wallet: Signer<'info>,
    /// CHECK: == request.vault, receives the refund
    #[account(mut, address = request.vault @ PerpsError::WrongDestination)]
    pub vault: UncheckedAccount<'info>,
    #[account(mut, has_one = owner_wallet @ PerpsError::NotOwner)]
    pub request: Box<Account<'info, Request>>,
}

/// Owner cancels a limit open: collateral, prepaid rent and request rent all go back to the vault.
pub fn cancel_trigger(ctx: Context<CancelTrigger>) -> Result<()> {
    require!(ctx.accounts.request.kind == RequestKind::LimitOpen, PerpsError::WrongRequestKind);
    let v = read_vault(&ctx.accounts.vault.to_account_info())?;
    require_keys_eq!(v.owner_wallet, ctx.accounts.owner_wallet.key(), PerpsError::NotOwner);
    let (key, vault, kind) = (ctx.accounts.request.key(), ctx.accounts.request.vault, ctx.accounts.request.kind);
    let refunded = close_account(&ctx.accounts.request.to_account_info(), &ctx.accounts.vault.to_account_info())?;
    emit!(RequestRefunded { request: key, vault, kind, refunded, reason: 3 });
    Ok(())
}

#[derive(Accounts)]
pub struct CancelExpired<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(address = request.market @ PerpsError::MarketMismatch)]
    pub market: Box<Account<'info, Market>>,
    /// CHECK: == request.vault, receives the refund
    #[account(mut, address = request.vault @ PerpsError::WrongDestination)]
    pub vault: UncheckedAccount<'info>,
    #[account(mut)]
    pub request: Box<Account<'info, Request>>,
}

/// Permissionless: a market request past its TTL (or a limit open on a settling/delisted market)
/// is closed and every lamport goes back to the vault.
pub fn cancel_expired(ctx: Context<CancelExpired>) -> Result<()> {
    let p = ctx.accounts.config.params();
    let slot = Clock::get()?.slot;
    let r = &ctx.accounts.request;
    let expired = if r.kind.has_ttl() {
        slot > r.created_slot.saturating_add(p.request_ttl_slots)
    } else {
        matches!(ctx.accounts.market.status, MarketStatus::Settling | MarketStatus::Delisted)
    };
    require!(expired, PerpsError::NotExpired);
    let (key, vault, kind) = (r.key(), r.vault, r.kind);
    let refunded = close_account(&ctx.accounts.request.to_account_info(), &ctx.accounts.vault.to_account_info())?;
    emit!(RequestRefunded { request: key, vault, kind, refunded, reason: 1 });
    Ok(())
}

#[derive(Accounts)]
pub struct SetTpSl<'info> {
    pub owner_wallet: Signer<'info>,
    /// CHECK: thyris-vault account, verified in the handler
    pub vault: UncheckedAccount<'info>,
    #[account(mut, has_one = vault @ PerpsError::PositionMismatch, has_one = owner_wallet @ PerpsError::NotOwner)]
    pub position: Box<Account<'info, Position>>,
}

/// Owner edits TP/SL (0 clears). Allowed during recovery and pauses.
pub fn set_tp_sl(ctx: Context<SetTpSl>, tp_x18: u128, sl_x18: u128) -> Result<()> {
    let v = read_vault(&ctx.accounts.vault.to_account_info())?;
    require_keys_eq!(v.owner_wallet, ctx.accounts.owner_wallet.key(), PerpsError::NotOwner);
    // A level that would fire at once is accepted; auto_close acts on it from the next slot (H2) and
    // never fills better than the level.
    let pos = &mut ctx.accounts.position;
    pos.tp_x18 = tp_x18;
    pos.sl_x18 = sl_x18;
    pos.tp_sl_slot = Clock::get()?.slot;
    emit!(TpSlSet { position: pos.key(), tp_x18, sl_x18 });
    Ok(())
}
