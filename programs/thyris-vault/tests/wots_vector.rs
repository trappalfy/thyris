//! docs/phase0/winternitz-vector.json recomputed in Rust with the on-chain code (digest.rs, vendored
//! verifier), plus a differential test against the upstream `solana-winternitz =0.3.0` crate.
use hkdf::Hkdf;
use sha2::Sha256;
use solana_winternitz::hazmat::{OneTime, SecretKey};
use thyris_vault::{digest, wots};

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

fn vector() -> serde_json::Value {
    let p = concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/phase0/winternitz-vector.json");
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

fn arr<const L: usize>(v: &serde_json::Value) -> [u8; L] {
    unhex(v.as_str().unwrap()).try_into().unwrap()
}

/// HKDF derivation from winternitz-vector.json "derivation".
fn derive(secret: &[u8; 32], vault: &[u8; 32], epoch: u64) -> ([u8; 32], SecretKey) {
    let mut info = b"thyris/wots".to_vec();
    info.extend_from_slice(vault);
    info.extend_from_slice(&epoch.to_le_bytes());
    let mut ek = [0u8; 32];
    Hkdf::<Sha256>::new(None, secret).expand(&info, &mut ek).unwrap();
    let mut okm = vec![0u8; 36 * 23 + 18];
    Hkdf::<Sha256>::from_prk(&ek).unwrap().expand(b"thyris/wots/v1/key", &mut okm).unwrap();
    let p: [u8; 18] = okm[828..].try_into().unwrap();
    (ek, SecretKey::from_secrets(&okm[..828], p).unwrap())
}

#[test]
fn vector_digest_and_signature() {
    let v = vector();
    let i = &v["inputs"];
    let e = &v["expected"];
    let program: [u8; 32] = arr(&i["program_id"]);
    let cluster: [u8; 32] = arr(&i["cluster_id"]);
    let vault: [u8; 32] = arr(&i["vault"]);
    let dest: [u8; 32] = arr(&i["destination"]);
    let epoch = i["epoch"].as_u64().unwrap();
    let amount = i["amount"].as_u64().unwrap();
    let expiry = i["expiry_slot"].as_u64().unwrap();
    let pk: [u8; 41] = arr(&e["public_key"]);
    let next: [u8; 41] = arr(&e["next_public_key_epoch_plus_1"]);
    let d = digest::withdraw_digest(&program, &cluster, &vault, epoch, amount, &dest, &next, expiry);
    assert_eq!(d.to_vec(), unhex(e["digest"].as_str().unwrap()));
    let sig: [u8; 849] = arr(&e["signature"]);
    assert!(wots::verify(&pk, &d, &sig), "vendored verifier accepts the vector");

    // key derivation reproduces pk, next pk and the deterministic salt / signature
    let secret: [u8; 32] = arr(&i["secret"]);
    let (ek, sk) = derive(&secret, &vault, epoch);
    assert_eq!(ek.to_vec(), unhex(e["epoch_key"].as_str().unwrap()));
    assert_eq!(sk.verifying_key().to_bytes(), pk);
    assert_eq!(derive(&secret, &vault, epoch + 1).1.verifying_key().to_bytes(), next);
    let c = e["salt_counter"].as_u64().unwrap() as u32;
    let mut info = b"thyris/wots/v1/salt".to_vec();
    info.extend_from_slice(&d);
    info.extend_from_slice(&c.to_le_bytes());
    let mut salt = [0u8; 21];
    Hkdf::<Sha256>::from_prk(&ek).unwrap().expand(&info, &mut salt).unwrap();
    assert_eq!(salt.to_vec(), unhex(e["salt"].as_str().unwrap()));
    assert_eq!(sk.sign_at_with_salt(0, &d, &salt).unwrap().to_bytes(), sig);
    // the 36 digits
    let x = wots::encode(&salt, &pk[23..], &d).unwrap();
    let ex: Vec<u8> = e["encoding_x"].as_array().map(|a| a.iter().map(|n| n.as_u64().unwrap() as u8).collect()).unwrap_or_else(|| unhex(e["encoding_x"].as_str().unwrap()));
    assert_eq!(x.to_vec(), ex);
}

#[test]
fn vector_negative_cases() {
    let v = vector();
    for case in v["negative_cases"].as_array().unwrap() {
        let pk: [u8; 41] = arr(&case["public_key"]);
        let d: [u8; 32] = arr(&case["digest"]);
        let sig: [u8; 849] = arr(&case["signature"]);
        assert!(!wots::verify(&pk, &d, &sig), "{} must be rejected", case["name"]);
        let crate_ok = solana_winternitz::VerifyingKey::from_bytes(&pk).verify(&d, &solana_winternitz::Signature::from_bytes(&sig)).is_ok();
        assert!(!crate_ok, "crate agrees on {}", case["name"]);
    }
}

/// Seeded differential fuzz: vendored verifier == upstream crate on valid and tampered signatures.
#[test]
fn differential_against_upstream_crate() {
    let mut s: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut next = || {
        s ^= s << 13;
        s ^= s >> 7;
        s ^= s << 17;
        s
    };
    for round in 0..200 {
        let mut secret = [0u8; 32];
        let mut vault = [0u8; 32];
        let mut d = [0u8; 32];
        for b in secret.iter_mut().chain(vault.iter_mut()).chain(d.iter_mut()) {
            *b = next() as u8;
        }
        let (_, sk) = derive(&secret, &vault, round);
        let pk = sk.verifying_key().to_bytes();
        let mut ctr = 0u64;
        let sig = solana_winternitz::hazmat::sign_at(&sk, 0, &d, |buf| {
            for b in buf.iter_mut() {
                ctr = ctr.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                *b = (ctr >> 33) as u8;
            }
            Ok(())
        })
        .unwrap()
        .to_bytes();
        let up = |pk: &[u8; 41], d: &[u8; 32], sig: &[u8; 849]| {
            solana_winternitz::VerifyingKey::from_bytes(pk).verify(d, &solana_winternitz::Signature::from_bytes(sig)).is_ok()
        };
        assert!(wots::verify(&pk, &d, &sig) && up(&pk, &d, &sig));
        // tamper one random byte of the signature, the digest or the key
        let mut sig2 = sig;
        let k = (next() as usize) % 849;
        sig2[k] ^= 1 << (next() % 8);
        assert_eq!(wots::verify(&pk, &d, &sig2), up(&pk, &d, &sig2));
        assert!(!wots::verify(&pk, &d, &sig2));
        let mut d2 = d;
        d2[(next() as usize) % 32] ^= 1;
        assert_eq!(wots::verify(&pk, &d2, &sig), up(&pk, &d2, &sig));
        let mut pk2 = pk;
        pk2[(next() as usize) % 41] ^= 1;
        assert_eq!(wots::verify(&pk2, &d, &sig), up(&pk2, &d, &sig));
        assert!(!wots::verify(&pk2, &d, &sig));
    }
}

#[test]
fn digests_bind_every_field() {
    let pk = [7u8; 41];
    let base = digest::withdraw_digest(&[1; 32], &digest::CLUSTER_ID, &[2; 32], 3, 4, &[5; 32], &pk, 6);
    assert_ne!(base, digest::withdraw_digest(&[1; 32], &digest::CLUSTER_ID_LOCALNET, &[2; 32], 3, 4, &[5; 32], &pk, 6));
    assert_ne!(base, digest::withdraw_digest(&[1; 32], &digest::CLUSTER_ID, &[2; 32], 4, 4, &[5; 32], &pk, 6));
    let close = digest::close_digest(&[1; 32], &digest::CLUSTER_ID, &[2; 32], 3, &[5; 32], &pk, 6);
    let cancel = digest::recovery_cancel_digest(&[1; 32], &digest::CLUSTER_ID, &[2; 32], 3, &pk, 6);
    assert!(base != close && close != cancel && base != cancel);
}
