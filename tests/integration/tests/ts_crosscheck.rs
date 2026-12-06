//! Cross-check with packages/pq: a withdrawal signed by the TypeScript implementation is accepted
//! on chain and matches the Rust derivation byte for byte.
//! Regenerate the fixture with tests/integration/fixtures/gen-ts-crosscheck.sh (needs node + tsx).
use thyris_integration::*;

pub const OWNER_SEED: [u8; 32] = [0x11; 32];
pub const SECRET: [u8; 32] = [0x42; 32];

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn print_inputs() {
    let owner = Keypair::new_from_array(OWNER_SEED);
    let vault = vault_pda(&owner.pubkey(), 0);
    println!("owner {} vault {} vault_hex {} program_hex {}", owner.pubkey(), vault, hex(vault.as_ref()), hex(thyris_vault::ID.as_ref()));
}

#[test]
fn typescript_signature_is_accepted_on_chain() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/ts-crosscheck.json");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).expect("run fixtures/gen-ts-crosscheck.sh")).unwrap();
    let g = |k: &str| unhex(v[k].as_str().unwrap());
    let owner = Keypair::new_from_array(OWNER_SEED);
    let vault = vault_pda(&owner.pubkey(), 0);
    assert_eq!(g("vault"), vault.as_ref());
    assert_eq!(g("program_id"), thyris_vault::ID.as_ref());
    assert_eq!(g("cluster_id"), thyris_vault::digest::CLUSTER_ID);
    let amount: u64 = v["amount"].as_str().unwrap().parse().unwrap();
    let expiry: u64 = v["expiry_slot"].as_str().unwrap().parse().unwrap();
    let dest = Pubkey::new_from_array(g("destination").try_into().unwrap());
    let pk0: [u8; 41] = g("pk_epoch0").try_into().unwrap();
    let pk1: [u8; 41] = g("pk_epoch1").try_into().unwrap();
    let sig: [u8; 849] = g("signature").try_into().unwrap();

    // Rust derivation and signing give the same bytes
    let vb = vault.to_bytes();
    assert_eq!(pq::public_key(&SECRET, &vb, 0), pk0);
    assert_eq!(pq::public_key(&SECRET, &vb, 1), pk1);
    let d = thyris_vault::digest::withdraw_digest(&thyris_vault::ID.to_bytes(), &thyris_vault::digest::CLUSTER_ID, &vb, 0, amount, &dest.to_bytes(), &pk1, expiry);
    assert_eq!(d.to_vec(), g("digest"));
    assert_eq!(pq::sign(&pq::derive_key(&SECRET, &vb, 0), &d), sig);

    // and the program accepts the TypeScript signature
    let mut env = Env::bare();
    env.set_clock(expiry - 1_000, START_TS);
    env.fund(&owner.pubkey(), 10 * SOL);
    env.ok(&[Env::ix_open_vault(&owner.pubkey(), 0, pk0), Env::ix_deposit(&owner.pubkey(), &vault, 3 * SOL)], &owner, &[]);
    let payer = env.funded(SOL);
    env.ok(&[Env::ix_withdraw_pq(&vault, &dest, amount, pk1, expiry, &sig)], &payer, &[]);
    assert_eq!(env.lamports(&dest), amount);
    let st: thyris_vault::Vault = env.get(&vault);
    assert_eq!((st.epoch, st.pq_pubkey), (1, pk1));
}
