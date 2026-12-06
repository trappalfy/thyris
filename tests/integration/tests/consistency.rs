//! Interface constants shared by the two programs (perps never links the vault crate).
use thyris_integration::*;
use thyris_perps::vault_view as vv;

#[test]
fn vault_program_id_and_layout_match_perps_view() {
    assert_eq!(thyris_perps::VAULT_PROGRAM_ID, thyris_vault::ID);
    assert_eq!(&vv::VAULT_ACCOUNT_DISC[..], <thyris_vault::Vault as Discriminator>::DISCRIMINATOR);
    assert_eq!(vv::VAULT_ACCOUNT_LEN, thyris_vault::VAULT_SPACE);
    assert_eq!(thyris_perps::VAULT_SEED, thyris_vault::VAULT_SEED);
    let owner = Pubkey::new_unique();
    let v = thyris_vault::Vault {
        owner_wallet: owner,
        index: 7,
        bump: 254,
        pq_pubkey: [0xab; 41],
        epoch: 0x0102_0304_0506_0708,
        recovery: thyris_vault::Recovery { active: true, started_at: 5, unlock_at: 6 },
        closed: true,
    };
    let mut d = vec![];
    anchor_lang::AccountSerialize::try_serialize(&v, &mut d).unwrap();
    assert_eq!(d.len(), vv::VAULT_ACCOUNT_LEN);
    assert_eq!(&d[vv::OFF_OWNER_WALLET..vv::OFF_OWNER_WALLET + 32], owner.as_ref());
    assert_eq!(d[vv::OFF_INDEX], 7);
    assert_eq!(d[vv::OFF_BUMP], 254);
    assert_eq!(&d[vv::OFF_EPOCH..vv::OFF_EPOCH + 8], &v.epoch.to_le_bytes());
    assert_eq!(d[vv::OFF_RECOVERY_ACTIVE], 1);
    assert_eq!(d[vv::OFF_CLOSED], 1);
}

#[test]
fn withdraw_pq_one_byte_discriminator_is_unique() {
    use thyris_vault::instruction as ix;
    assert_eq!(ix::WithdrawPq::DISCRIMINATOR, &[1u8]);
    let others: [&[u8]; 9] = [
        ix::OpenVault::DISCRIMINATOR,
        ix::Deposit::DISCRIMINATOR,
        ix::TransferToPerps::DISCRIMINATOR,
        ix::CloseVault::DISCRIMINATOR,
        ix::RecoveryStart::DISCRIMINATOR,
        ix::RecoveryCancel::DISCRIMINATOR,
        ix::RecoveryFinish::DISCRIMINATOR,
        anchor_lang::idl::IDL_IX_TAG_LE,
        anchor_lang::event::EVENT_IX_TAG_LE,
    ];
    for d in others {
        assert_ne!(d[0], 1, "{d:?} would be shadowed by / shadow withdraw_pq");
    }
}

#[test]
fn anchor_toml_ids_match_declare_id() {
    let toml = std::fs::read_to_string(format!("{ROOT}/Anchor.toml")).unwrap();
    for section in ["[programs.localnet]", "[programs.mainnet]"] {
        let body = toml.split(section).nth(1).unwrap_or_else(|| panic!("{section} missing"));
        let body = body.split("\n[").next().unwrap();
        assert!(body.contains(&format!("thyris_perps = \"{}\"", thyris_perps::ID)), "{section} perps id");
        assert!(body.contains(&format!("thyris_vault = \"{}\"", thyris_vault::ID)), "{section} vault id");
    }
}

#[test]
fn params_round_trip_and_space() {
    let p = m::Params::DEFAULT;
    let d: thyris_perps::ParamsData = p.into();
    let back: m::Params = d.into();
    assert_eq!(p, back);
    // position / request / price buffer sizes used for rent
    println!(
        "space: Config {} Pool {} Market {} PriceBuffer {} Request {} Position {} Vault {}",
        8 + <thyris_perps::Config as anchor_lang::Space>::INIT_SPACE,
        8 + <thyris_perps::Pool as anchor_lang::Space>::INIT_SPACE,
        8 + <thyris_perps::Market as anchor_lang::Space>::INIT_SPACE,
        thyris_perps::PRICE_BUFFER_SPACE,
        thyris_perps::REQUEST_SPACE,
        thyris_perps::POSITION_SPACE,
        thyris_vault::VAULT_SPACE
    );
    assert!(thyris_perps::PRICE_BUFFER_SPACE <= 10_240, "fits a single init (CPI realloc limit)");
}
