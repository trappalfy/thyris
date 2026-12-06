//! thyris-vault: post-quantum margin vault (THYRIS-BRIEF §4, docs/phase0/winternitz.md).
//!
//! Money leaves a vault only through:
//! - `transfer_to_perps`: owner wallet signs; CPI into thyris-perps creates an escrowed request
//!   (vault PDA signs the CPI), then exactly `collateral` moves into that perps-owned escrow;
//! - `withdraw_pq` / `close_vault`: Winternitz signature of the current epoch key (close_vault
//!   sweeps the balance and leaves a closed tombstone);
//! - `recovery_finish`: to the owner wallet, 14 days after `recovery_start`.
#![allow(unexpected_cfgs)]
#![allow(clippy::too_many_arguments)]
use anchor_lang::prelude::*;

pub mod digest;
pub mod error;
pub mod events;
pub mod sig;
pub mod state;
pub mod wots;

pub use error::VaultError;
pub use events::*;
pub use sig::WotsSignature;
pub use state::*;
use wots::PK_LEN;

declare_id!("ABG2Hc9LBKNARVyaBNE9kUjoz1HSXnHfjJvouxxy1njq");

pub const VAULT_SEED: &[u8] = b"vault";
/// RECOVERY_DELAY = 14 days. A vault constant on purpose: the perps admin cannot shorten it.
pub const RECOVERY_DELAY_SECS: i64 = 14 * 24 * 60 * 60;

/// Rotate to `next_pk` (the signature is consumed whatever happens next).
fn rotate(vault: &mut Vault, next_pk: &[u8; PK_LEN]) -> Result<(u64, u64)> {
    let used = vault.epoch;
    vault.pq_pubkey = *next_pk;
    vault.epoch = used.checked_add(1).ok_or(error!(VaultError::InvalidSignature))?;
    Ok((used, vault.epoch))
}

fn check_sig(vault: &Vault, next_pk: &[u8; PK_LEN], digest: &[u8; 32], sig: &WotsSignature) -> Result<()> {
    require!(*next_pk != vault.pq_pubkey, VaultError::SameKey);
    require!(next_pk.iter().any(|b| *b != 0), VaultError::InvalidPqKey);
    require!(wots::verify(&vault.pq_pubkey, digest, sig.as_array()), VaultError::InvalidSignature);
    Ok(())
}

fn move_lamports(from: &AccountInfo, to: &AccountInfo, amount: u64) -> Result<()> {
    **from.try_borrow_mut_lamports()? = from.lamports().checked_sub(amount).ok_or(error!(VaultError::InsufficientBalance))?;
    **to.try_borrow_mut_lamports()? = to.lamports().checked_add(amount).ok_or(error!(VaultError::InsufficientBalance))?;
    Ok(())
}

/// Can `dest` receive `amount` from `vault`? Returns the outcome code.
fn destination_outcome(vault: &AccountInfo, dest: &AccountInfo, amount: u64) -> Result<u8> {
    if dest.key == vault.key || dest.executable || !dest.is_writable {
        return Ok(OUTCOME_BAD_DESTINATION);
    }
    let after = dest.lamports().saturating_add(amount);
    if amount > 0 && after < Rent::get()?.minimum_balance(dest.data_len()) {
        return Ok(OUTCOME_DESTINATION_RENT);
    }
    Ok(OUTCOME_EXECUTED)
}

#[program]
pub mod thyris_vault {
    use super::*;

    /// Create vault `index` for the signing wallet with the epoch-0 Winternitz key.
    pub fn open_vault(ctx: Context<OpenVault>, index: u8, pq_pubkey: [u8; PK_LEN]) -> Result<()> {
        require!(pq_pubkey.iter().any(|b| *b != 0), VaultError::InvalidPqKey);
        let v = &mut ctx.accounts.vault;
        v.owner_wallet = ctx.accounts.owner_wallet.key();
        v.index = index;
        v.bump = ctx.bumps.vault;
        v.pq_pubkey = pq_pubkey;
        v.epoch = 0;
        v.recovery = Recovery::default();
        v.closed = false;
        emit!(VaultOpened { vault: v.key(), owner_wallet: v.owner_wallet, index, pq_pubkey });
        Ok(())
    }

    /// Anyone can top up a vault (plain transfer; balance = lamports - rent).
    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, VaultError::ZeroAmount);
        require!(!ctx.accounts.vault.closed, VaultError::VaultClosed);
        anchor_lang::system_program::transfer(
            CpiContext::new(
                anchor_lang::solana_program::system_program::ID,
                anchor_lang::system_program::Transfer { from: ctx.accounts.from.to_account_info(), to: ctx.accounts.vault.to_account_info() },
            ),
            amount,
        )?;
        let balance = free_balance(&ctx.accounts.vault.to_account_info())?;
        emit!(Deposited { vault: ctx.accounts.vault.key(), from: ctx.accounts.from.key(), amount, balance });
        Ok(())
    }

    /// Owner wallet moves `args.collateral` into a new thyris-perps escrow. Refused during recovery.
    pub fn transfer_to_perps(ctx: Context<TransferToPerps>, action: PerpsAction, args: PerpsRequestArgs) -> Result<()> {
        let a = &ctx.accounts;
        require!(!a.vault.recovery.active, VaultError::RecoveryActive);
        require!(!a.vault.closed, VaultError::VaultClosed);
        let amount = args.collateral;
        require!(amount > 0, VaultError::ZeroAmount);
        let vault_info = a.vault.to_account_info();
        require!(amount <= free_balance(&vault_info)?, VaultError::InsufficientBalance);

        let owner = a.owner_wallet.key();
        let index = [a.vault.index];
        let bump = [a.vault.bump];
        let seeds: [&[u8]; 4] = [VAULT_SEED, owner.as_ref(), &index, &bump];
        let signer: &[&[&[u8]]] = &[&seeds];
        let accounts = thyris_perps::cpi::accounts::VaultRequest {
            vault: vault_info.clone(),
            owner_wallet: a.owner_wallet.to_account_info(),
            config: a.perps_config.to_account_info(),
            market: a.market.to_account_info(),
            position: a.position.to_account_info(),
            request: a.request.to_account_info(),
            system_program: a.system_program.to_account_info(),
        };
        let cpi = CpiContext::new_with_signer(thyris_perps::ID, accounts, signer);
        let params = thyris_perps::OpenParams {
            request_id: args.request_id,
            side: match args.side {
                PerpsSide::Long => thyris_perps::Side::Long,
                PerpsSide::Short => thyris_perps::Side::Short,
            },
            collateral: amount,
            leverage: args.leverage,
            price_x18: args.price_x18,
            tp_x18: args.tp_x18,
            sl_x18: args.sl_x18,
        };
        let (kind, code) = match action {
            PerpsAction::Open => {
                thyris_perps::cpi::request_open(cpi, params)?;
                (thyris_perps::RequestKind::Open, 0u8)
            }
            PerpsAction::Increase => {
                thyris_perps::cpi::request_increase(cpi, params)?;
                (thyris_perps::RequestKind::Increase, 1)
            }
            PerpsAction::LimitOpen => {
                thyris_perps::cpi::place_trigger(cpi, params)?;
                (thyris_perps::RequestKind::LimitOpen, 2)
            }
        };

        // The escrow must be the perps request PDA just created for this vault, id and amount.
        let req_info = ctx.accounts.request.to_account_info();
        require_keys_eq!(*req_info.owner, thyris_perps::ID, VaultError::InvalidEscrow);
        let req = {
            let data = req_info.try_borrow_data()?;
            thyris_perps::Request::try_deserialize(&mut &data[..]).map_err(|_| error!(VaultError::InvalidEscrow))?
        };
        let vault_key = vault_info.key();
        require!(
            req.vault == vault_key && req.owner_wallet == owner && req.collateral == amount && req.request_id == args.request_id && req.kind == kind,
            VaultError::InvalidEscrow
        );
        let expected = Pubkey::create_program_address(
            &[thyris_perps::REQUEST_SEED, vault_key.as_ref(), &args.request_id.to_le_bytes(), &[req.bump]],
            &thyris_perps::ID,
        )
        .map_err(|_| error!(VaultError::InvalidEscrow))?;
        require_keys_eq!(expected, *req_info.key, VaultError::InvalidEscrow);

        move_lamports(&vault_info, &req_info, amount)?;
        let balance = free_balance(&vault_info)?;
        emit!(TransferredToPerps { vault: vault_key, request: *req_info.key, action: code, amount, balance });
        Ok(())
    }

    /// Withdraw with the current epoch's Winternitz signature over
    /// keccak(TAG_WITHDRAW ‖ program ‖ cluster ‖ vault ‖ epoch ‖ amount ‖ destination ‖ next_pk ‖ expiry_slot).
    /// A valid signature always rotates the key (pq_pubkey := next_pk, epoch += 1). If the transfer
    /// cannot run (expired, bad destination, balance, rent), the rotation is kept, an event is emitted
    /// and the instruction succeeds without moving funds. amount == 0 is a pure key rotation.
    /// 1-byte discriminator [1]; `sig` is the last argument and must end the instruction data.
    #[instruction(discriminator = 1)]
    pub fn withdraw_pq(ctx: Context<WithdrawPq>, amount: u64, next_pk: [u8; PK_LEN], expiry_slot: u64, sig: WotsSignature) -> Result<()> {
        let vault_info = ctx.accounts.vault.to_account_info();
        let dest = ctx.accounts.destination.to_account_info();
        let v = &mut ctx.accounts.vault;
        let d = digest::withdraw_digest(
            &crate::ID.to_bytes(),
            &digest::CLUSTER_ID,
            &vault_info.key.to_bytes(),
            v.epoch,
            amount,
            &dest.key.to_bytes(),
            &next_pk,
            expiry_slot,
        );
        check_sig(v, &next_pk, &d, &sig)?;
        let (epoch, new_epoch) = rotate(v, &next_pk)?;

        let outcome = if Clock::get()?.slot > expiry_slot {
            OUTCOME_EXPIRED
        } else if amount > free_balance(&vault_info)? {
            OUTCOME_INSUFFICIENT_BALANCE
        } else {
            destination_outcome(&vault_info, &dest, amount)?
        };
        if outcome == OUTCOME_EXECUTED {
            move_lamports(&vault_info, &dest, amount)?;
        }
        emit!(PqWithdrawal {
            vault: *vault_info.key,
            destination: *dest.key,
            amount,
            epoch,
            new_epoch,
            outcome,
            balance: free_balance(&vault_info)?,
        });
        Ok(())
    }

    /// Close the vault with a Winternitz signature: the free balance goes to `destination` and the
    /// account stays as a closed tombstone holding its rent and the rotated key (M1). Later payouts
    /// from thyris-perps still land here and leave with withdraw_pq (or close_vault again); no new
    /// positions or deposits, and open_vault cannot re-create the PDA. Same "valid signature always
    /// rotates" rule as withdraw_pq.
    pub fn close_vault(ctx: Context<ClosePq>, next_pk: [u8; PK_LEN], expiry_slot: u64, sig: WotsSignature) -> Result<()> {
        let vault_info = ctx.accounts.vault.to_account_info();
        let dest = ctx.accounts.destination.to_account_info();
        let v = &mut ctx.accounts.vault;
        let d = digest::close_digest(&crate::ID.to_bytes(), &digest::CLUSTER_ID, &vault_info.key.to_bytes(), v.epoch, &dest.key.to_bytes(), &next_pk, expiry_slot);
        check_sig(v, &next_pk, &d, &sig)?;
        let (epoch, _) = rotate(v, &next_pk)?;
        let free = free_balance(&vault_info)?;
        let outcome = if Clock::get()?.slot > expiry_slot { OUTCOME_EXPIRED } else { destination_outcome(&vault_info, &dest, free)? };
        let mut amount = 0;
        if outcome == OUTCOME_EXECUTED {
            amount = free;
            move_lamports(&vault_info, &dest, free)?;
            ctx.accounts.vault.closed = true;
        }
        emit!(VaultClosed { vault: *vault_info.key, destination: *dest.key, amount, epoch, outcome });
        Ok(())
    }

    /// Owner wallet starts the 14-day recovery (lost vault key).
    pub fn recovery_start(ctx: Context<OwnerOnly>) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        require!(!v.recovery.active, VaultError::RecoveryActive);
        let now = Clock::get()?.unix_timestamp;
        v.recovery = Recovery { active: true, started_at: now, unlock_at: now + RECOVERY_DELAY_SECS };
        emit!(RecoveryStarted { vault: v.key(), started_at: now, unlock_at: v.recovery.unlock_at });
        Ok(())
    }

    /// The vault key cancels a recovery (stolen-wallet defence). Signs
    /// keccak(TAG_RECOVERY_CANCEL ‖ program ‖ cluster ‖ vault ‖ epoch ‖ next_pk ‖ expiry_slot).
    /// A valid signature always rotates; it cancels only if not expired and a recovery is running.
    pub fn recovery_cancel(ctx: Context<PqOnly>, next_pk: [u8; PK_LEN], expiry_slot: u64, sig: WotsSignature) -> Result<()> {
        let key = ctx.accounts.vault.key();
        let v = &mut ctx.accounts.vault;
        let d = digest::recovery_cancel_digest(&crate::ID.to_bytes(), &digest::CLUSTER_ID, &key.to_bytes(), v.epoch, &next_pk, expiry_slot);
        check_sig(v, &next_pk, &d, &sig)?;
        let (epoch, new_epoch) = rotate(v, &next_pk)?;
        let outcome = if Clock::get()?.slot > expiry_slot {
            OUTCOME_EXPIRED
        } else if !v.recovery.active {
            OUTCOME_NOTHING_TO_CANCEL
        } else {
            v.recovery = Recovery::default();
            OUTCOME_EXECUTED
        };
        emit!(RecoveryCancelled { vault: key, epoch, new_epoch, outcome });
        Ok(())
    }

    /// After RECOVERY_DELAY the owner wallet takes the free balance. The vault stays open
    /// (with the old key) and recovery resets.
    pub fn recovery_finish(ctx: Context<OwnerOnly>) -> Result<()> {
        let v = &ctx.accounts.vault;
        require!(v.recovery.active, VaultError::RecoveryNotActive);
        require!(Clock::get()?.unix_timestamp >= v.recovery.unlock_at, VaultError::RecoveryLocked);
        let vault_info = v.to_account_info();
        let amount = free_balance(&vault_info)?;
        move_lamports(&vault_info, &ctx.accounts.owner_wallet.to_account_info(), amount)?;
        let v = &mut ctx.accounts.vault;
        v.recovery = Recovery::default();
        emit!(RecoveryFinished { vault: v.key(), owner_wallet: v.owner_wallet, amount });
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(index: u8)]
pub struct OpenVault<'info> {
    #[account(mut)]
    pub owner_wallet: Signer<'info>,
    #[account(init, payer = owner_wallet, space = VAULT_SPACE, seeds = [VAULT_SEED, owner_wallet.key().as_ref(), &[index]], bump)]
    pub vault: Account<'info, Vault>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub from: Signer<'info>,
    #[account(mut)]
    pub vault: Account<'info, Vault>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct TransferToPerps<'info> {
    /// Pays the request rent and the prepaid position rent; signs.
    #[account(mut)]
    pub owner_wallet: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, owner_wallet.key().as_ref(), &[vault.index]], bump = vault.bump, has_one = owner_wallet)]
    pub vault: Account<'info, Vault>,
    /// CHECK: thyris-perps Config PDA, checked by thyris-perps
    pub perps_config: UncheckedAccount<'info>,
    /// CHECK: thyris-perps Market, checked by thyris-perps
    pub market: UncheckedAccount<'info>,
    /// CHECK: thyris-perps Position PDA (may not exist), checked by thyris-perps
    pub position: UncheckedAccount<'info>,
    /// CHECK: request PDA created by thyris-perps in the CPI; verified after it
    #[account(mut)]
    pub request: UncheckedAccount<'info>,
    pub perps_program: Program<'info, thyris_perps::program::ThyrisPerps>,
    pub system_program: Program<'info, System>,
}

/// withdraw_pq: no signer besides the fee payer; the Winternitz signature authorizes.
#[derive(Accounts)]
pub struct WithdrawPq<'info> {
    #[account(mut)]
    pub vault: Account<'info, Vault>,
    /// CHECK: any account; bound by the signed digest. Must be writable for funds to move.
    #[account(mut)]
    pub destination: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ClosePq<'info> {
    #[account(mut)]
    pub vault: Account<'info, Vault>,
    /// CHECK: any account; bound by the signed digest
    #[account(mut)]
    pub destination: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct PqOnly<'info> {
    #[account(mut)]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct OwnerOnly<'info> {
    #[account(mut)]
    pub owner_wallet: Signer<'info>,
    #[account(mut, has_one = owner_wallet)]
    pub vault: Account<'info, Vault>,
}
