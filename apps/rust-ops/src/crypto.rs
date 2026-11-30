use aes_gcm::aead::{AeadInOut, Generate, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
#[cfg(test)]
use aes_gcm::Tag;
#[cfg(test)]
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use hkdf::Hkdf;
use sha2::{Digest, Sha256};
#[cfg(test)]
use std::io::Read;
use std::io::Write;

pub const FOPSENC1_MAGIC: &[u8; 8] = b"FOPSENC1";
pub const HKDF_SALT: &[u8] = b"fiberops-backup-salt-v1";
pub const HKDF_INFO: &[u8] = b"fiberops-aes-256-gcm-backup-v1";

pub fn derive_backup_key(
    explicit_key: Option<&str>,
    hmac_secret: Option<&str>,
) -> Result<[u8; 32], String> {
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
            hk.expand(HKDF_INFO, &mut key)
                .map_err(|_| "Failed to derive backup encryption key via HKDF-SHA256".to_string())?;
            return Ok(key);
        }
    }

    Err("Backup encryption key unavailable: set BACKUP_ENCRYPTION_KEY or HMAC_ACTION_SECRET".to_string())
}

pub fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

pub fn encrypt_fopsenc1_bytes(
    plaintext: &[u8],
    explicit_key: Option<&str>,
    hmac_secret: Option<&str>,
) -> Result<(Vec<u8>, String), String> {
    let key_bytes = derive_backup_key(explicit_key, hmac_secret)?;
    let key = Key::<Aes256Gcm>::from(key_bytes);
    let cipher = Aes256Gcm::new(&key);
    let nonce = Nonce::generate();

    // Binary layout: FOPSENC1 (8B) || IV (12B) || AuthTag (16B) || Ciphertext (NB)
    let mut out = Vec::with_capacity(36 + plaintext.len() / 2 + 32);
    out.extend_from_slice(FOPSENC1_MAGIC);
    out.extend_from_slice(nonce.as_slice());
    out.extend_from_slice(&[0u8; 16]);

    {
        let mut encoder = GzEncoder::new(&mut out, Compression::default());
        encoder
            .write_all(plaintext)
            .map_err(|err| format!("Failed to gzip-compress backup payload: {err}"))?;
        encoder
            .finish()
            .map_err(|err| format!("Failed to finalize gzip compression: {err}"))?;
    }

    let tag = cipher
        .encrypt_inout_detached(&nonce, b"", (&mut out[36..]).into())
        .map_err(|_| "AES-256-GCM encryption failed".to_string())?;
    out[20..36].copy_from_slice(tag.as_slice());

    let checksum = sha256_hex(&out);
    Ok((out, checksum))
}

#[cfg(test)]
pub fn decrypt_fopsenc1_bytes(
    encrypted: &[u8],
    explicit_key: Option<&str>,
    hmac_secret: Option<&str>,
) -> Result<Vec<u8>, String> {
    if encrypted.len() < 36 || &encrypted[0..8] != FOPSENC1_MAGIC {
        return Err("Invalid FOPSENC1 encrypted backup header".to_string());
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
        .map_err(|_| "FOPSENC1 authentication or decryption failed (wrong key or tampered data)".to_string())?;

    let mut decoder = GzDecoder::new(&payload[..]);
    let mut decompressed = Vec::new();
    decoder
        .read_to_end(&mut decompressed)
        .map_err(|err| format!("Corrupt gzip payload inside FOPSENC1 archive: {err}"))?;

    Ok(decompressed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex_encode(bytes: &[u8]) -> String {
        let mut s = String::with_capacity(bytes.len() * 2);
        for b in bytes {
            use std::fmt::Write as _;
            let _ = write!(s, "{b:02x}");
        }
        s
    }

    fn hex_decode(hex: &str) -> Vec<u8> {
        assert_eq!(hex.len() % 2, 0);
        (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn matches_nodejs_key_derivation_vectors() {
        let explicit = derive_backup_key(Some("  my-key  "), Some("ignored")).unwrap();
        assert_eq!(
            hex_encode(&explicit),
            "5e78863ed1ffb9fc66b1d61634b126bf8eb20267e7996297eeeb9b19c8c0f732"
        );

        let hkdf_key =
            derive_backup_key(Some("   "), Some("0123456789abcdef0123456789abcdef")).unwrap();
        assert_eq!(
            hex_encode(&hkdf_key),
            "34620eabf9a01b1487ee92d4d89072d10cfc397d65ddb76b326e237b4db8daf4"
        );
    }

    #[test]
    fn decrypts_live_nodejs_v25_fopsenc1_ciphertext_vector() {
        let node_ciphertext = hex_decode(
            "464f5053454e4331000102030405060708090a0b1f78ab337e76f27e674fed0838275c06d0f081221ce9981040d865868ead4c43a39e8fe93e6d5c83f0b4b12a91f7c04a327ba76307380e0312",
        );
        let decrypted = decrypt_fopsenc1_bytes(
            &node_ciphertext,
            None,
            Some("0123456789abcdef0123456789abcdef"),
        )
        .unwrap();
        assert_eq!(decrypted, b"fiberops-test-payload");
    }

    #[test]
    fn roundtrip_and_tamper_and_missing_key_rejection() {
        let payload = b"-- PostgreSQL dump\nSELECT 1;\n";

        let (enc_explicit, hex1) = encrypt_fopsenc1_bytes(
            payload,
            Some("  explicit-test-key-32-bytes-minimum!!  "),
            Some("fallback-secret"),
        )
        .unwrap();
        assert_eq!(&enc_explicit[0..8], b"FOPSENC1");
        assert_ne!(&enc_explicit[0..2], &[0x1f, 0x8b]);
        assert_eq!(hex1.len(), 64);
        assert_eq!(hex1, sha256_hex(&enc_explicit));

        let dec1 = decrypt_fopsenc1_bytes(
            &enc_explicit,
            Some("explicit-test-key-32-bytes-minimum!!"),
            None,
        )
        .unwrap();
        assert_eq!(dec1, payload);

        // Tamper authTag (bytes 20..36)
        let mut tampered_tag = enc_explicit.clone();
        tampered_tag[20] ^= 0xff;
        assert!(
            decrypt_fopsenc1_bytes(&tampered_tag, Some("explicit-test-key-32-bytes-minimum!!"), None)
                .is_err()
        );

        // Tamper ciphertext (bytes 36..)
        let mut tampered_ct = enc_explicit.clone();
        let last = tampered_ct.len() - 1;
        tampered_ct[last] ^= 0x01;
        assert!(
            decrypt_fopsenc1_bytes(&tampered_ct, Some("explicit-test-key-32-bytes-minimum!!"), None)
                .is_err()
        );

        // Wrong key
        assert!(decrypt_fopsenc1_bytes(&enc_explicit, Some("wrong-key"), None).is_err());

        // Missing key material
        assert!(encrypt_fopsenc1_bytes(payload, Some("   "), Some("")).is_err());
        assert!(decrypt_fopsenc1_bytes(&enc_explicit, None, None).is_err());
    }
}
