//! Read-only view of a thyris-vault `Vault` account. thyris-perps does not link the vault crate
//! (the vault depends on perps for its CPI); the layout below is checked against `thyris_vault::Vault`
//! by the integration tests.
use crate::constants::{VAULT_PROGRAM_ID, VAULT_SEED};
use crate::error::PerpsError;
use anchor_lang::prelude::*;

/// sha256("account:Vault")[..8]
pub const VAULT_ACCOUNT_DISC: [u8; 8] = [0xd3, 0x08, 0xe8, 0x2b, 0x02, 0x98, 0x75, 0x77];
pub const VAULT_ACCOUNT_LEN: usize = 109;
pub const OFF_OWNER_WALLET: usize = 8;
pub const OFF_INDEX: usize = 40;
pub const OFF_BUMP: usize = 41;
pub const OFF_EPOCH: usize = 83;
pub const OFF_RECOVERY_ACTIVE: usize = 91;
/// `closed`: set by close_vault (tombstone); payouts still land here, new positions are refused.
pub const OFF_CLOSED: usize = 108;

#[derive(Clone, Copy, Debug)]
pub struct VaultView {
    pub owner_wallet: Pubkey,
    pub index: u8,
    pub recovery_active: bool,
    pub closed: bool,
}

/// Owner == thyris-vault, discriminator, and key == PDA(["vault", owner_wallet, [index]], bump).
pub fn read_vault(info: &AccountInfo) -> Result<VaultView> {
    require_keys_eq!(*info.owner, VAULT_PROGRAM_ID, PerpsError::InvalidVault);
    let d = info.try_borrow_data()?;
    require!(d.len() >= VAULT_ACCOUNT_LEN && d[..8] == VAULT_ACCOUNT_DISC, PerpsError::InvalidVault);
    let owner_wallet = Pubkey::new_from_array(d[OFF_OWNER_WALLET..OFF_OWNER_WALLET + 32].try_into().unwrap());
    let index = d[OFF_INDEX];
    let bump = d[OFF_BUMP];
    let expected = Pubkey::create_program_address(&[VAULT_SEED, owner_wallet.as_ref(), &[index], &[bump]], &VAULT_PROGRAM_ID)
        .map_err(|_| error!(PerpsError::InvalidVault))?;
    require_keys_eq!(expected, *info.key, PerpsError::InvalidVault);
    Ok(VaultView { owner_wallet, index, recovery_active: d[OFF_RECOVERY_ACTIVE] != 0, closed: d[OFF_CLOSED] != 0 })
}

/// A vault PDA that signed this instruction (only thyris-vault can sign for it, via invoke_signed in
/// `transfer_to_perps`, after checking the owner wallet's signature).
pub fn verify_vault_signer(info: &AccountInfo, owner_wallet: &Pubkey) -> Result<VaultView> {
    require!(info.is_signer, PerpsError::InvalidVault);
    let v = read_vault(info)?;
    require_keys_eq!(v.owner_wallet, *owner_wallet, PerpsError::NotOwner);
    Ok(v)
}
