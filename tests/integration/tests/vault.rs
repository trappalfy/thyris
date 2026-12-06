//! thyris-vault: Winternitz withdraw / close / recovery, key rotation, tx size and CU.
use anchor_lang::error::ErrorCode as AE;
use thyris_integration::*;
use thyris_vault::digest::{self, CLUSTER_ID, CLUSTER_ID_LOCALNET};
use thyris_vault::VaultError as VE;

const COMPUTE_BUDGET: Pubkey = anchor_lang::prelude::pubkey!("ComputeBudget111111111111111111111111111111");

fn setup(deposit: u64) -> (Env, Trader, Keypair) {
    let mut env = Env::bare();
    let t = env.trader(deposit);
    let payer = env.funded(SOL);
    (env, t, payer)
}

fn withdraw(env: &mut Env, payer: &Keypair, t: &Trader, dest: &Pubkey, amount: u64, next: [u8; 41], expiry: u64, sig: &[u8; 849]) -> TxResult {
    let ix = Env::ix_withdraw_pq(&t.vault, dest, amount, next, expiry, sig);
    env.send(&[ix], payer, &[])
}

#[test]
fn open_and_deposit() {
    let (mut env, t, payer) = setup(5 * SOL);
    let v = env.vault(&t);
    assert_eq!(v.owner_wallet, t.wallet.pubkey());
    assert_eq!(v.epoch, 0);
    assert_eq!(v.pq_pubkey, pq::public_key(&t.secret, &t.vault.to_bytes(), 0));
    assert_eq!(env.vault_free(&t.vault), 5 * SOL);
    // anyone can top up
    let m = env.ok(&[Env::ix_deposit(&payer.pubkey(), &t.vault, SOL / 2)], &payer, &[]);
    assert_eq!(env.vault_free(&t.vault), 5 * SOL + SOL / 2);
    let ev = events::<thyris_vault::Deposited>(&m);
    assert_eq!(ev[0].amount, SOL / 2);
    assert_eq!(ev[0].balance, 5 * SOL + SOL / 2);
    // a second vault index for the same wallet is independent; same index twice fails
    let pk = pq::public_key(&t.secret, &vault_pda(&t.wallet.pubkey(), 1).to_bytes(), 0);
    env.ok(&[Env::ix_open_vault(&t.wallet.pubkey(), 1, pk)], &t.wallet, &[]);
    expect_fail(env.send(&[Env::ix_open_vault(&t.wallet.pubkey(), 1, pk)], &t.wallet, &[]));
    // an all-zero key is refused
    expect_err(env.send(&[Env::ix_open_vault(&t.wallet.pubkey(), 2, [0; 41])], &t.wallet, &[]), verr(VE::InvalidPqKey));
}

#[test]
fn withdraw_pq_valid_rotates_and_pays() {
    let (mut env, t, payer) = setup(5 * SOL);
    let dest = Pubkey::new_unique();
    let expiry = env.slot + 100;
    let (next, sig) = env.sign_withdraw(&t, 2 * SOL, &dest, expiry);
    let m = withdraw(&mut env, &payer, &t, &dest, 2 * SOL, next, expiry, &sig).unwrap();
    println!("withdraw_pq CU (no CB ix): {}", m.compute_units_consumed);
    assert_eq!(env.lamports(&dest), 2 * SOL);
    assert_eq!(env.vault_free(&t.vault), 3 * SOL);
    let v = env.vault(&t);
    assert_eq!(v.epoch, 1);
    assert_eq!(v.pq_pubkey, next);
    let ev = events::<thyris_vault::PqWithdrawal>(&m);
    assert_eq!((ev[0].outcome, ev[0].epoch, ev[0].new_epoch, ev[0].amount), (thyris_vault::OUTCOME_EXECUTED, 0, 1, 2 * SOL));

    // replay of the same signature after rotation (old key) is rejected: the replayed message names
    // the now-current key as "next" (SameKey), and the signature does not verify under the new key
    // for the new epoch's digest either
    expect_err(withdraw(&mut env, &payer, &t, &dest, 2 * SOL, next, expiry, &sig), verr(VE::SameKey));
    let vb = t.vault.to_bytes();
    let d1 = digest::withdraw_digest(&thyris_vault::ID.to_bytes(), &CLUSTER_ID, &vb, 1, 2 * SOL, &dest.to_bytes(), &next, expiry);
    assert!(!thyris_vault::wots::verify(&next, &d1, &sig));
    let other_next = pq::public_key(&t.secret, &vb, 2);
    expect_err(withdraw(&mut env, &payer, &t, &dest, 2 * SOL, other_next, expiry, &sig), verr(VE::InvalidSignature));

    // the next epoch's key works, to an existing system account
    let (next2, sig2) = env.sign_withdraw(&t, SOL, &dest, expiry);
    withdraw(&mut env, &payer, &t, &dest, SOL, next2, expiry, &sig2).unwrap();
    assert_eq!(env.lamports(&dest), 3 * SOL);
    assert_eq!(env.vault(&t).epoch, 2);
}

#[test]
fn withdraw_pq_rejections() {
    let (mut env, t, payer) = setup(5 * SOL);
    let dest = Pubkey::new_unique();
    let expiry = env.slot + 100;
    let (next, sig) = env.sign_withdraw(&t, SOL, &dest, expiry);
    let bad = verr(VE::InvalidSignature);

    // altered message: amount + 1, other destination, other expiry, other next key
    expect_err(withdraw(&mut env, &payer, &t, &dest, SOL + 1, next, expiry, &sig), bad);
    expect_err(withdraw(&mut env, &payer, &t, &Pubkey::new_unique(), SOL, next, expiry, &sig), bad);
    expect_err(withdraw(&mut env, &payer, &t, &dest, SOL, next, expiry + 1, &sig), bad);
    let mut other_next = next;
    other_next[0] ^= 1;
    expect_err(withdraw(&mut env, &payer, &t, &dest, SOL, other_next, expiry, &sig), bad);

    // foreign key: a different secret signs the same message
    let vb = t.vault.to_bytes();
    let d = digest::withdraw_digest(&thyris_vault::ID.to_bytes(), &CLUSTER_ID, &vb, 0, SOL, &dest.to_bytes(), &next, expiry);
    let foreign = pq::sign(&pq::derive_key(&[9u8; 32], &vb, 0), &d);
    expect_err(withdraw(&mut env, &payer, &t, &dest, SOL, next, expiry, &foreign), bad);
    // the epoch-1 key of the right secret (future key) is foreign too
    let future = pq::sign(&pq::derive_key(&t.secret, &vb, 1), &d);
    expect_err(withdraw(&mut env, &payer, &t, &dest, SOL, next, expiry, &future), bad);

    // other deployment: signed for the localnet cluster id
    let d_local = digest::withdraw_digest(&thyris_vault::ID.to_bytes(), &CLUSTER_ID_LOCALNET, &vb, 0, SOL, &dest.to_bytes(), &next, expiry);
    let sig_local = pq::sign(&pq::derive_key(&t.secret, &vb, 0), &d_local);
    expect_err(withdraw(&mut env, &payer, &t, &dest, SOL, next, expiry, &sig_local), bad);

    // broken target sum: change the salt until the encoding misses 297
    let key = pq::derive_key(&t.secret, &vb, 0);
    let mut miss = sig;
    for b in 0..=255u8 {
        miss[0] = b;
        let salt: [u8; 21] = miss[..21].try_into().unwrap();
        if !pq::salt_hits(&key, &d, &salt) {
            break;
        }
    }
    expect_err(withdraw(&mut env, &payer, &t, &dest, SOL, next, expiry, &miss), bad);

    // one chain element flipped
    let mut flipped = sig;
    flipped[21 + 5 * 23] ^= 0x01;
    expect_err(withdraw(&mut env, &payer, &t, &dest, SOL, next, expiry, &flipped), bad);

    // next key equal to the current one
    let cur = env.vault(&t).pq_pubkey;
    let d_same = digest::withdraw_digest(&thyris_vault::ID.to_bytes(), &CLUSTER_ID, &vb, 0, SOL, &dest.to_bytes(), &cur, expiry);
    let sig_same = pq::sign(&key, &d_same);
    expect_err(withdraw(&mut env, &payer, &t, &dest, SOL, cur, expiry, &sig_same), verr(VE::SameKey));

    // exact instruction length: one trailing byte or one missing byte fails to deserialize
    let mut ix = Env::ix_withdraw_pq(&t.vault, &dest, SOL, next, expiry, &sig);
    assert_eq!(ix.data.len(), 1 + 8 + 41 + 8 + 849);
    ix.data.push(0);
    expect_err(env.send(&[ix.clone()], &payer, &[]), aerr(AE::InstructionDidNotDeserialize));
    ix.data.truncate(ix.data.len() - 2);
    expect_err(env.send(&[ix], &payer, &[]), aerr(AE::InstructionDidNotDeserialize));

    // nothing moved, key unchanged; the original signature still works
    assert_eq!(env.vault(&t).epoch, 0);
    withdraw(&mut env, &payer, &t, &dest, SOL, next, expiry, &sig).unwrap();
    assert_eq!(env.lamports(&dest), SOL);
}

fn outcome_of(m: &TransactionMetadata) -> u8 {
    events::<thyris_vault::PqWithdrawal>(m)[0].outcome
}

#[test]
fn withdraw_pq_valid_but_unexecutable_still_rotates() {
    let (mut env, t, payer) = setup(5 * SOL);
    let dest = Pubkey::new_unique();

    // expired
    let expiry = env.slot - 1;
    let (next, sig) = env.sign_withdraw(&t, SOL, &dest, expiry);
    let m = withdraw(&mut env, &payer, &t, &dest, SOL, next, expiry, &sig).unwrap();
    assert_eq!(outcome_of(&m), thyris_vault::OUTCOME_EXPIRED);
    assert_eq!(env.lamports(&dest), 0);
    assert_eq!(env.vault(&t).epoch, 1);
    assert_eq!(env.vault(&t).pq_pubkey, next);

    // more than the free balance
    let expiry = env.slot + 50;
    let (next, sig) = env.sign_withdraw(&t, 5 * SOL + 1, &dest, expiry);
    let m = withdraw(&mut env, &payer, &t, &dest, 5 * SOL + 1, next, expiry, &sig).unwrap();
    assert_eq!(outcome_of(&m), thyris_vault::OUTCOME_INSUFFICIENT_BALANCE);
    assert_eq!(env.vault(&t).epoch, 2);

    // destination = the vault itself
    let (next, sig) = env.sign_withdraw(&t, SOL, &t.vault, expiry);
    let m = withdraw(&mut env, &payer, &t, &t.vault, SOL, next, expiry, &sig).unwrap();
    assert_eq!(outcome_of(&m), thyris_vault::OUTCOME_BAD_DESTINATION);

    // executable destination
    let exe = thyris_perps::ID;
    let before = env.lamports(&exe);
    let (next, sig) = env.sign_withdraw(&t, SOL, &exe, expiry);
    let r = withdraw(&mut env, &payer, &t, &exe, SOL, next, expiry, &sig);
    if let Ok(m) = &r {
        assert_eq!(outcome_of(m), thyris_vault::OUTCOME_BAD_DESTINATION);
    }
    assert_eq!(env.lamports(&exe), before);

    // destination would stay below rent exemption
    let (next, sig) = env.sign_withdraw(&t, 1_000, &dest, expiry);
    let m = withdraw(&mut env, &payer, &t, &dest, 1_000, next, expiry, &sig).unwrap();
    assert_eq!(outcome_of(&m), thyris_vault::OUTCOME_DESTINATION_RENT);
    assert_eq!(env.lamports(&dest), 0);

    // amount 0: pure key rotation
    let e = env.vault(&t).epoch;
    let (next, sig) = env.sign_withdraw(&t, 0, &dest, expiry);
    let m = withdraw(&mut env, &payer, &t, &dest, 0, next, expiry, &sig).unwrap();
    assert_eq!(outcome_of(&m), thyris_vault::OUTCOME_EXECUTED);
    assert_eq!(env.vault(&t).epoch, e + 1);
    assert_eq!(env.vault_free(&t.vault), 5 * SOL);
}

#[test]
fn withdraw_pq_fits_one_transaction() {
    let (mut env, t, payer) = setup(5 * SOL);
    let dest = Pubkey::new_unique();
    let expiry = env.slot + 100;
    let (next, sig) = env.sign_withdraw(&t, SOL, &dest, expiry);
    let mut limit = vec![2u8];
    limit.extend_from_slice(&120_000u32.to_le_bytes());
    let mut price = vec![3u8];
    price.extend_from_slice(&1_000u64.to_le_bytes());
    let ixs = vec![
        Instruction { program_id: COMPUTE_BUDGET, accounts: vec![], data: limit },
        Instruction { program_id: COMPUTE_BUDGET, accounts: vec![], data: price },
        Env::ix_withdraw_pq(&t.vault, &dest, SOL, next, expiry, &sig),
    ];
    let msg = solana_message::Message::new(&ixs, Some(&payer.pubkey()));
    let size = 1 + 64 + msg.serialize().len();
    println!("withdraw_pq legacy tx size with SetComputeUnitLimit + SetComputeUnitPrice: {size} B (limit 1232)");
    assert!(size <= 1232, "tx too large: {size}");
    let m = env.ok(&ixs, &payer, &[]);
    println!("withdraw_pq CU (with 2 CB ix): {}", m.compute_units_consumed);
    assert_eq!(env.lamports(&dest), SOL);
}

#[test]
fn close_vault_with_signature() {
    let (mut env, t, payer) = setup(3 * SOL);
    let dest = Pubkey::new_unique();
    let vb = t.vault.to_bytes();
    let all = env.lamports(&t.vault);
    let close_ix = |env: &Env, expiry: u64| {
        let v = env.vault(&t);
        let next = pq::public_key(&t.secret, &vb, v.epoch + 1);
        let d = digest::close_digest(&thyris_vault::ID.to_bytes(), &CLUSTER_ID, &vb, v.epoch, &dest.to_bytes(), &next, expiry);
        let sig = pq::sign(&pq::derive_key(&t.secret, &vb, v.epoch), &d);
        Instruction {
            program_id: thyris_vault::ID,
            accounts: thyris_vault::accounts::ClosePq { vault: t.vault, destination: dest }.to_account_metas(None),
            data: thyris_vault::instruction::CloseVault { next_pk: next, expiry_slot: expiry, sig: thyris_vault::WotsSignature::from_bytes(&sig) }.data(),
        }
    };
    // expired: rotates, vault stays
    let ix = close_ix(&env, env.slot - 1);
    let m = env.ok(&[ix], &payer, &[]);
    assert_eq!(events::<thyris_vault::VaultClosed>(&m)[0].outcome, thyris_vault::OUTCOME_EXPIRED);
    assert_eq!(env.vault(&t).epoch, 1);
    // a withdraw signature cannot close (different tag)
    let (next, wsig) = env.sign_withdraw(&t, 0, &dest, env.slot + 10);
    let wrong = Instruction {
        program_id: thyris_vault::ID,
        accounts: thyris_vault::accounts::ClosePq { vault: t.vault, destination: dest }.to_account_metas(None),
        data: thyris_vault::instruction::CloseVault { next_pk: next, expiry_slot: env.slot + 10, sig: thyris_vault::WotsSignature::from_bytes(&wsig) }.data(),
    };
    expect_err(env.send(&[wrong], &payer, &[]), verr(VE::InvalidSignature));
    // valid: the balance above rent to the destination; the vault stays as a closed tombstone (M1)
    let rent = env.rent(thyris_vault::VAULT_SPACE);
    let ix = close_ix(&env, env.slot + 10);
    let m = env.ok(&[ix], &payer, &[]);
    let ev = &events::<thyris_vault::VaultClosed>(&m)[0];
    assert_eq!((ev.outcome, ev.amount), (thyris_vault::OUTCOME_EXECUTED, all - rent));
    assert_eq!(env.lamports(&dest), all - rent);
    assert_eq!(env.lamports(&t.vault), rent);
    let v = env.vault(&t);
    assert!(v.closed);
    assert_eq!((v.epoch, v.pq_pubkey), (2, pq::public_key(&t.secret, &vb, 2)));
}

/// M1: a closed vault cannot be re-created with a new key, takes no deposits or new positions,
/// and a payout that lands later is withdrawable only with the vault key.
#[test]
fn closed_vault_is_a_tombstone() {
    let (mut env, t, payer) = setup(3 * SOL);
    let dest = Pubkey::new_unique();
    let vb = t.vault.to_bytes();
    let v = env.vault(&t);
    let next = pq::public_key(&t.secret, &vb, v.epoch + 1);
    let d = digest::close_digest(&thyris_vault::ID.to_bytes(), &CLUSTER_ID, &vb, v.epoch, &dest.to_bytes(), &next, env.slot + 10);
    let sig = pq::sign(&pq::derive_key(&t.secret, &vb, v.epoch), &d);
    let ix = Instruction {
        program_id: thyris_vault::ID,
        accounts: thyris_vault::accounts::ClosePq { vault: t.vault, destination: dest }.to_account_metas(None),
        data: thyris_vault::instruction::CloseVault { next_pk: next, expiry_slot: env.slot + 10, sig: thyris_vault::WotsSignature::from_bytes(&sig) }.data(),
    };
    env.ok(&[ix], &payer, &[]);
    assert!(env.vault(&t).closed);
    // the wallet alone cannot re-open the PDA with a key of its choosing
    let w = t.wallet.insecure_clone();
    expect_fail(env.send(&[Env::ix_open_vault(&w.pubkey(), 0, [7u8; 41])], &w, &[]));
    assert_eq!(env.vault(&t).pq_pubkey, next);
    // no deposits
    expect_err(env.send(&[Env::ix_deposit(&w.pubkey(), &t.vault, SOL)], &w, &[]), verr(VE::VaultClosed));
    // a late payout (perps credits lamports directly) stays withdrawable with the vault key
    env.fund(&t.vault, SOL / 2);
    let expiry = env.slot + 10;
    let (n2, wsig) = env.sign_withdraw(&t, SOL / 2, &dest, expiry);
    let before = env.lamports(&dest);
    withdraw(&mut env, &payer, &t, &dest, SOL / 2, n2, expiry, &wsig).unwrap();
    assert_eq!(env.lamports(&dest), before + SOL / 2);
}

fn ix_owner(t: &Trader, finish: bool) -> Instruction {
    Instruction {
        program_id: thyris_vault::ID,
        accounts: thyris_vault::accounts::OwnerOnly { owner_wallet: t.wallet.pubkey(), vault: t.vault }.to_account_metas(None),
        data: if finish { thyris_vault::instruction::RecoveryFinish {}.data() } else { thyris_vault::instruction::RecoveryStart {}.data() },
    }
}

fn ix_cancel(env: &Env, t: &Trader, secret: &[u8; 32], expiry: u64) -> Instruction {
    let vb = t.vault.to_bytes();
    let v = env.vault(t);
    let next = pq::public_key(&t.secret, &vb, v.epoch + 1);
    let d = digest::recovery_cancel_digest(&thyris_vault::ID.to_bytes(), &CLUSTER_ID, &vb, v.epoch, &next, expiry);
    let sig = pq::sign(&pq::derive_key(secret, &vb, v.epoch), &d);
    Instruction {
        program_id: thyris_vault::ID,
        accounts: thyris_vault::accounts::PqOnly { vault: t.vault }.to_account_metas(None),
        data: thyris_vault::instruction::RecoveryCancel { next_pk: next, expiry_slot: expiry, sig: thyris_vault::WotsSignature::from_bytes(&sig) }.data(),
    }
}

#[test]
fn recovery_start_cancel_finish() {
    let (mut env, t, payer) = setup(4 * SOL);
    let w = t.wallet.insecure_clone();

    // nothing to finish yet
    expect_err(env.send(&[ix_owner(&t, true)], &w, &[]), verr(VE::RecoveryNotActive));
    // only the owner wallet starts it
    let stranger = env.funded(SOL);
    let mut ix = ix_owner(&t, false);
    ix.accounts[0].pubkey = stranger.pubkey();
    expect_err(env.send(&[ix], &stranger, &[]), aerr(AE::ConstraintHasOne));

    let m = env.ok(&[ix_owner(&t, false)], &w, &[]);
    let ev = &events::<thyris_vault::RecoveryStarted>(&m)[0];
    assert_eq!(ev.unlock_at - ev.started_at, 14 * 24 * 3600);
    assert!(env.vault(&t).recovery.active);
    expect_err(env.send(&[ix_owner(&t, false)], &w, &[]), verr(VE::RecoveryActive));

    // a stranger's key cannot cancel
    expect_err(env.send(&[ix_cancel(&env, &t, &[7u8; 32], env.slot + 10)], &payer, &[]), verr(VE::InvalidSignature));
    // the vault key cancels (and rotates)
    let ix = ix_cancel(&env, &t, &t.secret, env.slot + 10);
    let m = env.ok(&[ix], &payer, &[]);
    assert_eq!(events::<thyris_vault::RecoveryCancelled>(&m)[0].outcome, thyris_vault::OUTCOME_EXECUTED);
    let v = env.vault(&t);
    assert!(!v.recovery.active);
    assert_eq!(v.epoch, 1);
    // cancelling when nothing runs still consumes the key
    let ix = ix_cancel(&env, &t, &t.secret, env.slot + 10);
    let m = env.ok(&[ix], &payer, &[]);
    assert_eq!(events::<thyris_vault::RecoveryCancelled>(&m)[0].outcome, thyris_vault::OUTCOME_NOTHING_TO_CANCEL);
    assert_eq!(env.vault(&t).epoch, 2);

    // start again, wait: too early, then 14 days later the owner wallet gets the free balance
    env.ok(&[ix_owner(&t, false)], &w, &[]);
    env.advance_time(14 * 24 * 3600 - 10);
    expect_err(env.send(&[ix_owner(&t, true)], &w, &[]), verr(VE::RecoveryLocked));
    // an expired cancel only rotates
    let ix = ix_cancel(&env, &t, &t.secret, env.slot - 1);
    let m = env.ok(&[ix], &payer, &[]);
    assert_eq!(events::<thyris_vault::RecoveryCancelled>(&m)[0].outcome, thyris_vault::OUTCOME_EXPIRED);
    assert!(env.vault(&t).recovery.active);
    env.advance_time(10);
    let before = env.lamports(&w.pubkey());
    let m = env.ok(&[ix_owner(&t, true)], &w, &[]);
    let fee = 5_000;
    assert_eq!(env.lamports(&w.pubkey()), before + 4 * SOL - fee);
    assert_eq!(events::<thyris_vault::RecoveryFinished>(&m)[0].amount, 4 * SOL);
    assert_eq!(env.vault_free(&t.vault), 0);
    assert!(!env.vault(&t).recovery.active);
}
