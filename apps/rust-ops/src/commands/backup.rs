use crate::cli::BackupArgs;
use crate::config::{apply_loaded_env_to_process, detect_project_root};
use crate::crypto::{encrypt_fopsenc1_bytes, sha256_hex};
use crate::docker::{cp as docker_cp, list_running_containers};
use crate::platform::resolve_backup_base_dir;
use chrono::Local;
use flate2::write::GzEncoder;
use flate2::Compression;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime};
use walkdir::WalkDir;

const SECONDS_PER_DAY: u64 = 86_400;

struct TeeLogger {
    file: File,
}

impl TeeLogger {
    fn open(path: &Path) -> Result<Self, String> {
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|err| format!("Failed to open backup log {}: {err}", path.display()))?;
        Ok(Self { file })
    }

    fn log(&mut self, level: &str, msg: &str) {
        let now_label = Local::now().format("%Y-%m-%d %H:%M:%S");
        let line = format!("[{now_label}] [{level}] {msg}");
        println!("{line}");
        let _ = writeln!(self.file, "{line}");
    }
}

pub fn run(args: BackupArgs) -> Result<(), String> {
    if args.retention_days == 0 {
        return Err("retention_days must be at least 1".to_string());
    }
    let project_root = detect_project_root()?;
    let loaded = apply_loaded_env_to_process(&project_root);

    let backup_base = resolve_backup_base_dir(&project_root, &loaded.vars);
    let log_dir = backup_base.join("logs");
    let postgres_dir = backup_base.join("postgres");
    let minio_dir = backup_base.join("minio");

    fs::create_dir_all(&log_dir)
        .map_err(|err| format!("Failed to create {}: {err}", log_dir.display()))?;
    fs::create_dir_all(&postgres_dir)
        .map_err(|err| format!("Failed to create {}: {err}", postgres_dir.display()))?;
    fs::create_dir_all(&minio_dir)
        .map_err(|err| format!("Failed to create {}: {err}", minio_dir.display()))?;

    let timestamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
    let log_file = log_dir.join(format!("backup_{timestamp}.log"));
    let mut logger = TeeLogger::open(&log_file)?;

    logger.log(
        "INFO",
        &format!(
            "Starting FiberOps backup (encrypt={}, retention_days={}, base={})",
            args.encrypt,
            args.retention_days,
            backup_base.display()
        ),
    );

    let db_container = env_or_default(&loaded.vars, "DB_CONTAINER", "fiberops-postgres");
    let db_user = env_or_default(&loaded.vars, "POSTGRES_USER", "fiberops");
    let db_name = env_or_default(&loaded.vars, "POSTGRES_DB", "fiberops_db");
    let minio_container = env_or_default(&loaded.vars, "MINIO_CONTAINER", "fiberops-minio");
    let minio_bucket = env_or_default(&loaded.vars, "MINIO_BUCKET", "fiberops-proofs");

    let explicit_key = loaded.vars.get("BACKUP_ENCRYPTION_KEY").map(String::as_str);
    let hmac_secret = loaded.vars.get("HMAC_ACTION_SECRET").map(String::as_str);

    let running = list_running_containers()?;
    if !running.iter().any(|name| name == &db_container) {
        let msg = format!("Database container `{db_container}` is not running.");
        logger.log("ERROR", &msg);
        return Err(msg);
    }

    // 1. PostgreSQL Backup
    logger.log("INFO", &format!("Running pg_dump from `{db_container}` ({db_name})..."));
    let sql_bytes = run_pg_dump(&db_container, &db_user, &db_name).inspect_err(|err| {
        logger.log("ERROR", err);
    })?;

    let pg_artifact = if args.encrypt {
        let out_path = postgres_dir.join(format!("{db_name}_{timestamp}.sql.gz.enc"));
        match encrypt_fopsenc1_bytes(&sql_bytes, explicit_key, hmac_secret)
            .and_then(|(enc, hex)| write_artifact_with_checksum(&out_path, &enc, &hex))
        {
            Ok(hex) => {
                logger.log(
                    "OK",
                    &format!(
                        "Encrypted PostgreSQL backup written: {} (sha256={hex})",
                        out_path.display()
                    ),
                );
                out_path
            }
            Err(err) => {
                let _ = fs::remove_file(&out_path);
                logger.log("ERROR", &err);
                return Err(err);
            }
        }
    } else {
        let out_path = postgres_dir.join(format!("{db_name}_{timestamp}.sql.gz"));
        match write_gzip_bytes_with_checksum(&out_path, &sql_bytes) {
            Ok(hex) => {
                logger.log(
                    "OK",
                    &format!(
                        "PostgreSQL backup written: {} (sha256={hex})",
                        out_path.display()
                    ),
                );
                out_path
            }
            Err(err) => {
                let _ = fs::remove_file(&out_path);
                logger.log("ERROR", &err);
                return Err(err);
            }
        }
    };
    let _ = pg_artifact;

    // 2. MinIO Bucket Snapshot
    if !running.iter().any(|name| name == &minio_container) {
        let msg = format!("MinIO container `{minio_container}` is not running.");
        logger.log("ERROR", &msg);
        return Err(msg);
    }

    let snapshot_folder_name = format!("proofs_{timestamp}");
    let snapshot_dir = minio_dir.join(&snapshot_folder_name);
    fs::create_dir_all(&snapshot_dir)
        .map_err(|err| format!("Failed to create {}: {err}", snapshot_dir.display()))?;

    let src_spec = format!("{minio_container}:/data/{minio_bucket}/.");
    let dst_str = snapshot_dir.to_string_lossy().to_string();
    if let Err(err) = docker_cp(&src_spec, &dst_str) {
        logger.log(
            "WARN",
            &format!("MinIO copy from {src_spec} reported warning (continuing with available/empty snapshot): {err}"),
        );
        let _ = fs::create_dir_all(&snapshot_dir);
    }

    let file_count = WalkDir::new(&snapshot_dir)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file())
        .count();
    logger.log(
        "INFO",
        &format!("MinIO snapshot staging complete ({file_count} files)."),
    );

    let archive_result = if args.encrypt {
        let out_path = minio_dir.join(format!("{snapshot_folder_name}.tar.gz.enc"));
        match archive_dir_to_tar_bytes(&snapshot_dir, &snapshot_folder_name)
            .and_then(|tar_bytes| encrypt_fopsenc1_bytes(&tar_bytes, explicit_key, hmac_secret))
            .and_then(|(enc, hex)| write_artifact_with_checksum(&out_path, &enc, &hex))
        {
            Ok(hex) => {
                logger.log(
                    "OK",
                    &format!(
                        "Encrypted MinIO archive written: {} (sha256={hex})",
                        out_path.display()
                    ),
                );
                Ok(())
            }
            Err(err) => {
                let _ = fs::remove_file(&out_path);
                Err(err)
            }
        }
    } else {
        let out_path = minio_dir.join(format!("{snapshot_folder_name}.tar.gz"));
        match archive_dir_to_tar_gz_file(&snapshot_dir, &snapshot_folder_name, &out_path) {
            Ok(hex) => {
                logger.log(
                    "OK",
                    &format!(
                        "MinIO archive written: {} (sha256={hex})",
                        out_path.display()
                    ),
                );
                Ok(())
            }
            Err(err) => {
                let _ = fs::remove_file(&out_path);
                Err(err)
            }
        }
    };

    let _ = fs::remove_dir_all(&snapshot_dir);
    if let Err(err) = archive_result {
        logger.log("ERROR", &err);
        return Err(err);
    }

    // 3. Retention Pruning
    let pruned = prune_expired_backups(
        &postgres_dir,
        &minio_dir,
        &log_dir,
        args.retention_days,
        SystemTime::now(),
    )?;
    logger.log(
        "INFO",
        &format!(
            "Retention cleanup complete (retention_days={}, deleted={} files).",
            args.retention_days, pruned
        ),
    );

    Ok(())
}

fn env_or_default(
    vars: &std::collections::BTreeMap<String, String>,
    key: &str,
    default: &str,
) -> String {
    vars.get(key)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(default)
        .to_string()
}

fn run_pg_dump(container: &str, user: &str, db: &str) -> Result<Vec<u8>, String> {
    let output = Command::new("docker")
        .args([
            "exec",
            container,
            "pg_dump",
            "-U",
            user,
            "-d",
            db,
            "--clean",
            "--if-exists",
            "--no-owner",
            "--no-privileges",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|err| format!("Failed to run docker exec pg_dump: {err}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("pg_dump failed: {stderr}"));
    }
    if output.stdout.is_empty() {
        return Err("pg_dump produced empty output".to_string());
    }
    Ok(output.stdout)
}

fn write_artifact_with_checksum(
    out_path: &Path,
    bytes: &[u8],
    sha256_hex_str: &str,
) -> Result<String, String> {
    fs::write(out_path, bytes)
        .map_err(|err| format!("Failed to write {}: {err}", out_path.display()))?;
    write_sha256_sidecar(out_path, sha256_hex_str)?;
    Ok(sha256_hex_str.to_string())
}

fn write_gzip_bytes_with_checksum(out_path: &Path, raw_bytes: &[u8]) -> Result<String, String> {
    {
        let file = File::create(out_path)
            .map_err(|err| format!("Failed to create {}: {err}", out_path.display()))?;
        let mut encoder = GzEncoder::new(file, Compression::best());
        encoder
            .write_all(raw_bytes)
            .map_err(|err| format!("Failed writing gzip stream to {}: {err}", out_path.display()))?;
        encoder
            .finish()
            .map_err(|err| format!("Failed finishing gzip stream {}: {err}", out_path.display()))?;
    }
    let hex = compute_file_sha256_hex(out_path)?;
    write_sha256_sidecar(out_path, &hex)?;
    Ok(hex)
}

fn write_sha256_sidecar(artifact_path: &Path, hex: &str) -> Result<(), String> {
    let filename = artifact_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("artifact");
    let sidecar_path = PathBuf::from(format!("{}.sha256", artifact_path.display()));
    let content = format!("{hex}  {filename}\n");
    fs::write(&sidecar_path, content)
        .map_err(|err| format!("Failed to write checksum sidecar {}: {err}", sidecar_path.display()))
}

fn compute_file_sha256_hex(path: &Path) -> Result<String, String> {
    let mut file =
        File::open(path).map_err(|err| format!("Failed to open {} for sha256: {err}", path.display()))?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf)
        .map_err(|err| format!("Failed to read {} for sha256: {err}", path.display()))?;
    Ok(sha256_hex(&buf))
}

pub fn archive_dir_to_tar_bytes(source_dir: &Path, archive_root: &str) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    {
        let mut builder = tar::Builder::new(&mut buf);
        append_dir_to_tar(&mut builder, source_dir, archive_root)?;
        builder
            .finish()
            .map_err(|err| format!("Failed to finalize tar stream: {err}"))?;
    }
    Ok(buf)
}

pub fn archive_dir_to_tar_gz_file(
    source_dir: &Path,
    archive_root: &str,
    out_path: &Path,
) -> Result<String, String> {
    {
        let file = File::create(out_path)
            .map_err(|err| format!("Failed to create {}: {err}", out_path.display()))?;
        let encoder = GzEncoder::new(file, Compression::default());
        let mut builder = tar::Builder::new(encoder);
        append_dir_to_tar(&mut builder, source_dir, archive_root)?;
        let encoder = builder
            .into_inner()
            .map_err(|err| format!("Failed to finalize tar builder: {err}"))?;
        encoder
            .finish()
            .map_err(|err| format!("Failed to finalize tar.gz file: {err}"))?;
    }
    let hex = compute_file_sha256_hex(out_path)?;
    write_sha256_sidecar(out_path, &hex)?;
    Ok(hex)
}

fn append_dir_to_tar<W: Write>(
    builder: &mut tar::Builder<W>,
    source_dir: &Path,
    archive_root: &str,
) -> Result<(), String> {
    let root_name = archive_root.trim_matches('/');
    builder
        .append_dir(root_name, source_dir)
        .map_err(|err| format!("Failed to append tar root dir {root_name}: {err}"))?;

    let mut entries: Vec<walkdir::DirEntry> = WalkDir::new(source_dir)
        .min_depth(1)
        .into_iter()
        .filter_map(Result::ok)
        .collect();
    entries.sort_by(|a, b| a.path().cmp(b.path()));

    for entry in entries {
        let rel = entry
            .path()
            .strip_prefix(source_dir)
            .map_err(|err| format!("Failed to compute relative path: {err}"))?;
        let normalized_rel = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<String>>()
            .join("/");
        let archive_path = format!("{root_name}/{normalized_rel}");

        if entry.file_type().is_dir() {
            builder
                .append_dir(&archive_path, entry.path())
                .map_err(|err| format!("Failed to append tar dir {archive_path}: {err}"))?;
        } else if entry.file_type().is_file() {
            builder
                .append_path_with_name(entry.path(), &archive_path)
                .map_err(|err| format!("Failed to append tar file {archive_path}: {err}"))?;
        }
    }

    Ok(())
}

pub fn prune_expired_backups(
    postgres_dir: &Path,
    minio_dir: &Path,
    log_dir: &Path,
    retention_days: u64,
    now: SystemTime,
) -> Result<usize, String> {
    if retention_days == 0 {
        return Err("retention_days must be at least 1".to_string());
    }
    let cutoff = Duration::from_secs(retention_days.saturating_mul(SECONDS_PER_DAY));
    let mut deleted = 0usize;
    deleted += prune_dir(
        postgres_dir,
        &[".sql.gz", ".sql.gz.enc", ".sha256"],
        cutoff,
        now,
    )?;
    deleted += prune_dir(
        minio_dir,
        &[".tar.gz", ".tar.gz.enc", ".sha256"],
        cutoff,
        now,
    )?;
    deleted += prune_dir(log_dir, &[".log"], cutoff, now)?;
    Ok(deleted)
}

fn prune_dir(
    dir: &Path,
    allowed_suffixes: &[&str],
    cutoff: Duration,
    now: SystemTime,
) -> Result<usize, String> {
    if !dir.is_dir() {
        return Ok(0);
    }
    let mut deleted = 0usize;
    let entries = fs::read_dir(dir)
        .map_err(|err| format!("Failed to read directory {} for pruning: {err}", dir.display()))?;

    for entry_res in entries {
        let entry = entry_res
            .map_err(|err| format!("Directory entry error in {}: {err}", dir.display()))?;
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !allowed_suffixes.iter().any(|suffix| name.ends_with(suffix)) {
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        if let Ok(age) = now.duration_since(modified) {
            if age > cutoff {
                fs::remove_file(&path).map_err(|err| {
                    format!("Failed to prune expired file {}: {err}", path.display())
                })?;
                deleted += 1;
            }
        }
    }

    Ok(deleted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::GzDecoder;
    use std::collections::BTreeMap;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let uniq = format!(
                "{prefix}_{}",
                SystemTime::now()
                    .duration_since(SystemTime::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            );
            let dir = std::env::temp_dir().join(uniq);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn retention_pruning_deletes_only_expired_matching_artifacts() {
        let guard = TempDirGuard::new("fiberops_retention_test");
        let pg_dir = guard.0.join("postgres");
        let minio_dir = guard.0.join("minio");
        let log_dir = guard.0.join("logs");
        fs::create_dir_all(&pg_dir).unwrap();
        fs::create_dir_all(&minio_dir).unwrap();
        fs::create_dir_all(&log_dir).unwrap();

        let now = SystemTime::now();
        let expired_time = now - Duration::from_secs(31 * SECONDS_PER_DAY);
        let fresh_time = now - Duration::from_secs(29 * SECONDS_PER_DAY);

        let expired_files = [
            pg_dir.join("old.sql.gz"),
            pg_dir.join("old.sql.gz.enc"),
            pg_dir.join("old.sql.gz.sha256"),
            minio_dir.join("old.tar.gz"),
            minio_dir.join("old.tar.gz.enc"),
            log_dir.join("old.log"),
        ];
        for p in &expired_files {
            let f = File::create(p).unwrap();
            f.set_modified(expired_time).unwrap();
        }

        let fresh_files = [
            pg_dir.join("fresh.sql.gz"),
            minio_dir.join("fresh.tar.gz.enc"),
            log_dir.join("fresh.log"),
        ];
        for p in &fresh_files {
            let f = File::create(p).unwrap();
            f.set_modified(fresh_time).unwrap();
        }

        // Non-matching files must survive even if expired
        let non_matching = [
            pg_dir.join("notes.txt"),
            minio_dir.join(".gitkeep"),
            log_dir.join("README.md"),
        ];
        for p in &non_matching {
            let f = File::create(p).unwrap();
            f.set_modified(expired_time).unwrap();
        }

        let deleted = prune_expired_backups(&pg_dir, &minio_dir, &log_dir, 30, now).unwrap();
        assert_eq!(deleted, expired_files.len());

        for p in &expired_files {
            assert!(!p.exists(), "expected {} to be deleted", p.display());
        }
        for p in &fresh_files {
            assert!(p.exists(), "expected {} to be kept", p.display());
        }
        for p in &non_matching {
            assert!(p.exists(), "expected non-matching {} to be kept", p.display());
        }
    }

    #[test]
    fn prune_expired_backups_rejects_zero_retention_without_deleting_files() {
        let guard = TempDirGuard::new("fiberops_retention_zero_test");
        let pg_dir = guard.0.join("postgres");
        let minio_dir = guard.0.join("minio");
        let log_dir = guard.0.join("logs");
        fs::create_dir_all(&pg_dir).unwrap();
        fs::create_dir_all(&minio_dir).unwrap();
        fs::create_dir_all(&log_dir).unwrap();

        let now = SystemTime::now();
        let very_old = now - Duration::from_secs(365 * SECONDS_PER_DAY);
        let pg_file = pg_dir.join("db_now.sql.gz.enc");
        let pg_old = pg_dir.join("db_old.sql.gz.enc");
        let minio_file = minio_dir.join("proofs_now.tar.gz.enc");
        let log_file = log_dir.join("backup_now.log");

        fs::write(&pg_file, b"enc").unwrap();
        File::create(&pg_old).unwrap().set_modified(very_old).unwrap();
        fs::write(&minio_file, b"tar").unwrap();
        fs::write(&log_file, b"log").unwrap();

        let err = prune_expired_backups(&pg_dir, &minio_dir, &log_dir, 0, now).unwrap_err();
        assert!(err.contains("at least 1"));
        assert!(pg_file.exists());
        assert!(pg_old.exists());
        assert!(minio_file.exists());
        assert!(log_file.exists());
    }

    #[test]
    fn pure_rust_tar_and_gzip_archive_roundtrip_normalizes_paths() {
        let guard = TempDirGuard::new("fiberops_tar_test");
        let src_dir = guard.0.join("src_proofs");
        let sub_dir = src_dir.join("sub");
        fs::create_dir_all(&sub_dir).unwrap();
        fs::write(sub_dir.join("a.jpg"), b"JPEG_BYTES_123").unwrap();
        fs::write(src_dir.join("b.png"), b"PNG_BYTES_456").unwrap();

        let out_tar_gz = guard.0.join("proofs_20261129.tar.gz");
        let hex = archive_dir_to_tar_gz_file(&src_dir, "proofs_20261129", &out_tar_gz).unwrap();
        assert_eq!(hex.len(), 64);
        assert!(guard.0.join("proofs_20261129.tar.gz.sha256").is_file());

        let gz_file = File::open(&out_tar_gz).unwrap();
        let dec = GzDecoder::new(gz_file);
        let mut archive = tar::Archive::new(dec);
        let mut extracted: BTreeMap<String, Vec<u8>> = BTreeMap::new();

        for entry_res in archive.entries().unwrap() {
            let mut entry = entry_res.unwrap();
            let path = entry.path().unwrap().to_string_lossy().replace('\\', "/");
            assert!(!path.contains('\\'));
            if entry.header().entry_type().is_file() {
                let mut content = Vec::new();
                entry.read_to_end(&mut content).unwrap();
                extracted.insert(path, content);
            }
        }

        assert_eq!(
            extracted.get("proofs_20261129/sub/a.jpg").map(Vec::as_slice),
            Some(b"JPEG_BYTES_123".as_slice())
        );
        assert_eq!(
            extracted.get("proofs_20261129/b.png").map(Vec::as_slice),
            Some(b"PNG_BYTES_456".as_slice())
        );
    }

    #[test]
    fn encrypted_minio_tar_fopsenc1_roundtrip() {
        let guard = TempDirGuard::new("fiberops_tar_enc_test");
        let src_dir = guard.0.join("src_proofs");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join("proof.webp"), b"WEBP_PROOF_DATA").unwrap();

        let tar_bytes = archive_dir_to_tar_bytes(&src_dir, "proofs_enc").unwrap();
        let (encrypted, sha_hex) = crate::crypto::encrypt_fopsenc1_bytes(
            &tar_bytes,
            Some("test-backup-key-with-at-least-32-bytes"),
            None,
        )
        .unwrap();
        assert_eq!(&encrypted[0..8], b"FOPSENC1");
        assert_eq!(sha_hex.len(), 64);

        let decrypted_tar = crate::crypto::decrypt_fopsenc1_bytes(
            &encrypted,
            Some("test-backup-key-with-at-least-32-bytes"),
            None,
        )
        .unwrap();
        let mut archive = tar::Archive::new(&decrypted_tar[..]);
        let mut found = false;
        for entry_res in archive.entries().unwrap() {
            let mut entry = entry_res.unwrap();
            let path = entry.path().unwrap().to_string_lossy().replace('\\', "/");
            if path == "proofs_enc/proof.webp" {
                let mut content = Vec::new();
                entry.read_to_end(&mut content).unwrap();
                assert_eq!(content, b"WEBP_PROOF_DATA");
                found = true;
            }
        }
        assert!(found);
    }
}
