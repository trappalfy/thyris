//! Vault keys exactly as packages/pq derives them (HKDF-SHA256 per vault and epoch, deterministic
//! salt), signed with the upstream `solana-winternitz =0.3.0` crate. Test-only.
use hkdf::Hkdf;
use sha2::Sha256;
use solana_winternitz::hazmat::{OneTime, SecretKey};

pub const PK_LEN: usize = 41;
pub const SIG_LEN: usize = 849;
const CHAINS_N: usize = 36 * 23;

pub struct EpochKey {
    pub epoch_key: [u8; 32],
    pub sk: SecretKey,
    pub pk: [u8; PK_LEN],
}

pub fn derive_epoch_key(secret: &[u8; 32], vault: &[u8; 32], epoch: u64) -> [u8; 32] {
    let mut info = b"thyris/wots".to_vec();
    info.extend_from_slice(vault);
    info.extend_from_slice(&epoch.to_le_bytes());
    let mut out = [0u8; 32];
    Hkdf::<Sha256>::new(None, secret).expand(&info, &mut out).unwrap();
    out
}

fn expand(prk: &[u8; 32], info: &[u8], out: &mut [u8]) {
    Hkdf::<Sha256>::from_prk(prk).unwrap().expand(info, out).unwrap();
}

pub fn derive_key(secret: &[u8; 32], vault: &[u8; 32], epoch: u64) -> EpochKey {
    let epoch_key = derive_epoch_key(secret, vault, epoch);
    let mut okm = vec![0u8; CHAINS_N + 18];
    expand(&epoch_key, b"thyris/wots/v1/key", &mut okm);
    let p: [u8; 18] = okm[CHAINS_N..].try_into().unwrap();
    let sk = SecretKey::from_secrets(&okm[..CHAINS_N], p).unwrap();
    let pk = sk.verifying_key().to_bytes();
    EpochKey { epoch_key, sk, pk }
}

pub fn public_key(secret: &[u8; 32], vault: &[u8; 32], epoch: u64) -> [u8; PK_LEN] {
    derive_key(secret, vault, epoch).pk
}

/// Deterministic salt (smallest counter whose encoding hits the target sum), like packages/pq.
pub fn sign(key: &EpochKey, digest: &[u8; 32]) -> [u8; SIG_LEN] {
    for c in 0u32..4096 {
        let mut info = b"thyris/wots/v1/salt".to_vec();
        info.extend_from_slice(digest);
        info.extend_from_slice(&c.to_le_bytes());
        let mut salt = [0u8; 21];
        expand(&key.epoch_key, &info, &mut salt);
        if let Some(sig) = key.sk.sign_at_with_salt(0, digest, &salt) {
            return sig.to_bytes();
        }
    }
    panic!("salt search exhausted");
}

/// Any salt (for tests that need a target-sum miss): returns (salt, hits_target).
pub fn salt_hits(key: &EpochKey, digest: &[u8; 32], salt: &[u8; 21]) -> bool {
    key.sk.sign_at_with_salt(0, digest, salt).is_some()
}
