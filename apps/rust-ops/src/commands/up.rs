use crate::cli::UpArgs;
use crate::config::{apply_loaded_env_to_process, detect_project_root};
use crate::docker::{compose_down, compose_up, docker_info, exec_output, exec_status};
use crate::http_probe::{model_is_present, normalize_ollama_base_url, probe_ollama_tags};
use crate::platform::{
    detect_os, find_executable_in_path, resolve_backup_base_dir, KeepAwakeGuard, TargetOs,
};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

const DEFAULT_OLLAMA_MODEL: &str = "qwen2.5:7b";
const OLLAMA_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const OLLAMA_STARTUP_POLL_ATTEMPTS: usize = 10;
const OLLAMA_STARTUP_POLL_INTERVAL: Duration = Duration::from_millis(500);
const LOG_POLL_INTERVAL: Duration = Duration::from_millis(25);

struct ChildProcessGuard(Option<Child>);

impl ChildProcessGuard {
    fn new() -> Self {
        Self(None)
    }

    fn set(&mut self, child: Child) {
        self.0 = Some(child);
    }

    fn terminate(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for ChildProcessGuard {
    fn drop(&mut self) {
        self.terminate();
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComposePlan {
    pub profile: Option<&'static str>,
    pub services: Vec<&'static str>,
}

pub fn decide_compose_plan(
    with_docker_ollama: bool,
    os: TargetOs,
    native_ollama_ready: bool,
) -> ComposePlan {
    if with_docker_ollama || (os == TargetOs::Linux && !native_ollama_ready) {
        ComposePlan {
            profile: Some("linux-docker-ai"),
            services: vec![],
        }
    } else {
        ComposePlan {
            profile: None,
            services: vec!["nginx", "nextjs-web", "postgres", "redis", "minio"],
        }
    }
}

pub fn run(args: UpArgs) -> Result<(), String> {
    let project_root = detect_project_root()?;
    let loaded = apply_loaded_env_to_process(&project_root);
    let compose_file = project_root.join("docker").join("docker-compose.yml");
    let os = detect_os();

    // Ensure Ollama thermal & memory tuning defaults match scripts/macos-m5-server.sh
    set_env_default("OLLAMA_HOST", "0.0.0.0:11434");
    set_env_default("OLLAMA_NUM_PARALLEL", "1");
    set_env_default("OLLAMA_MAX_LOADED_MODELS", "1");
    set_env_default("OLLAMA_KEEP_ALIVE", "10m");

    println!("[INFO] FiberOps project root: {}", project_root.display());
    println!("[INFO] Detected platform: {}", os.as_str());

    docker_info()?;
    println!("[OK] Docker daemon is running.");

    let ollama_base = normalize_ollama_base_url(loaded.vars.get("OLLAMA_BASE_URL").map(String::as_str))?;
    let target_model = loaded
        .vars
        .get("OLLAMA_MODEL")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_OLLAMA_MODEL)
        .to_string();

    let mut native_ollama_guard = ChildProcessGuard::new();
    let mut native_ollama_ready = false;

    if !args.with_docker_ollama {
        let extra_dirs = ollama_extra_dirs(os);
        let ollama_bin = find_executable_in_path("ollama", &extra_dirs);

        match probe_ollama_tags(&ollama_base, OLLAMA_PROBE_TIMEOUT) {
            Ok(models) => {
                native_ollama_ready = true;
                println!("[OK] Native Ollama reachable at {ollama_base}.");
                ensure_native_model_present(ollama_bin.as_deref(), &models, &target_model);
            }
            Err(_) => {
                if let Some(ref bin) = ollama_bin {
                    println!(
                        "[INFO] Starting native Ollama daemon ({})...",
                        bin.display()
                    );
                    let child = Command::new(bin)
                        .arg("serve")
                        .env("OLLAMA_HOST", "0.0.0.0:11434")
                        .env("OLLAMA_NUM_PARALLEL", "1")
                        .env("OLLAMA_MAX_LOADED_MODELS", "1")
                        .env("OLLAMA_KEEP_ALIVE", "10m")
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .spawn()
                        .map_err(|err| format!("Failed to spawn `ollama serve`: {err}"))?;
                    native_ollama_guard.set(child);

                    for _ in 0..OLLAMA_STARTUP_POLL_ATTEMPTS {
                        thread::sleep(OLLAMA_STARTUP_POLL_INTERVAL);
                        if let Ok(models) = probe_ollama_tags(&ollama_base, OLLAMA_PROBE_TIMEOUT) {
                            native_ollama_ready = true;
                            println!("[OK] Native Ollama started and reachable at {ollama_base}.");
                            ensure_native_model_present(Some(bin.as_path()), &models, &target_model);
                            break;
                        }
                    }

                    if !native_ollama_ready {
                        println!("[WARN] Native Ollama did not respond within 5s at {ollama_base}.");
                    }
                } else if os == TargetOs::Linux {
                    println!(
                        "[INFO] Native `ollama` CLI not found on Linux; enabling Docker profile `linux-docker-ai`."
                    );
                } else {
                    println!(
                        "[WARN] Native Ollama unreachable at {ollama_base} and `ollama` CLI not found. Re-run with `--with-docker-ollama` to run Ollama in Docker."
                    );
                }
            }
        }
    }

    let plan = decide_compose_plan(args.with_docker_ollama, os, native_ollama_ready);
    if let Some(prof) = plan.profile {
        println!("[INFO] Starting Docker Compose stack with profile `{prof}`...");
    } else {
        println!(
            "[INFO] Starting Docker Compose services: {}...",
            plan.services.join(" ")
        );
    }
    compose_up(&compose_file, plan.profile, &plan.services)?;

    if plan.profile.is_some() {
        ensure_docker_ollama_model(&target_model);
    }

    let backup_dir = resolve_backup_base_dir(&project_root, &loaded.vars);
    let http_port = loaded
        .vars
        .get("WEB_HTTP_PORT")
        .map(String::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("3000");
    let https_port = loaded
        .vars
        .get("WEB_HTTPS_PORT")
        .map(String::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("3443");

    println!("[INFO] Adaptive backup target: {}", backup_dir.display());
    println!("[INFO] Web endpoints: HTTP=:{http_port}, HTTPS=:{https_port}");
    println!("[INFO] Streaming container logs (press Ctrl+C to stop and run `docker compose down`)...");

    let shutting_down = Arc::new(AtomicBool::new(false));
    let shutdown_flag = Arc::clone(&shutting_down);

    ctrlc::set_handler(move || {
        if !shutdown_flag.swap(true, Ordering::SeqCst) {
            eprintln!("\n[INFO] Signal received — shutting down Docker Compose stack...");
        }
    })
    .map_err(|err| format!("Failed to register Ctrl+C/SIGTERM handler: {err}"))?;

    let keep_awake_guard = KeepAwakeGuard::acquire(args.keep_awake);
    if args.keep_awake && os == TargetOs::Windows && keep_awake_guard.is_active() {
        println!("[INFO] Windows keep-awake enabled (SetThreadExecutionState).");
    }

    let result = run_session_with_shutdown(
        keep_awake_guard,
        || stream_compose_logs(&compose_file, plan.profile, os, args.keep_awake, &shutting_down),
        || compose_down(&compose_file, plan.profile),
    );

    native_ollama_guard.terminate();

    result
}

fn run_session_with_shutdown<G, FStream, FDown>(
    keep_awake_guard: G,
    stream_logs: FStream,
    down: FDown,
) -> Result<(), String>
where
    FStream: FnOnce() -> Result<(), String>,
    FDown: FnOnce() -> Result<(), String>,
{
    let log_status = stream_logs();
    drop(keep_awake_guard);
    let down_status = down();

    match (log_status, down_status) {
        (Ok(()), Ok(())) => Ok(()),
        (Ok(()), Err(down_err)) => Err(down_err),
        (Err(log_err), Ok(())) => Err(log_err),
        (Err(log_err), Err(down_err)) => {
            eprintln!("[WARN] docker compose down error during cleanup: {down_err}");
            Err(log_err)
        }
    }
}

fn set_env_default(key: &str, value: &str) {
    let missing_or_empty = std::env::var(key).map(|v| v.is_empty()).unwrap_or(true);
    if missing_or_empty {
        // SAFETY: Called on main thread before spawning worker threads.
        unsafe {
            std::env::set_var(key, value);
        }
    }
}

fn ollama_extra_dirs(os: TargetOs) -> Vec<&'static Path> {
    match os {
        TargetOs::MacOs => vec![
            Path::new("/opt/homebrew/bin"),
            Path::new("/usr/local/bin"),
        ],
        TargetOs::Linux => vec![Path::new("/usr/local/bin")],
        TargetOs::Windows => vec![],
    }
}

fn ensure_native_model_present(ollama_bin: Option<&Path>, models: &[String], target_model: &str) {
    if model_is_present(models, target_model) {
        println!("[OK] Ollama model `{target_model}` is present.");
        return;
    }
    let Some(bin) = ollama_bin else {
        println!(
            "[WARN] Ollama model `{target_model}` is missing and `ollama` CLI was not found on PATH."
        );
        return;
    };
    println!("[INFO] Pulling missing Ollama model `{target_model}`...");
    match Command::new(bin).args(["pull", target_model]).status() {
        Ok(status) if status.success() => {
            println!("[OK] Pulled Ollama model `{target_model}`.");
        }
        Ok(status) => {
            println!("[WARN] `ollama pull {target_model}` exited with {status} (non-fatal).");
        }
        Err(err) => {
            println!("[WARN] Failed to run `ollama pull {target_model}`: {err}");
        }
    }
}

fn parse_ollama_list_models(stdout: &str) -> Vec<String> {
    stdout
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .filter(|token| *token != "NAME")
        .map(str::to_string)
        .collect()
}

fn docker_ollama_list_has_model(stdout: &str, target_model: &str) -> bool {
    let models = parse_ollama_list_models(stdout);
    model_is_present(&models, target_model)
}

fn ensure_docker_ollama_model(target_model: &str) {
    if let Ok(out) = exec_output("fiberops-ollama", None, &["ollama", "list"]) {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            if docker_ollama_list_has_model(&stdout, target_model) {
                println!("[OK] Containerized Ollama model `{target_model}` is present.");
                return;
            }
        }
    }
    println!("[INFO] Ensuring containerized Ollama model `{target_model}`...");
    if let Err(err) = exec_status("fiberops-ollama", None, &["ollama", "pull", target_model]) {
        println!("[WARN] Could not pull `{target_model}` in fiberops-ollama yet: {err}");
    }
}

#[derive(Debug, PartialEq, Eq)]
struct LogCommandSpec {
    program: &'static str,
    prefix_args: Vec<&'static str>,
    notice: Option<&'static str>,
}

fn select_log_command_spec(
    os: TargetOs,
    keep_awake: bool,
    has_caffeinate: bool,
    has_systemd_inhibit: bool,
) -> LogCommandSpec {
    match os {
        TargetOs::MacOs if has_caffeinate => LogCommandSpec {
            program: "caffeinate",
            prefix_args: vec!["-dimsu", "docker"],
            notice: Some("[INFO] macOS keep-awake active via `caffeinate -dimsu`."),
        },
        TargetOs::Linux if keep_awake && has_systemd_inhibit => LogCommandSpec {
            program: "systemd-inhibit",
            prefix_args: vec![
                "--what=idle:sleep",
                "--who=fiberops-ops",
                "--why=FiberOps Server",
                "--mode=block",
                "docker",
            ],
            notice: Some("[INFO] Linux keep-awake active via `systemd-inhibit`."),
        },
        TargetOs::Linux if keep_awake => LogCommandSpec {
            program: "docker",
            prefix_args: vec![],
            notice: Some(
                "[WARN] `--keep-awake` requested on Linux, but `systemd-inhibit` was not found in PATH; continuing without sleep inhibition.",
            ),
        },
        _ => LogCommandSpec {
            program: "docker",
            prefix_args: vec![],
            notice: None,
        },
    }
}

fn stream_compose_logs(
    compose_file: &Path,
    profile: Option<&str>,
    os: TargetOs,
    keep_awake: bool,
    shutting_down: &AtomicBool,
) -> Result<(), String> {
    let compose_str = compose_file.to_string_lossy().to_string();
    let mut compose_args: Vec<String> = vec!["compose".into(), "-f".into(), compose_str];
    if let Some(prof) = profile {
        compose_args.push("--profile".into());
        compose_args.push(prof.into());
    }
    compose_args.push("logs".into());
    compose_args.push("-f".into());

    let spec = select_log_command_spec(
        os,
        keep_awake,
        os == TargetOs::MacOs && find_executable_in_path("caffeinate", &[]).is_some(),
        os == TargetOs::Linux && find_executable_in_path("systemd-inhibit", &[]).is_some(),
    );
    if let Some(notice) = spec.notice {
        println!("{notice}");
    }

    let mut cmd = Command::new(spec.program);
    cmd.args(&spec.prefix_args).args(&compose_args);

    let mut child = cmd
        .spawn()
        .map_err(|err| format!("Failed to stream docker compose logs: {err}"))?;

    loop {
        match child.try_wait() {
            Ok(Some(_status)) => return Ok(()),
            Ok(None) => {
                if shutting_down.load(Ordering::SeqCst) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Ok(());
                }
                thread::sleep(LOG_POLL_INTERVAL);
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Failed waiting on docker compose logs: {err}"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn compose_plan_selects_profile_correctly_by_os_and_flags() {
        let win_default = decide_compose_plan(false, TargetOs::Windows, false);
        assert_eq!(win_default.profile, None);
        assert_eq!(
            win_default.services,
            vec!["nginx", "nextjs-web", "postgres", "redis", "minio"]
        );

        let win_forced = decide_compose_plan(true, TargetOs::Windows, true);
        assert_eq!(win_forced.profile, Some("linux-docker-ai"));
        assert!(win_forced.services.is_empty());

        let linux_no_native = decide_compose_plan(false, TargetOs::Linux, false);
        assert_eq!(linux_no_native.profile, Some("linux-docker-ai"));

        let linux_with_native = decide_compose_plan(false, TargetOs::Linux, true);
        assert_eq!(linux_with_native.profile, None);

        let mac_default = decide_compose_plan(false, TargetOs::MacOs, true);
        assert_eq!(mac_default.profile, None);
    }

    struct DummyGuard<'a>(&'a RefCell<Vec<&'static str>>);
    impl Drop for DummyGuard<'_> {
        fn drop(&mut self) {
            self.0.borrow_mut().push("guard_dropped");
        }
    }

    #[test]
    fn shutdown_orchestrator_always_runs_down_on_main_thread_after_signal() {
        let events = RefCell::new(Vec::new());
        let shutting_down = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&shutting_down);
        let guard = DummyGuard(&events);

        let res = run_session_with_shutdown(
            guard,
            || {
                // Simulate ctrlc handler flipping the flag before stream returns
                flag.store(true, Ordering::SeqCst);
                events.borrow_mut().push("stream_done");
                Ok(())
            },
            || {
                events.borrow_mut().push("compose_down");
                Ok(())
            },
        );

        assert!(res.is_ok());
        assert_eq!(
            *events.borrow(),
            vec!["stream_done", "guard_dropped", "compose_down"]
        );
    }

    #[test]
    fn shutdown_orchestrator_runs_down_even_when_stream_errors() {
        let events = RefCell::new(Vec::new());
        let guard = DummyGuard(&events);

        let res = run_session_with_shutdown(
            guard,
            || {
                events.borrow_mut().push("stream_err");
                Err("stream failed".to_string())
            },
            || {
                events.borrow_mut().push("compose_down");
                Ok(())
            },
        );

        assert_eq!(res.unwrap_err(), "stream failed");
        assert_eq!(
            *events.borrow(),
            vec!["stream_err", "guard_dropped", "compose_down"]
        );
    }

    #[test]
    fn shutdown_orchestrator_propagates_down_error_when_stream_succeeds() {
        let res = run_session_with_shutdown((), || Ok(()), || Err("down failed".to_string()));
        assert_eq!(res.unwrap_err(), "down failed");
    }

    #[test]
    fn log_command_warns_on_linux_keep_awake_without_systemd_inhibit() {
        let missing_inhibit = select_log_command_spec(TargetOs::Linux, true, false, false);
        assert_eq!(missing_inhibit.program, "docker");
        assert!(missing_inhibit.prefix_args.is_empty());
        assert!(missing_inhibit
            .notice
            .is_some_and(|msg| msg.starts_with("[WARN]") && msg.contains("systemd-inhibit")));

        let with_inhibit = select_log_command_spec(TargetOs::Linux, true, false, true);
        assert_eq!(with_inhibit.program, "systemd-inhibit");
        assert!(with_inhibit
            .notice
            .is_some_and(|msg| msg.starts_with("[INFO]")));

        let linux_no_flag = select_log_command_spec(TargetOs::Linux, false, false, false);
        assert_eq!(linux_no_flag.program, "docker");
        assert!(linux_no_flag.notice.is_none());
    }

    #[test]
    fn docker_ollama_list_matches_exact_and_latest_tags() {
        let list_output = "\
NAME                        ID              SIZE      MODIFIED
qwen2.5:7b                  845dbda0ea48    4.7 GB    2 hours ago
nomic-embed-text:latest     0a109f422b47    274 MB    2 days ago
llama3                      111111111111    4.9 GB    3 days ago
";
        assert!(docker_ollama_list_has_model(list_output, "qwen2.5:7b"));
        assert!(docker_ollama_list_has_model(list_output, "nomic-embed-text"));
        assert!(docker_ollama_list_has_model(
            list_output,
            "nomic-embed-text:latest"
        ));
        assert!(docker_ollama_list_has_model(list_output, "llama3:latest"));
        assert!(!docker_ollama_list_has_model(list_output, "NAME"));
        assert!(!docker_ollama_list_has_model(list_output, "mistral:7b"));
    }
}
