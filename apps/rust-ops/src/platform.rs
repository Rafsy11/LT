use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetOs {
    Windows,
    MacOs,
    Linux,
}

impl TargetOs {
    pub fn as_str(self) -> &'static str {
        match self {
            TargetOs::Windows => "windows",
            TargetOs::MacOs => "macos",
            TargetOs::Linux => "linux",
        }
    }

    pub fn default_external_ssd_mount(self) -> Option<&'static str> {
        match self {
            TargetOs::MacOs => Some("/Volumes/FiberOpsBackup"),
            TargetOs::Linux => Some("/mnt/fiberops-backup"),
            TargetOs::Windows => None,
        }
    }
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetArch {
    X64,
    Arm64,
    Other(&'static str),
}

impl TargetArch {
    pub fn as_str(self) -> &'static str {
        match self {
            TargetArch::X64 => "x64",
            TargetArch::Arm64 => "arm64",
            TargetArch::Other(s) => s,
        }
    }
}

pub fn detect_os() -> TargetOs {
    #[cfg(target_os = "windows")]
    {
        TargetOs::Windows
    }
    #[cfg(target_os = "macos")]
    {
        TargetOs::MacOs
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        TargetOs::Linux
    }
}

pub fn detect_arch() -> TargetArch {
    #[cfg(target_arch = "x86_64")]
    {
        TargetArch::X64
    }
    #[cfg(target_arch = "aarch64")]
    {
        TargetArch::Arm64
    }
    #[cfg(all(not(target_arch = "x86_64"), not(target_arch = "aarch64")))]
    {
        TargetArch::Other(std::env::consts::ARCH)
    }
}

pub fn rust_core_node_filename(os: TargetOs, arch: TargetArch) -> Option<&'static str> {
    match (os, arch) {
        (TargetOs::Windows, TargetArch::X64) => Some("rust-core.win32-x64-msvc.node"),
        (TargetOs::Windows, TargetArch::Arm64) => Some("rust-core.win32-arm64-msvc.node"),
        (TargetOs::MacOs, TargetArch::Arm64) => Some("rust-core.darwin-arm64.node"),
        (TargetOs::MacOs, TargetArch::X64) => Some("rust-core.darwin-x64.node"),
        (TargetOs::Linux, TargetArch::X64) => Some("rust-core.linux-x64-gnu.node"),
        (TargetOs::Linux, TargetArch::Arm64) => Some("rust-core.linux-arm64-gnu.node"),
        _ => None,
    }
}

pub fn resolve_backup_base_dir_with<F>(
    project_root: &Path,
    os: TargetOs,
    external_ssd_path: Option<&str>,
    backup_dir: Option<&str>,
    dir_exists: F,
) -> PathBuf
where
    F: Fn(&Path) -> bool,
{
    if let Some(ext) = external_ssd_path.map(str::trim).filter(|s| !s.is_empty()) {
        let ext_path = Path::new(ext);
        if dir_exists(ext_path) {
            return ext_path.join("fiberops-backups");
        }
    }

    if let Some(default_mount) = os.default_external_ssd_mount() {
        let mount_path = Path::new(default_mount);
        if dir_exists(mount_path) {
            return mount_path.join("fiberops-backups");
        }
    }

    if let Some(configured) = backup_dir.map(str::trim).filter(|s| !s.is_empty()) {
        let candidate = Path::new(configured);
        if candidate.is_absolute() {
            return candidate.to_path_buf();
        }
        return project_root.join(candidate);
    }

    project_root.join("backups")
}

pub fn resolve_backup_base_dir(project_root: &Path, env: &BTreeMap<String, String>) -> PathBuf {
    resolve_backup_base_dir_with(
        project_root,
        detect_os(),
        env.get("EXTERNAL_SSD_PATH").map(String::as_str),
        env.get("BACKUP_DIR").map(String::as_str),
        |p| p.is_dir(),
    )
}

pub fn find_executable_in_path(name: &str, extra_dirs: &[&Path]) -> Option<PathBuf> {
    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        search_dirs.extend(std::env::split_paths(&path_var));
    }
    for dir in extra_dirs {
        search_dirs.push((*dir).to_path_buf());
    }

    #[cfg(windows)]
    let candidates: Vec<String> = {
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".exe") || lower.ends_with(".cmd") || lower.ends_with(".bat") {
            vec![name.to_string()]
        } else {
            vec![
                format!("{name}.exe"),
                format!("{name}.cmd"),
                format!("{name}.bat"),
                name.to_string(),
            ]
        }
    };

    #[cfg(not(windows))]
    let candidates: Vec<String> = vec![name.to_string()];

    for dir in search_dirs {
        for cand in &candidates {
            let full = dir.join(cand);
            if is_executable_file(&full) {
                return Some(full);
            }
        }
    }
    None
}

fn is_executable_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path)
            .map(|meta| meta.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn SetThreadExecutionState(es_flags: u32) -> u32;
    fn GetDiskFreeSpaceExW(
        lp_directory_name: *const u16,
        lp_free_bytes_available_to_caller: *mut u64,
        lp_total_number_of_bytes: *mut u64,
        lp_total_number_of_free_bytes: *mut u64,
    ) -> i32;
}

#[cfg(windows)]
const ES_CONTINUOUS: u32 = 0x8000_0000;
#[cfg(windows)]
const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;

pub struct KeepAwakeGuard {
    active: bool,
}

impl KeepAwakeGuard {
    pub fn acquire(enable: bool) -> Self {
        if !enable {
            return Self { active: false };
        }
        #[cfg(windows)]
        {
            // SAFETY: Win32 SetThreadExecutionState with standard ES_CONTINUOUS | ES_SYSTEM_REQUIRED flags.
            let prev = unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
            Self { active: prev != 0 }
        }
        #[cfg(not(windows))]
        {
            Self { active: true }
        }
    }

    pub fn is_active(&self) -> bool {
        self.active
    }
}

impl Drop for KeepAwakeGuard {
    fn drop(&mut self) {
        if self.active {
            #[cfg(windows)]
            {
                // SAFETY: Clears ES_SYSTEM_REQUIRED while preserving ES_CONTINUOUS.
                unsafe {
                    SetThreadExecutionState(ES_CONTINUOUS);
                }
            }
            self.active = false;
        }
    }
}

pub fn resolve_existing_ancestor(path: &Path) -> Option<PathBuf> {
    let mut cursor = Some(path);
    while let Some(dir) = cursor {
        if dir.as_os_str().is_empty() {
            let dot = Path::new(".");
            return dot.is_dir().then(|| dot.to_path_buf());
        }
        if dir.is_dir() {
            return Some(dir.to_path_buf());
        }
        cursor = dir.parent();
    }
    None
}

pub fn available_disk_bytes(path: &Path) -> Option<u64> {
    let target = resolve_existing_ancestor(path)?;

    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let mut wide: Vec<u16> = target.as_os_str().encode_wide().collect();
        wide.push(0);
        let mut free_avail: u64 = 0;
        let mut total: u64 = 0;
        let mut total_free: u64 = 0;
        // SAFETY: Valid null-terminated UTF-16 path and valid mutable u64 out-pointers.
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_avail as *mut u64,
                &mut total as *mut u64,
                &mut total_free as *mut u64,
            )
        };
        if ok != 0 {
            Some(free_avail)
        } else {
            None
        }
    }

    #[cfg(not(windows))]
    {
        let output = std::process::Command::new("df")
            .arg("-k")
            .arg("-P")
            .arg(&target)
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let data_line = stdout.lines().nth(1)?;
        let avail_kb: u64 = data_line.split_whitespace().nth(3)?.parse().ok()?;
        Some(avail_kb.saturating_mul(1024))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adaptive_backup_dir_priority_across_platforms() {
        let root = Path::new("/workspace/fiberops");

        // 1. Explicit EXTERNAL_SSD_PATH wins when directory exists
        let p1 = resolve_backup_base_dir_with(
            root,
            TargetOs::MacOs,
            Some("/Volumes/CustomSSD"),
            Some("/custom/backup"),
            |p| p == Path::new("/Volumes/CustomSSD") || p == Path::new("/Volumes/FiberOpsBackup"),
        );
        assert_eq!(p1, PathBuf::from("/Volumes/CustomSSD").join("fiberops-backups"));

        // 2. macOS default mount used when EXTERNAL_SSD_PATH absent/missing
        let p2 = resolve_backup_base_dir_with(
            root,
            TargetOs::MacOs,
            Some("/Volumes/Missing"),
            Some("./alt-backups"),
            |p| p == Path::new("/Volumes/FiberOpsBackup"),
        );
        assert_eq!(
            p2,
            PathBuf::from("/Volumes/FiberOpsBackup").join("fiberops-backups")
        );

        // 3. Linux default mount used when present
        let p3 = resolve_backup_base_dir_with(
            root,
            TargetOs::Linux,
            None,
            None,
            |p| p == Path::new("/mnt/fiberops-backup"),
        );
        assert_eq!(
            p3,
            PathBuf::from("/mnt/fiberops-backup").join("fiberops-backups")
        );

        // 4. BACKUP_DIR fallback (relative resolved against project_root)
        let p4 = resolve_backup_base_dir_with(
            root,
            TargetOs::Windows,
            None,
            Some("custom-backups"),
            |_| false,
        );
        assert_eq!(p4, root.join("custom-backups"));

        // 5. Final fallback: <project_root>/backups
        let p5 = resolve_backup_base_dir_with(root, TargetOs::Windows, None, None, |_| false);
        assert_eq!(p5, root.join("backups"));
    }

    #[test]
    fn rust_core_node_filenames_match_all_six_targets() {
        assert_eq!(
            rust_core_node_filename(TargetOs::Windows, TargetArch::X64),
            Some("rust-core.win32-x64-msvc.node")
        );
        assert_eq!(
            rust_core_node_filename(TargetOs::Windows, TargetArch::Arm64),
            Some("rust-core.win32-arm64-msvc.node")
        );
        assert_eq!(
            rust_core_node_filename(TargetOs::MacOs, TargetArch::Arm64),
            Some("rust-core.darwin-arm64.node")
        );
        assert_eq!(
            rust_core_node_filename(TargetOs::MacOs, TargetArch::X64),
            Some("rust-core.darwin-x64.node")
        );
        assert_eq!(
            rust_core_node_filename(TargetOs::Linux, TargetArch::X64),
            Some("rust-core.linux-x64-gnu.node")
        );
        assert_eq!(
            rust_core_node_filename(TargetOs::Linux, TargetArch::Arm64),
            Some("rust-core.linux-arm64-gnu.node")
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_keep_awake_and_disk_space_smoke() {
        let guard = KeepAwakeGuard::acquire(true);
        assert!(guard.is_active());
        drop(guard);

        let avail = available_disk_bytes(Path::new("."));
        assert!(avail.is_some());
        assert!(avail.unwrap() > 0);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn unix_os_detection_and_disk_space_smoke() {
        let os = detect_os();
        assert!(matches!(os, TargetOs::MacOs | TargetOs::Linux));
        let avail = available_disk_bytes(Path::new("."));
        assert!(avail.is_some());
    }

    #[test]
    fn available_disk_bytes_walks_ancestors_for_multi_level_missing_paths() {
        let uniq = format!(
            "fiberops_disk_ancestor_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let root = std::env::temp_dir().join(uniq);
        std::fs::create_dir_all(&root).unwrap();

        let nested = root.join("missing_lvl1").join("missing_lvl2").join("backups");
        assert_eq!(resolve_existing_ancestor(&nested), Some(root.clone()));

        let avail = available_disk_bytes(&nested);
        assert!(avail.is_some());
        assert!(avail.unwrap() > 0);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn unix_executable_bit_is_required_for_path_lookup() {
        use std::os::unix::fs::PermissionsExt;
        let uniq = format!(
            "fiberops_exec_bit_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let dir = std::env::temp_dir().join(uniq);
        std::fs::create_dir_all(&dir).unwrap();

        let non_exec = dir.join("non_exec_tool");
        std::fs::write(&non_exec, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&non_exec, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!is_executable_file(&non_exec));

        let exec_file = dir.join("exec_tool");
        std::fs::write(&exec_file, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&exec_file, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(is_executable_file(&exec_file));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
