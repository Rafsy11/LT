use crate::config::{
    audit_env, current_process_env_map, detect_project_root, format_env_audit_lines,
    load_env_from_root,
};
use crate::docker::{docker_info, list_running_containers};
use crate::http_probe::{model_is_present, normalize_ollama_base_url, probe_ollama_tags};
use crate::platform::{
    available_disk_bytes, detect_arch, detect_os, resolve_backup_base_dir,
    rust_core_node_filename,
};
use std::fs;
use std::time::Duration;

const REQUIRED_CONTAINERS: &[&str] = &[
    "fiberops-postgres",
    "fiberops-redis",
    "fiberops-minio",
    "fiberops-nginx",
    "fiberops-web",
];
const OPTIONAL_CONTAINERS: &[&str] = &["fiberops-ollama"];
const DEFAULT_OLLAMA_MODEL: &str = "qwen2.5:7b";

pub fn run() -> Result<(), String> {
    let os = detect_os();
    let arch = detect_arch();
    let project_root = detect_project_root()?;
    let proc_env = current_process_env_map();
    let loaded = load_env_from_root(&project_root, &proc_env);

    println!("=== FiberOps Doctor ===");
    println!("[INFO] OS/Arch: {}/{}", os.as_str(), arch.as_str());
    println!("[INFO] Project root: {}", project_root.display());

    let mut critical_failures: usize = 0;

    // 1. Secret-safe .env / .env.local validation (NEVER print values)
    let env_report = audit_env(&loaded.vars, loaded.files_found.clone());
    for line in format_env_audit_lines(&env_report) {
        println!("{line}");
    }
    if env_report.has_failures() {
        critical_failures += 1;
    }

    // 2. Docker daemon & container health
    match docker_info() {
        Ok(()) => {
            println!("[OK] Docker daemon reachable.");
            match list_running_containers() {
                Ok(running) => {
                    for &name in REQUIRED_CONTAINERS {
                        if running.iter().any(|r| r == name) {
                            println!("[OK] Container `{name}` is running.");
                        } else {
                            println!("[FAIL] Required container `{name}` is not running.");
                            critical_failures += 1;
                        }
                    }
                    for &name in OPTIONAL_CONTAINERS {
                        if running.iter().any(|r| r == name) {
                            println!("[OK] Optional container `{name}` is running.");
                        } else {
                            println!("[INFO] Optional container `{name}` is not running.");
                        }
                    }
                }
                Err(err) => {
                    println!("[FAIL] Could not list Docker containers: {err}");
                    critical_failures += 1;
                }
            }
        }
        Err(err) => {
            println!("[FAIL] {err}");
            critical_failures += 1;
        }
    }

    // 3. Ollama reachability & model check
    let target_model = loaded
        .vars
        .get("OLLAMA_MODEL")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_OLLAMA_MODEL);

    match normalize_ollama_base_url(loaded.vars.get("OLLAMA_BASE_URL").map(String::as_str)) {
        Ok(base_url) => match probe_ollama_tags(&base_url, Duration::from_secs(2)) {
            Ok(models) => {
                println!(
                    "[OK] Ollama reachable at {base_url} ({} models loaded/available).",
                    models.len()
                );
                if model_is_present(&models, target_model) {
                    println!("[OK] Ollama model `{target_model}` is present.");
                } else {
                    println!("[WARN] Ollama model `{target_model}` not found in /api/tags.");
                }
            }
            Err(err) => {
                println!("[WARN] Ollama unreachable at {base_url}: {err}");
            }
        },
        Err(err) => {
            println!("[WARN] {err}");
        }
    }

    // 4. Adaptive backup path writability + disk space
    let backup_dir = resolve_backup_base_dir(&project_root, &loaded.vars);
    let writable = check_dir_writable(&backup_dir);
    if writable {
        let free_str = available_disk_bytes(&backup_dir)
            .map(|b| format!("{:.2} GiB free", b as f64 / (1024.0 * 1024.0 * 1024.0)))
            .unwrap_or_else(|| "unknown free space".to_string());
        println!(
            "[OK] Adaptive backup directory writable: {} ({free_str})",
            backup_dir.display()
        );
    } else {
        println!(
            "[FAIL] Adaptive backup directory is not writable: {}",
            backup_dir.display()
        );
        critical_failures += 1;
    }

    // 5. @repo/rust-core native .node presence for host platform
    let rust_core_dir = project_root.join("packages").join("rust-core");
    if let Some(node_name) = rust_core_node_filename(os, arch) {
        let node_path = rust_core_dir.join(node_name);
        let binding_js = rust_core_dir.join("binding.js");
        if node_path.is_file() {
            println!("[OK] @repo/rust-core native binary found: {}", node_path.display());
        } else if binding_js.is_file() {
            println!(
                "[WARN] Host binary `{node_name}` not found, though `binding.js` exists."
            );
        } else {
            println!(
                "[WARN] @repo/rust-core binary `{node_name}` not built yet (run `pnpm --filter @repo/rust-core build`)."
            );
        }
    } else {
        println!("[INFO] No pre-mapped @repo/rust-core target filename for current arch.");
    }

    if critical_failures == 0 {
        println!("[OK] Doctor checks passed.");
        Ok(())
    } else {
        Err(format!(
            "Doctor detected {critical_failures} critical failure(s)"
        ))
    }
}

fn check_dir_writable(dir: &std::path::Path) -> bool {
    let mut probe_dir = dir;
    while !probe_dir.exists() {
        match probe_dir.parent() {
            Some(parent) => probe_dir = parent,
            None => return false,
        }
    }
    if !probe_dir.is_dir() {
        return false;
    }
    let probe = probe_dir.join(format!(
        ".fiberops_doctor_write_probe_{}",
        std::process::id()
    ));
    match fs::write(&probe, b"ok") {
        Ok(()) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::SystemTime;

    #[test]
    fn check_dir_writable_does_not_create_missing_leaf_directory() {
        let uniq = format!(
            "fiberops_doc_test_{}",
            SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let root = std::env::temp_dir().join(uniq);
        fs::create_dir_all(&root).unwrap();
        let non_existent_leaf = root.join("backups_not_yet_created");

        assert!(check_dir_writable(&non_existent_leaf));
        assert!(!non_existent_leaf.exists());

        let _ = fs::remove_dir_all(&root);
    }
}
