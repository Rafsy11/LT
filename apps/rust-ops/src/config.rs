use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const MIN_SECRET_LEN: usize = 32;

const KNOWN_PLACEHOLDER_SECRETS: &[&str] = &[
    "fiberops_on_premise_super_secure_jwt_secret_key_32chars",
    "fiberops_action_secret_token_default_32_chars",
    "replace-with-a-secure-random-32-byte-hex-secret",
    "replace-with-telegram-bot-token-from-botfather",
];

const PLACEHOLDER_PREFIXES: &[&str] = &[
    "replace-with",
    "changeme",
    "placeholder",
    "your-",
    "example",
    "default-secret",
];

#[derive(Debug, Clone)]
pub struct LoadedEnv {
    pub vars: BTreeMap<String, String>,
    pub files_found: Vec<PathBuf>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckLevel {
    Ok,
    Info,
    Fail,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvCheckItem {
    pub key: &'static str,
    pub level: CheckLevel,
    pub detail: String,
}

#[derive(Debug, Clone)]
pub struct EnvAuditReport {
    pub files_found: Vec<PathBuf>,
    pub items: Vec<EnvCheckItem>,
}

impl EnvAuditReport {
    pub fn has_failures(&self) -> bool {
        self.items.iter().any(|item| item.level == CheckLevel::Fail)
    }
}

pub fn find_project_root(start: &Path) -> Result<PathBuf, String> {
    let mut current = if start.is_file() {
        start.parent().unwrap_or(start).to_path_buf()
    } else {
        start.to_path_buf()
    };

    loop {
        if current.join("docker").join("docker-compose.yml").is_file()
            && current.join("package.json").is_file()
        {
            return Ok(current);
        }
        match current.parent() {
            Some(parent) => current = parent.to_path_buf(),
            None => {
                return Err(format!(
                    "Could not locate FiberOps project root (missing docker/docker-compose.yml + package.json) starting from {}",
                    start.display()
                ));
            }
        }
    }
}

pub fn detect_project_root() -> Result<PathBuf, String> {
    let cwd = std::env::current_dir()
        .map_err(|err| format!("Failed to read current working directory: {err}"))?;
    if let Ok(root) = find_project_root(&cwd) {
        return Ok(root);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Ok(root) = find_project_root(&exe) {
            return Ok(root);
        }
    }
    Err(format!(
        "Could not locate FiberOps project root from {}",
        cwd.display()
    ))
}

/// Parses `.env` content matching `apps/web/src/env.ts` quote-stripping rules.
pub fn parse_dotenv_content(content: &str) -> Vec<(String, String)> {
    let content = content.strip_prefix('\u{FEFF}').unwrap_or(content);
    let mut entries = Vec::new();
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(eq_idx) = line.find('=') else {
            continue;
        };
        if eq_idx == 0 {
            continue;
        }
        let key = line[..eq_idx].trim();
        if key.is_empty() {
            continue;
        }
        let raw_val = line[eq_idx + 1..].trim();
        let unquoted = strip_matching_quotes(raw_val);
        entries.push((key.to_string(), unquoted.to_string()));
    }
    entries
}

fn strip_matching_quotes(val: &str) -> &str {
    let bytes = val.as_bytes();
    if bytes.len() >= 2 {
        let first = bytes[0];
        let last = bytes[bytes.len() - 1];
        if (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'') {
            return &val[1..bytes.len() - 1];
        }
    }
    val
}

pub fn load_env_from_root(
    project_root: &Path,
    process_env: &BTreeMap<String, String>,
) -> LoadedEnv {
    let mut vars = process_env.clone();
    let mut files_found = Vec::new();

    let candidates = [
        project_root.join(".env.local"),
        project_root.join(".env"),
        project_root.join("apps").join("web").join(".env.local"),
        project_root.join("apps").join("web").join(".env"),
    ];

    for candidate in candidates {
        if !candidate.is_file() {
            continue;
        }
        files_found.push(candidate.clone());
        if let Ok(content) = fs::read_to_string(&candidate) {
            for (key, value) in parse_dotenv_content(&content) {
                let is_missing_or_empty = vars.get(&key).is_none_or(|v| v.is_empty());
                if is_missing_or_empty {
                    vars.insert(key, value);
                }
            }
        }
    }

    LoadedEnv { vars, files_found }
}

pub fn current_process_env_map() -> BTreeMap<String, String> {
    std::env::vars().collect()
}

pub fn apply_loaded_env_to_process(project_root: &Path) -> LoadedEnv {
    let proc_env = current_process_env_map();
    let loaded = load_env_from_root(project_root, &proc_env);
    for (k, v) in &loaded.vars {
        let missing_or_empty = std::env::var(k).map(|val| val.is_empty()).unwrap_or(true);
        if missing_or_empty && !v.is_empty() {
            // SAFETY: invoked at CLI startup on single-threaded control flow before spawning background threads.
            unsafe {
                std::env::set_var(k, v);
            }
        }
    }
    loaded
}

pub fn is_non_placeholder_secret(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if KNOWN_PLACEHOLDER_SECRETS.iter().any(|p| *p == lower) {
        return false;
    }
    if PLACEHOLDER_PREFIXES.iter().any(|prefix| lower.starts_with(prefix)) {
        return false;
    }
    true
}

pub fn audit_env(vars: &BTreeMap<String, String>, files_found: Vec<PathBuf>) -> EnvAuditReport {
    let mut items = Vec::new();

    let required_non_empty: &[&'static str] = &[
        "DATABASE_URL",
        "REDIS_URL",
        "MINIO_ACCESS_KEY",
        "MINIO_SECRET_KEY",
        "POSTGRES_PASSWORD",
        "REDIS_PASSWORD",
    ];

    for &key in required_non_empty {
        match vars.get(key).map(|v| v.trim()).filter(|v| !v.is_empty()) {
            Some(val) => items.push(EnvCheckItem {
                key,
                level: CheckLevel::Ok,
                detail: format!("present, len={}", val.chars().count()),
            }),
            None => items.push(EnvCheckItem {
                key,
                level: CheckLevel::Fail,
                detail: "missing or empty".to_string(),
            }),
        }
    }

    let required_secrets: &[&'static str] = &[
        "JWT_SECRET",
        "HMAC_ACTION_SECRET",
        "TELEGRAM_WEBHOOK_SECRET",
    ];

    for &key in required_secrets {
        items.push(check_secret_entry(key, vars.get(key).map(String::as_str), true));
    }

    // Optional backup encryption key with explicit HKDF fallback message
    match vars.get("BACKUP_ENCRYPTION_KEY").map(|v| v.trim()).filter(|v| !v.is_empty()) {
        Some(val) => items.push(check_secret_entry(
            "BACKUP_ENCRYPTION_KEY",
            Some(val),
            false,
        )),
        None => items.push(EnvCheckItem {
            key: "BACKUP_ENCRYPTION_KEY",
            level: CheckLevel::Info,
            detail: "not set (FOPSENC1 will derive key via HKDF-SHA256 from HMAC_ACTION_SECRET)"
                .to_string(),
        }),
    }

    if let Some(val) = vars
        .get("JWT_REFRESH_SECRET")
        .map(|v| v.trim())
        .filter(|v| !v.is_empty())
    {
        items.push(check_secret_entry("JWT_REFRESH_SECRET", Some(val), false));
    }

    EnvAuditReport { files_found, items }
}

fn check_secret_entry(key: &'static str, value: Option<&str>, required: bool) -> EnvCheckItem {
    let Some(raw) = value else {
        return EnvCheckItem {
            key,
            level: if required { CheckLevel::Fail } else { CheckLevel::Info },
            detail: "missing".to_string(),
        };
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return EnvCheckItem {
            key,
            level: if required { CheckLevel::Fail } else { CheckLevel::Info },
            detail: "empty".to_string(),
        };
    }

    let char_len = trimmed.chars().count();
    if !is_non_placeholder_secret(trimmed) {
        return EnvCheckItem {
            key,
            level: CheckLevel::Fail,
            detail: format!("placeholder value detected (len={char_len})"),
        };
    }
    if char_len < MIN_SECRET_LEN {
        return EnvCheckItem {
            key,
            level: CheckLevel::Fail,
            detail: format!("len={char_len} < {MIN_SECRET_LEN}"),
        };
    }

    EnvCheckItem {
        key,
        level: CheckLevel::Ok,
        detail: format!("present, len={char_len}"),
    }
}

pub fn format_env_audit_lines(report: &EnvAuditReport) -> Vec<String> {
    let mut lines = Vec::new();
    if report.files_found.is_empty() {
        lines.push("[WARN] No .env or .env.local files discovered in project root".to_string());
    } else {
        for path in &report.files_found {
            lines.push(format!("[INFO] Env file loaded: {}", path.display()));
        }
    }
    for item in &report.items {
        let tag = match item.level {
            CheckLevel::Ok => "OK",
            CheckLevel::Info => "INFO",
            CheckLevel::Fail => "FAIL",
        };
        lines.push(format!("[{tag}] {} ({})", item.key, item.detail));
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_dotenv_comments_quotes_and_embedded_equals() {
        let sample = "\n# Comment line\nEMPTY=\nDOUBLE=\"hello=world\"\nSINGLE='abc=123'\nUNQUOTED=plain_val  \nINVALID_NO_EQ\n=NO_KEY\n";
        let parsed = parse_dotenv_content(sample);
        assert_eq!(
            parsed,
            vec![
                ("EMPTY".to_string(), "".to_string()),
                ("DOUBLE".to_string(), "hello=world".to_string()),
                ("SINGLE".to_string(), "abc=123".to_string()),
                ("UNQUOTED".to_string(), "plain_val".to_string()),
            ]
        );
    }

    #[test]
    fn parses_dotenv_with_leading_utf8_bom() {
        let bom_sample = "\u{FEFF}DATABASE_URL=postgresql://u:p@localhost:5432/db\nREDIS_URL=redis://localhost:6379\n";
        let parsed = parse_dotenv_content(bom_sample);
        assert_eq!(
            parsed,
            vec![
                (
                    "DATABASE_URL".to_string(),
                    "postgresql://u:p@localhost:5432/db".to_string()
                ),
                (
                    "REDIS_URL".to_string(),
                    "redis://localhost:6379".to_string()
                ),
            ]
        );
    }

    #[test]
    fn env_loader_respects_non_overwrite_precedence() {
        let uniq = format!(
            "fiberops_cfg_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let dir = std::env::temp_dir().join(uniq);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(".env.local"), "A=\"from_local\"\nB=from_local\n").unwrap();
        fs::write(dir.join(".env"), "A=from_env\nC=from_env\n").unwrap();

        let mut proc_env = BTreeMap::new();
        proc_env.insert("B".to_string(), "from_proc".to_string());
        proc_env.insert("EMPTY_PROC".to_string(), "".to_string());

        let loaded = load_env_from_root(&dir, &proc_env);
        assert_eq!(loaded.vars.get("A").map(String::as_str), Some("from_local"));
        assert_eq!(loaded.vars.get("B").map(String::as_str), Some("from_proc"));
        assert_eq!(loaded.vars.get("C").map(String::as_str), Some("from_env"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn audit_env_rejects_short_and_placeholder_secrets_without_leaking_values() {
        let mut vars = BTreeMap::new();
        let canary = "CANARY_TOP_SECRET_VALUE_9876543210XYZ";
        vars.insert("DATABASE_URL".to_string(), "postgresql://u:p@localhost:5432/db".to_string());
        vars.insert("REDIS_URL".to_string(), "redis://localhost:6379".to_string());
        vars.insert("MINIO_ACCESS_KEY".to_string(), "minioadmin".to_string());
        vars.insert("MINIO_SECRET_KEY".to_string(), canary.to_string());
        vars.insert("POSTGRES_PASSWORD".to_string(), "pgpass123".to_string());
        vars.insert("REDIS_PASSWORD".to_string(), "redispass123".to_string());
        vars.insert("JWT_SECRET".to_string(), canary.to_string());
        vars.insert(
            "HMAC_ACTION_SECRET".to_string(),
            "replace-with-a-secure-random-32-byte-hex-secret".to_string(),
        );
        vars.insert("TELEGRAM_WEBHOOK_SECRET".to_string(), "short".to_string());

        let report = audit_env(&vars, vec![]);
        assert!(report.has_failures());
        let formatted = format_env_audit_lines(&report).join("\n");

        assert!(!formatted.contains(canary));
        assert!(!formatted.contains("CANARY_"));
        assert!(!formatted.contains("pgpass123"));
        assert!(!formatted.contains("replace-with-a-secure-random-32-byte-hex-secret"));
        assert!(formatted.contains("[OK] JWT_SECRET (present, len=37)"));
        assert!(formatted.contains("[FAIL] HMAC_ACTION_SECRET (placeholder value detected"));
        assert!(formatted.contains("[FAIL] TELEGRAM_WEBHOOK_SECRET (len=5 < 32)"));
    }
}
