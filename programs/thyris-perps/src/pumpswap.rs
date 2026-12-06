//! Read-only decoding of PumpSwap accounts (docs/phase0/pumpswap.md). Thyris never CPIs into PumpSwap.
use anchor_lang::prelude::*;

pub const PUMPSWAP_PROGRAM_ID: Pubkey = pubkey!("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
pub const PUMP_PROGRAM_ID: Pubkey = pubkey!("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
pub const WSOL_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112");
pub const TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022_PROGRAM_ID: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

/// sha256("account:Pool")[..8]
pub const POOL_DISC: [u8; 8] = [0xf1, 0x9a, 0x6d, 0x04, 0x11, 0xb1, 0x6d, 0xbc];
/// Oldest layout (2025-04). Shorter pools read missing trailing fields as 0, like PumpSwap itself.
pub const POOL_MIN_LEN: usize = 211;
/// End of the known struct (protocol_fees, creator_fees present).
pub const POOL_KNOWN_LEN: usize = 287;
/// Largest allocation seen (new pools). Anything larger is "unclear" -> ReduceOnly.
pub const POOL_MAX_LEN: usize = 301;

const OFF_BUMP: usize = 8;
const OFF_INDEX: usize = 9;
const OFF_CREATOR: usize = 11;
const OFF_BASE_MINT: usize = 43;
const OFF_QUOTE_MINT: usize = 75;
const OFF_BASE_VAULT: usize = 139;
const OFF_QUOTE_VAULT: usize = 171;
const OFF_MAYHEM: usize = 243;
const OFF_VQR: usize = 245;
const OFF_PROTOCOL_FEES: usize = 271;
const OFF_CREATOR_FEES: usize = 279;

/// SPL token account: amount at 64, state at 108. Token-2022 accounts add extensions after 165.
const TOKEN_ACCOUNT_LEN: usize = 165;
const TOKEN_ACCOUNT_TYPE_OFFSET: usize = 165;
const ACCOUNT_TYPE_MINT: u8 = 1;
const ACCOUNT_TYPE_ACCOUNT: u8 = 2;
const MINT_LEN: usize = 82;

/// Token-2022 mint extensions a listed token may carry. Everything else is rejected
/// (TransferFee, TransferHook, PermanentDelegate, Pausable, ...).
const ALLOWED_MINT_EXTENSIONS: [u16; 6] = [
    18, // MetadataPointer
    19, // TokenMetadata
    20, // GroupPointer
    21, // TokenGroup
    22, // GroupMemberPointer
    23, // TokenGroupMember
];

#[derive(Clone, Copy, Debug)]
pub struct PoolView {
    pub pool_bump: u8,
    pub index: u16,
    pub creator: Pubkey,
    pub base_mint: Pubkey,
    pub quote_mint: Pubkey,
    pub base_vault: Pubkey,
    pub quote_vault: Pubkey,
    pub is_mayhem: bool,
    /// signed (can be negative since 2026-09-30)
    pub virtual_quote_reserves: i128,
    pub protocol_fees: u64,
    pub creator_fees: u64,
    /// false when the account is longer than any known layout or has non-zero bytes past the known struct
    pub layout_clear: bool,
}

fn pk(d: &[u8], off: usize) -> Pubkey {
    Pubkey::new_from_array(d[off..off + 32].try_into().unwrap())
}
fn u64_at(d: &[u8], off: usize) -> u64 {
    if d.len() < off + 8 {
        return 0;
    }
    u64::from_le_bytes(d[off..off + 8].try_into().unwrap())
}

/// Decode a PumpSwap Pool. None when the owner, discriminator or minimum length is wrong.
pub fn parse_pool(info: &AccountInfo) -> Option<PoolView> {
    if *info.owner != PUMPSWAP_PROGRAM_ID {
        return None;
    }
    let d = info.try_borrow_data().ok()?;
    parse_pool_data(&d)
}

pub fn parse_pool_data(d: &[u8]) -> Option<PoolView> {
    if d.len() < POOL_MIN_LEN || d[..8] != POOL_DISC {
        return None;
    }
    let vqr = if d.len() >= OFF_VQR + 16 { i128::from_le_bytes(d[OFF_VQR..OFF_VQR + 16].try_into().unwrap()) } else { 0 };
    let (pf, cf) = if d.len() >= POOL_KNOWN_LEN { (u64_at(d, OFF_PROTOCOL_FEES), u64_at(d, OFF_CREATOR_FEES)) } else { (0, 0) };
    let tail_zero = d.len() <= POOL_KNOWN_LEN || d[POOL_KNOWN_LEN..].iter().all(|b| *b == 0);
    Some(PoolView {
        pool_bump: d[OFF_BUMP],
        index: u16::from_le_bytes([d[OFF_INDEX], d[OFF_INDEX + 1]]),
        creator: pk(d, OFF_CREATOR),
        base_mint: pk(d, OFF_BASE_MINT),
        quote_mint: pk(d, OFF_QUOTE_MINT),
        base_vault: pk(d, OFF_BASE_VAULT),
        quote_vault: pk(d, OFF_QUOTE_VAULT),
        is_mayhem: d.len() > OFF_MAYHEM && d[OFF_MAYHEM] != 0,
        virtual_quote_reserves: vqr,
        protocol_fees: pf,
        creator_fees: cf,
        layout_clear: d.len() <= POOL_MAX_LEN && tail_zero,
    })
}

/// Canonical pool for a pump.fun coin: PDA(["pool", u16le(0), pool_authority, base_mint, WSOL], pAMM) with
/// pool_authority = PDA(["pool-authority", base_mint], pump). Uses the bump stored in the pool.
pub fn is_canonical(pool_key: &Pubkey, v: &PoolView) -> bool {
    if v.index != 0 || v.quote_mint != WSOL_MINT {
        return false;
    }
    let (authority, _) = Pubkey::find_program_address(&[b"pool-authority", v.base_mint.as_ref()], &PUMP_PROGRAM_ID);
    if v.creator != authority {
        return false;
    }
    match Pubkey::create_program_address(
        &[b"pool", &[0, 0], authority.as_ref(), v.base_mint.as_ref(), WSOL_MINT.as_ref(), &[v.pool_bump]],
        &PUMPSWAP_PROGRAM_ID,
    ) {
        Ok(k) => k == *pool_key,
        Err(_) => false,
    }
}

/// Token amount of a pool vault, after checking token program, mint, owner (the pool) and state.
pub fn vault_amount(info: &AccountInfo, mint: &Pubkey, pool: &Pubkey, token_program: &Pubkey) -> Option<u64> {
    if info.owner != token_program {
        return None;
    }
    let d = info.try_borrow_data().ok()?;
    if d.len() < TOKEN_ACCOUNT_LEN {
        return None;
    }
    if d.len() > TOKEN_ACCOUNT_LEN && d[TOKEN_ACCOUNT_TYPE_OFFSET] != ACCOUNT_TYPE_ACCOUNT {
        return None;
    }
    // state: 0 uninitialized, 1 initialized, 2 frozen
    if pk(&d, 0) != *mint || pk(&d, 32) != *pool || d[108] != 1 {
        return None;
    }
    Some(u64_at(&d, 64))
}

#[derive(Clone, Copy, Debug)]
pub struct MintView {
    pub decimals: u8,
    pub token_program: Pubkey,
}

/// Base mint checks for listing: SPL Token or Token-2022, initialized, no mint or freeze authority,
/// only metadata/group extensions.
pub fn check_mint(info: &AccountInfo) -> Option<MintView> {
    let prog = *info.owner;
    if prog != TOKEN_PROGRAM_ID && prog != TOKEN_2022_PROGRAM_ID {
        return None;
    }
    let d = info.try_borrow_data().ok()?;
    check_mint_data(&d, prog == TOKEN_2022_PROGRAM_ID).map(|decimals| MintView { decimals, token_program: prog })
}

pub fn check_mint_data(d: &[u8], token_2022: bool) -> Option<u8> {
    if d.len() < MINT_LEN {
        return None;
    }
    let mint_authority_tag = u32::from_le_bytes(d[0..4].try_into().unwrap());
    let freeze_authority_tag = u32::from_le_bytes(d[46..50].try_into().unwrap());
    if mint_authority_tag != 0 || freeze_authority_tag != 0 || d[45] != 1 {
        return None;
    }
    if d.len() > MINT_LEN {
        if !token_2022 || d.len() <= TOKEN_ACCOUNT_TYPE_OFFSET || d[TOKEN_ACCOUNT_TYPE_OFFSET] != ACCOUNT_TYPE_MINT {
            return None;
        }
        let mut o = TOKEN_ACCOUNT_TYPE_OFFSET + 1;
        while o + 4 <= d.len() {
            let t = u16::from_le_bytes([d[o], d[o + 1]]);
            let l = u16::from_le_bytes([d[o + 2], d[o + 3]]) as usize;
            if t == 0 {
                break;
            }
            if !ALLOWED_MINT_EXTENSIONS.contains(&t) {
                return None;
            }
            o += 4 + l;
        }
    }
    Some(d[44])
}
