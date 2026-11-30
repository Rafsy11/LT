use crate::napi_http_error;
use aes_gcm::aead::{AeadInOut, Generate, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce, Tag};
use bcrypt::BcryptError;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use hkdf::Hkdf;
use napi::bindgen_prelude::*;
use napi::Task;
use napi_derive::napi;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};

const FOPSENC1_MAGIC: &[u8; 8] = b"FOPSENC1";
const HKDF_SALT: &[u8] = b"fiberops-backup-salt-v1";
const HKDF_INFO: &[u8] = b"fiberops-aes-256-gcm-backup-v1";
const DEFAULT_BCRYPT_COST: u32 = 10;

#[napi(object, use_nullable)]
#[derive(Debug, Clone)]
pub struct BackupKeyMaterial {
    pub explicit_key: Option<String>,
    pub hmac_secret: Option<String>,
}

#[napi(object)]
pub struct EncryptedBackupResult {
    pub encrypted: Buffer,
    pub sha256_hex: String,
}

pub fn derive_backup_key(
    explicit_key: Option<&str>,
    hmac_secret: Option<&str>,
) -> std::result::Result<[u8; 32], napi::Error> {
    if let Some(explicit) = explicit_key {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let digest = Sha256::digest(trimmed.as_bytes());
            let mut key = [0u8; 32];
            key.copy_from_slice(&digest);
            return Ok(key);
        }
    }

    if let Some(secret) = hmac_secret {
        if !secret.is_empty() {
            let hk = Hkdf::<Sha256>::new(Some(HKDF_SALT), secret.as_bytes());
            let mut key = [0u8; 32];
            hk.expand(HKDF_INFO, &mut key).map_err(|_| {
                napi_http_error(500, "INTERNAL_ERROR", "Gagal menurunkan kunci enkripsi backup.")
            })?;
            return Ok(key);
        }
    }

    Err(napi_http_error(
        500,
        "INTERNAL_ERROR",
        "Kunci enkripsi backup tidak tersedia.",
    ))
}

pub fn encrypt_fopsenc1_bytes(
    plaintext: &[u8],
    explicit_key: Option<&str>,
    hmac_secret: Option<&str>,
) -> std::result::Result<(Vec<u8>, String), napi::Error> {
    let key_bytes = derive_backup_key(explicit_key, hmac_secret)?;
    let key = Key::<Aes256Gcm>::from(key_bytes);
    let cipher = Aes256Gcm::new(&key);
    let nonce = Nonce::generate();

    // Layout: FOPSENC1 (8B) || IV (12B) || AuthTag (16B) || Ciphertext (NB)
    let mut out = Vec::with_capacity(36 + plaintext.len() / 2 + 32);
    out.extend_from_slice(FOPSENC1_MAGIC);
    out.extend_from_slice(nonce.as_slice());
    out.extend_from_slice(&[0u8; 16]);

    {
        let mut encoder = GzEncoder::new(&mut out, Compression::default());
        encoder.write_all(plaintext).map_err(|_| {
            napi_http_error(500, "INTERNAL_ERROR", "Gagal mengompresi payload backup.")
        })?;
        encoder.finish().map_err(|_| {
            napi_http_error(500, "INTERNAL_ERROR", "Gagal menyelesaikan kompresi backup.")
        })?;
    }

    let tag = cipher
        .encrypt_inout_detached(&nonce, b"", (&mut out[36..]).into())
        .map_err(|_| {
            napi_http_error(500, "INTERNAL_ERROR", "Gagal mengenkripsi payload backup.")
        })?;
    out[20..36].copy_from_slice(tag.as_slice());

    let checksum = Sha256::digest(&out);
    let mut sha256_hex = String::with_capacity(64);
    for b in checksum {
        use std::fmt::Write as _;
        let _ = write!(sha256_hex, "{:02x}", b);
    }

    Ok((out, sha256_hex))
}

pub fn decrypt_fopsenc1_bytes(
    encrypted: &[u8],
    explicit_key: Option<&str>,
    hmac_secret: Option<&str>,
) -> std::result::Result<Vec<u8>, napi::Error> {
    if encrypted.len() < 36 || &encrypted[0..8] != FOPSENC1_MAGIC {
        return Err(napi_http_error(
            400,
            "VALIDATION_ERROR",
            "Format berkas backup terenkripsi FOPSENC1 tidak valid.",
        ));
    }

    let key_bytes = derive_backup_key(explicit_key, hmac_secret)?;
    let key = Key::<Aes256Gcm>::from(key_bytes);
    let cipher = Aes256Gcm::new(&key);

    let mut nonce_arr = [0u8; 12];
    nonce_arr.copy_from_slice(&encrypted[8..20]);
    let nonce = Nonce::from(nonce_arr);

    let mut tag_arr = [0u8; 16];
    tag_arr.copy_from_slice(&encrypted[20..36]);
    let tag = Tag::from(tag_arr);

    let mut payload = encrypted[36..].to_vec();
    cipher
        .decrypt_inout_detached(&nonce, b"", (&mut payload[..]).into(), &tag)
        .map_err(|_| {
            napi_http_error(
                400,
                "VALIDATION_ERROR",
                "Gagal mendekripsi backup FOPSENC1: kunci atau integritas data tidak valid.",
            )
        })?;

    let mut decoder = GzDecoder::new(&payload[..]);
    let mut decompressed = Vec::new();
    decoder.read_to_end(&mut decompressed).map_err(|_| {
        napi_http_error(
            400,
            "VALIDATION_ERROR",
            "Data gzip di dalam arsip FOPSENC1 rusak atau tidak valid.",
        )
    })?;

    Ok(decompressed)
}

pub struct BcryptHashTask {
    password: String,
    cost: u32,
}

impl Task for BcryptHashTask {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> Result<Self::Output> {
        if !(4..=31).contains(&self.cost) {
            return Err(napi_http_error(
                400,
                "VALIDATION_ERROR",
                "Biaya hash bcrypt harus berada di antara 4 dan 31.",
            ));
        }
        bcrypt::hash(&self.password, self.cost).map_err(|_| {
            napi_http_error(500, "INTERNAL_ERROR", "Gagal melakukan hashing kata sandi.")
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct BcryptVerifyTask {
    password: String,
    hash: String,
}

impl Task for BcryptVerifyTask {
    type Output = bool;
    type JsValue = bool;

    fn compute(&mut self) -> Result<Self::Output> {
        match bcrypt::verify(&self.password, &self.hash) {
            Ok(matched) => Ok(matched),
            Err(BcryptError::InvalidHash(_)) => Ok(false),
            Err(_) => Ok(false),
        }
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct EncryptBackupTask {
    plaintext: Vec<u8>,
    key_material: BackupKeyMaterial,
}

impl Task for EncryptBackupTask {
    type Output = (Vec<u8>, String);
    type JsValue = EncryptedBackupResult;

    fn compute(&mut self) -> Result<Self::Output> {
        encrypt_fopsenc1_bytes(
            &self.plaintext,
            self.key_material.explicit_key.as_deref(),
            self.key_material.hmac_secret.as_deref(),
        )
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(EncryptedBackupResult {
            encrypted: output.0.into(),
            sha256_hex: output.1,
        })
    }
}

pub struct DecryptBackupTask {
    encrypted: Vec<u8>,
    key_material: BackupKeyMaterial,
}

impl Task for DecryptBackupTask {
    type Output = Vec<u8>;
    type JsValue = Buffer;

    fn compute(&mut self) -> Result<Self::Output> {
        decrypt_fopsenc1_bytes(
            &self.encrypted,
            self.key_material.explicit_key.as_deref(),
            self.key_material.hmac_secret.as_deref(),
        )
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output.into())
    }
}

#[napi]
pub fn bcrypt_hash(password: String, cost: Option<u32>) -> AsyncTask<BcryptHashTask> {
    AsyncTask::new(BcryptHashTask {
        password,
        cost: cost.unwrap_or(DEFAULT_BCRYPT_COST),
    })
}

#[napi]
pub fn bcrypt_verify(password: String, hash: String) -> AsyncTask<BcryptVerifyTask> {
    AsyncTask::new(BcryptVerifyTask { password, hash })
}

#[napi]
pub fn encrypt_backup_fopsenc1(
    plaintext: Buffer,
    key_material: BackupKeyMaterial,
) -> AsyncTask<EncryptBackupTask> {
    AsyncTask::new(EncryptBackupTask {
        plaintext: plaintext.to_vec(),
        key_material,
    })
}

#[napi]
pub fn decrypt_backup_fopsenc1(
    encrypted: Buffer,
    key_material: BackupKeyMaterial,
) -> AsyncTask<DecryptBackupTask> {
    AsyncTask::new(DecryptBackupTask {
        encrypted: encrypted.to_vec(),
        key_material,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bcrypt_emits_2b_10_and_verifies_known_hashes() {
        let hash = bcrypt::hash("StrongAdminPass!2026", 10).unwrap();
        assert!(hash.starts_with("$2b$10$"));
        assert_eq!(hash.len(), 60);
        assert!(bcrypt::verify("StrongAdminPass!2026", &hash).unwrap());
        assert!(!bcrypt::verify("WrongPass", &hash).unwrap());

        // Known DUMMY_BCRYPT_HASH from auth.service.ts
        let dummy = "$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy";
        assert!(!bcrypt::verify("random-password", dummy).unwrap());
    }

    #[test]
    fn fopsenc1_roundtrip_explicit_key_and_hkdf_and_layout() {
        let payload = br#"{"service":"fiberops","status":"ok","items":[1,2,3]}"#;

        // 1. Explicit key branch (with whitespace trimming)
        let (enc1, hex1) = encrypt_fopsenc1_bytes(
            payload,
            Some("  super-secret-backup-key-32-chars-minimum  "),
            Some("fallback-hmac"),
        )
        .unwrap();
        assert_eq!(&enc1[0..8], b"FOPSENC1");
        assert_ne!(&enc1[0..2], &[0x1f, 0x8b]); // not raw gzip
        assert_eq!(hex1.len(), 64);
        let dec1 = decrypt_fopsenc1_bytes(
            &enc1,
            Some("super-secret-backup-key-32-chars-minimum"),
            None,
        )
        .unwrap();
        assert_eq!(dec1, payload);

        // 2. HKDF-SHA256 branch (when explicit key absent/blank)
        let (enc2, hex2) = encrypt_fopsenc1_bytes(
            payload,
            Some("   "),
            Some("0123456789abcdef0123456789abcdef"),
        )
        .unwrap();
        assert_eq!(&enc2[0..8], b"FOPSENC1");
        assert_eq!(hex2.len(), 64);
        let dec2 = decrypt_fopsenc1_bytes(
            &enc2,
            None,
            Some("0123456789abcdef0123456789abcdef"),
        )
        .unwrap();
        assert_eq!(dec2, payload);

        // Wrong key must fail decryption
        assert!(decrypt_fopsenc1_bytes(&enc2, Some("wrong-key"), None).is_err());
    }
}
