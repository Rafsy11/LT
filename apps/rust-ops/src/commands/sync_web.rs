use crate::cli::SyncWebArgs;
use crate::config::{apply_loaded_env_to_process, detect_project_root};
use crate::docker::{
    cp as docker_cp, exec_output, exec_status, is_container_running, restart_containers,
    start_containers,
};
use crate::platform::{detect_os, find_executable_in_path, TargetOs};
use std::fs;
use std::path::Path;
use std::process::Command;

const WEB_CONTAINER: &str = "fiberops-web";
const NGINX_CONTAINER: &str = "fiberops-nginx";

pub fn run(args: SyncWebArgs) -> Result<(), String> {
    let project_root = detect_project_root()?;
    let loaded = apply_loaded_env_to_process(&project_root);
    let os = detect_os();

    // 1. Ensure fiberops-web & fiberops-nginx are running
    if !is_container_running(WEB_CONTAINER)? {
        println!("[INFO] Starting {WEB_CONTAINER} and {NGINX_CONTAINER}...");
        start_containers(&[WEB_CONTAINER, NGINX_CONTAINER])?;
    } else {
        println!("[OK] Container {WEB_CONTAINER} is running.");
    }

    // 2. Run pnpm db:generate, @repo/rust-core build, and @repo/web build
    let pnpm_bin = find_executable_in_path("pnpm", &[])
        .ok_or_else(|| "pnpm executable not found on PATH".to_string())?;

    println!("[INFO] Running `pnpm db:generate`...");
    run_pnpm(&pnpm_bin, &project_root, &["db:generate"], false)?;

    println!("[INFO] Running `pnpm --filter @repo/rust-core build`...");
    run_pnpm(
        &pnpm_bin,
        &project_root,
        &["--filter", "@repo/rust-core", "build"],
        false,
    )?;

    let env_force_standalone = loaded
        .vars
        .get("NEXT_FORCE_STANDALONE")
        .map(|s| s.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let force_standalone = args.standalone || env_force_standalone;

    println!(
        "[INFO] Running `pnpm --filter @repo/web build` (NEXT_FORCE_STANDALONE={})...",
        force_standalone
    );
    run_pnpm(
        &pnpm_bin,
        &project_root,
        &["--filter", "@repo/web", "build"],
        force_standalone,
    )?;

    // 3. Warn on host vs container ABI mismatch (never overwrite Linux .node files in container)
    if let Ok(out) = exec_output(WEB_CONTAINER, None, &["uname", "-s", "-m"]) {
        if out.status.success() {
            let container_uname = String::from_utf8_lossy(&out.stdout).trim().to_string();
            println!("[INFO] Container platform: {container_uname}");
        }
    }
    if os != TargetOs::Linux {
        println!(
            "[INFO] Host OS is `{}`; preserving Linux @repo/rust-core .node binaries inside {WEB_CONTAINER} (not copying host .node binaries).",
            os.as_str()
        );
    }

    // 4. Clean and copy apps/web/.next into fiberops-web
    let local_next_dir = project_root.join("apps").join("web").join(".next");
    if !local_next_dir.is_dir() {
        return Err(format!(
            "Missing Next.js build output at {}",
            local_next_dir.display()
        ));
    }

    println!("[INFO] Replacing /app/apps/web/.next inside {WEB_CONTAINER}...");
    exec_status(
        WEB_CONTAINER,
        Some("root"),
        &["rm", "-rf", "/app/apps/web/.next"],
    )?;

    let local_next_str = local_next_dir.to_string_lossy().to_string();
    let dst_next = format!("{WEB_CONTAINER}:/app/apps/web/.next");
    docker_cp(&local_next_str, &dst_next)?;

    // If standalone server.js was produced, also sync server.js while keeping Linux node_modules intact
    let standalone_server_js = local_next_dir
        .join("standalone")
        .join("apps")
        .join("web")
        .join("server.js");
    if standalone_server_js.is_file() {
        let server_js_str = standalone_server_js.to_string_lossy().to_string();
        let dst_server_js = format!("{WEB_CONTAINER}:/app/apps/web/server.js");
        if let Err(err) = docker_cp(&server_js_str, &dst_server_js) {
            println!("[WARN] Could not copy standalone server.js (non-fatal): {err}");
        }
    }

    // Copy Prisma query engine if present and fix ownership
    exec_status(
        WEB_CONTAINER,
        Some("root"),
        &[
            "sh",
            "-c",
            "cp /app/node_modules/.pnpm/@prisma+client*/node_modules/.prisma/client/libquery_engine* /app/apps/web/.next/server/ 2>/dev/null || true",
        ],
    )?;
    exec_status(
        WEB_CONTAINER,
        Some("root"),
        &["chown", "-R", "nextjs:nodejs", "/app/apps/web/.next"],
    )?;

    // 5. Restart containers and verify BUILD_ID parity
    println!("[INFO] Restarting {WEB_CONTAINER} and {NGINX_CONTAINER}...");
    restart_containers(&[WEB_CONTAINER, NGINX_CONTAINER])?;

    let local_build_id_path = local_next_dir.join("BUILD_ID");
    let local_build_id = fs::read_to_string(&local_build_id_path)
        .map_err(|err| format!("Failed to read {}: {err}", local_build_id_path.display()))?
        .trim()
        .to_string();

    let container_id_out = exec_output(
        WEB_CONTAINER,
        None,
        &["cat", "/app/apps/web/.next/BUILD_ID"],
    )?;
    if !container_id_out.status.success() {
        return Err("Failed to read /app/apps/web/.next/BUILD_ID inside container".to_string());
    }
    let container_build_id = String::from_utf8_lossy(&container_id_out.stdout)
        .trim()
        .to_string();

    if local_build_id == container_build_id && !local_build_id.is_empty() {
        println!("[OK] Sync verified (BUILD_ID: {container_build_id}).");
        Ok(())
    } else {
        Err(format!(
            "BUILD_ID mismatch! local={local_build_id} container={container_build_id}"
        ))
    }
}

fn run_pnpm(
    pnpm_bin: &Path,
    project_root: &Path,
    args: &[&str],
    force_standalone: bool,
) -> Result<(), String> {
    let mut cmd = Command::new(pnpm_bin);
    cmd.current_dir(project_root).args(args);
    if force_standalone {
        cmd.env("NEXT_FORCE_STANDALONE", "true");
    }
    let status = cmd
        .status()
        .map_err(|err| format!("Failed to run pnpm {:?}: {err}", args))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("pnpm {:?} failed with status {status}", args))
    }
}
