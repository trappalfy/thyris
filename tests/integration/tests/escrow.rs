//! Vault <-> perps money paths: funds leave a vault only into a perps escrow created for that vault
//! (or with a Winternitz signature); perps pays only the originating vault.
use anchor_lang::error::ErrorCode as AE;
use thyris_integration::*;
use thyris_perps::events as ev;
use thyris_perps::state::{self as ps, Side};
use thyris_perps::PerpsError as PE;
use thyris_vault::{PerpsAction, PerpsRequestArgs, PerpsSide, VaultError as VE};

fn args(id: u64, collateral: u64, price: u128) -> PerpsRequestArgs {
    PerpsRequestArgs { request_id: id, side: PerpsSide::Long, collateral, leverage: 2, price_x18: price, tp_x18: 0, sl_x18: 0 }
}

#[test]
fn transfer_to_perps_negative_paths() {
    let mut w = world(test_params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let market = w.market(0);
    let px = w.twap(0) * 2;
    let wallet = t.wallet.insecure_clone();
    let free = w.env.vault_free(&t.vault);

    // wrong program: the CPI target must be thyris-perps
    let mut ix = w.env.ix_transfer_to_perps(&t, &market, PerpsAction::Open, args(1, SOL, px));
    ix.accounts[6].pubkey = thyris_vault::ID;
    expect_err(w.env.send(&[ix], &wallet, &[]), aerr(AE::InvalidProgramId));
    let mut ix = w.env.ix_transfer_to_perps(&t, &market, PerpsAction::Open, args(1, SOL, px));
    ix.accounts[6].pubkey = anchor_lang::system_program::ID;
    expect_fail(w.env.send(&[ix], &wallet, &[]));

    // wrong escrow: a request account that is not ["request", vault, id]
    let mut ix = w.env.ix_transfer_to_perps(&t, &market, PerpsAction::Open, args(1, SOL, px));
    ix.accounts[5].pubkey = request_pda(&t.vault, 2);
    expect_err(w.env.send(&[ix], &wallet, &[]), aerr(AE::ConstraintSeeds));
    let mut ix = w.env.ix_transfer_to_perps(&t, &market, PerpsAction::Open, args(1, SOL, px));
    ix.accounts[5].pubkey = Pubkey::new_unique();
    expect_err(w.env.send(&[ix], &wallet, &[]), aerr(AE::ConstraintSeeds));

    // wrong signer: another wallet cannot move this vault's money
    let mallory = w.env.funded(10 * SOL);
    let mut ix = w.env.ix_transfer_to_perps(&t, &market, PerpsAction::Open, args(1, SOL, px));
    ix.accounts[0].pubkey = mallory.pubkey();
    expect_err(w.env.send(&[ix], &mallory, &[]), aerr(AE::ConstraintSeeds));

    // amount checks
    let ix = w.env.ix_transfer_to_perps(&t, &market, PerpsAction::Open, args(1, 10 * SOL + 1, px));
    expect_err(w.env.send(&[ix], &wallet, &[]), verr(VE::InsufficientBalance));
    let ix = w.env.ix_transfer_to_perps(&t, &market, PerpsAction::Open, args(1, 0, px));
    expect_err(w.env.send(&[ix], &wallet, &[]), verr(VE::ZeroAmount));

    // perps refuses a "vault" that is not a thyris-vault PDA, even if it signs
    let fake_vault = w.env.funded(SOL);
    let id = 77u64;
    let params = thyris_perps::OpenParams { request_id: id, side: Side::Long, collateral: SOL, leverage: 2, price_x18: px, tp_x18: 0, sl_x18: 0 };
    let ix = Instruction {
        program_id: thyris_perps::ID,
        accounts: thyris_perps::accounts::VaultRequest {
            vault: fake_vault.pubkey(),
            owner_wallet: mallory.pubkey(),
            config: config_pda(),
            market,
            position: position_pda(&fake_vault.pubkey(), &market, Side::Long),
            request: request_pda(&fake_vault.pubkey(), id),
            system_program: SYSTEM,
        }
        .to_account_metas(None),
        data: thyris_perps::instruction::RequestOpen { params }.data(),
    };
    expect_err(w.env.send(&[ix], &mallory, &[&fake_vault]), perr(PE::InvalidVault));

    assert_eq!(w.env.vault_free(&t.vault), free, "nothing left the vault");
    // the honest path works
    let (_, r) = w.env.open(&mut t, &market, Side::Long, SOL, 2, px);
    r.unwrap();
    assert_eq!(w.env.vault_free(&t.vault), free - SOL);
    // the same request id cannot be funded twice (the escrow already exists)
    t.next_request -= 1;
    let (_, r) = w.env.open(&mut t, &market, Side::Long, SOL, 2, px);
    expect_fail(r);
    assert_eq!(w.env.vault_free(&t.vault), free - SOL);
}

#[test]
fn payouts_go_only_to_the_originating_vault() {
    let mut w = world(test_params(), 1_000 * SOL, 1);
    let mut a = w.env.trader(10 * SOL);
    let b = w.env.trader(10 * SOL);
    let market = w.market(0);
    let px = w.twap(0);
    let (req, r) = w.env.open(&mut a, &market, Side::Long, SOL, 2, acceptable(Side::Long, true, px, SLIP_1PCT));
    r.unwrap();
    w.env.advance(2);
    // fulfill with another vault as destination
    let mut ix = w.env.ix_fulfill(&req);
    ix.accounts[7].pubkey = b.vault;
    let k = w.env.keeper.insecure_clone();
    expect_err(w.env.send(&[ix], &k, &[]), perr(PE::WrongDestination));
    w.env.fulfill(&req).unwrap();
    let pos = position_pda(&a.vault, &market, Side::Long);
    // liquidate / auto_close with another vault
    let mut ix = w.env.keeper_ix(&pos, false);
    ix.accounts[6].pubkey = b.vault;
    expect_err(w.env.send(&[ix], &k, &[]), perr(PE::WrongDestination));
    // cancel_expired with another vault
    let (req2, r) = w.env.open(&mut a, &market, Side::Short, SOL, 2, 1);
    r.unwrap();
    w.env.advance(200);
    let r2: ps::Request = w.env.get(&req2);
    let ix = Instruction {
        program_id: thyris_perps::ID,
        accounts: thyris_perps::accounts::CancelExpired { config: config_pda(), market: r2.market, vault: b.vault, request: req2 }.to_account_metas(None),
        data: thyris_perps::instruction::CancelExpired {}.data(),
    };
    expect_err(w.env.send(&[ix], &k, &[]), perr(PE::WrongDestination));
    w.env.cancel_expired(&req2).unwrap();
}

#[test]
fn recovery_blocks_new_positions_not_closes() {
    let mut w = world(test_params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let pos = w.open_filled(&mut t, 0, Side::Long, SOL, 2);
    let market = w.market(0);
    let px = w.twap(0);
    let (pending, r) = w.env.open(&mut t, &market, Side::Short, SOL, 2, 1);
    r.unwrap();
    let start = Instruction {
        program_id: thyris_vault::ID,
        accounts: thyris_vault::accounts::OwnerOnly { owner_wallet: t.wallet.pubkey(), vault: t.vault }.to_account_metas(None),
        data: thyris_vault::instruction::RecoveryStart {}.data(),
    };
    let wallet = t.wallet.insecure_clone();
    w.env.ok(&[start], &wallet, &[]);
    // no new transfers
    let (_, r) = w.env.open(&mut t, &market, Side::Long, SOL, 2, px * 2);
    expect_err(r, verr(VE::RecoveryActive));
    // the pending open is refunded at fill (reason 4)
    w.env.advance(2);
    let m = w.env.fulfill(&pending).unwrap();
    assert_eq!(events::<ev::RequestRefunded>(&m)[0].reason, 4);
    // closing works during recovery and the payout lands in the vault
    let before = w.env.lamports(&t.vault);
    let m = w.close_filled(&mut t, &pos, None);
    let pc = &events::<ev::PositionClosed>(&m)[0];
    assert!(w.env.lamports(&t.vault) > before + pc.payout);
}
