use crate::wots::PK_LEN;
use anchor_lang::prelude::*;

/// Recovery without the vault key (§4.4): started by the owner wallet, cancellable with a
/// Winternitz signature until `unlock_at`, then the free balance can go to the owner wallet.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq, InitSpace)]
pub struct Recovery {
    pub active: bool,
    pub started_at: i64,
    pub unlock_at: i64,
}

/// PDA ["vault", owner_wallet, [index]]. Balance = lamports - rent-exempt minimum.
/// Field order is part of the interface: thyris-perps reads owner_wallet, index, bump,
/// recovery.active and closed at fixed offsets (8, 40, 41, 91, 108).
#[account]
#[derive(InitSpace, Debug)]
pub struct Vault {
    /// ed25519 wallet: trades, starts recovery, receives recovered funds
    pub owner_wallet: Pubkey,
    pub index: u8,
    pub bump: u8,
    /// Winternitz public key of the current epoch, leaf(23) ‖ P(18).
    /// Deviation from the brief's 32-B `pq_root`: see docs/phase0/winternitz.md §7.2 #3.
    pub pq_pubkey: [u8; PK_LEN],
    /// +1 on every accepted Winternitz signature
    pub epoch: u64,
    pub recovery: Recovery,
    /// Set by close_vault. The account stays as a tombstone with the current key, so payouts that
    /// arrive later stay withdrawable with that key and open_vault cannot re-create it (M1).
    pub closed: bool,
}

pub const VAULT_SPACE: usize = 8 + Vault::INIT_SPACE;

/// Spendable lamports: everything above the rent-exempt minimum of the account.
pub fn free_balance(info: &AccountInfo) -> Result<u64> {
    let rent = Rent::get()?.minimum_balance(info.data_len());
    Ok(info.lamports().saturating_sub(rent))
}

/// Side of the position, mirrors thyris_perps::Side (kept local so the vault IDL is self-contained).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum PerpsSide {
    Long,
    Short,
}

/// Which escrowed perps request `transfer_to_perps` creates.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum PerpsAction {
    /// thyris_perps::request_open
    Open,
    /// thyris_perps::request_increase
    Increase,
    /// thyris_perps::place_trigger (limit open)
    LimitOpen,
}

/// Arguments forwarded to thyris-perps. `collateral` is the amount that leaves the vault.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct PerpsRequestArgs {
    pub request_id: u64,
    pub side: PerpsSide,
    pub collateral: u64,
    pub leverage: u64,
    pub price_x18: u128,
    pub tp_x18: u128,
    pub sl_x18: u128,
}
