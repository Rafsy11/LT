use std::path::Path;
use std::process::{Command, Output, Stdio};

pub fn docker_info() -> Result<(), String> {
    let output = Command::new("docker")
        .arg("info")
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|err| format!("Failed to invoke docker CLI: {err}"))?;

    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            "Docker daemon is not running or unreachable".to_string()
        } else {
            format!("Docker daemon unavailable: {stderr}")
        })
    }
}

pub fn list_running_containers() -> Result<Vec<String>, String> {
    let output = Command::new("docker")
        .args(["ps", "--format", "{{.Names}}"])
        .output()
        .map_err(|err| format!("Failed to run docker ps: {err}"))?;
    if !output.status.success() {
        return Err(format!(
            "docker ps failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect())
}

pub fn is_container_running(name: &str) -> Result<bool, String> {
    let output = Command::new("docker")
        .args(["inspect", "-f", "{{.State.Running}}", name])
        .output()
        .map_err(|err| format!("Failed to inspect container {name}: {err}"))?;
    if !output.status.success() {
        return Ok(false);
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim() == "true")
}

pub fn start_containers(names: &[&str]) -> Result<(), String> {
    run_checked("docker", &build_args(&["start"], names), "docker start")
}

pub fn restart_containers(names: &[&str]) -> Result<(), String> {
    run_checked("docker", &build_args(&["restart"], names), "docker restart")
}

pub fn exec_status(container: &str, user: Option<&str>, cmd: &[&str]) -> Result<(), String> {
    let mut args = vec!["exec"];
    if let Some(u) = user {
        args.push("-u");
        args.push(u);
    }
    args.push(container);
    args.extend_from_slice(cmd);
    run_checked("docker", &args, "docker exec")
}

pub fn exec_output(container: &str, user: Option<&str>, cmd: &[&str]) -> Result<Output, String> {
    let mut args = vec!["exec"];
    if let Some(u) = user {
        args.push("-u");
        args.push(u);
    }
    args.push(container);
    args.extend_from_slice(cmd);
    Command::new("docker")
        .args(&args)
        .output()
        .map_err(|err| format!("Failed to run docker exec on {container}: {err}"))
}

pub fn cp(src: &str, dst: &str) -> Result<(), String> {
    run_checked("docker", &["cp", src, dst], "docker cp")
}

pub fn compose_up(
    compose_file: &Path,
    profile: Option<&str>,
    services: &[&str],
) -> Result<(), String> {
    let compose_str = compose_file.to_string_lossy().to_string();
    let mut args = vec!["compose", "-f", &compose_str];
    if let Some(prof) = profile {
        args.push("--profile");
        args.push(prof);
    }
    args.push("up");
    args.push("-d");
    args.extend_from_slice(services);
    run_checked_inherit("docker", &args, "docker compose up")
}

pub fn compose_down(compose_file: &Path, profile: Option<&str>) -> Result<(), String> {
    let compose_str = compose_file.to_string_lossy().to_string();
    let mut args = vec!["compose", "-f", &compose_str];
    if let Some(prof) = profile {
        args.push("--profile");
        args.push(prof);
    }
    args.push("down");
    run_checked_inherit("docker", &args, "docker compose down")
}

fn build_args<'a>(prefix: &[&'a str], rest: &[&'a str]) -> Vec<&'a str> {
    let mut args = Vec::with_capacity(prefix.len() + rest.len());
    args.extend_from_slice(prefix);
    args.extend_from_slice(rest);
    args
}

fn run_checked(bin: &str, args: &[&str], label: &str) -> Result<(), String> {
    let output = Command::new(bin)
        .args(args)
        .output()
        .map_err(|err| format!("Failed to execute {label}: {err}"))?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        Err(format!("{label} failed: {detail}"))
    }
}

fn run_checked_inherit(bin: &str, args: &[&str], label: &str) -> Result<(), String> {
    let status = Command::new(bin)
        .args(args)
        .status()
        .map_err(|err| format!("Failed to execute {label}: {err}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{label} exited with status {status}"))
    }
}
