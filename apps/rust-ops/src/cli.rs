use clap::{Args, Parser, Subcommand};

pub const DEFAULT_RETENTION_DAYS: u64 = 30;

#[derive(Debug, Parser)]
#[command(
    name = "fiberops-ops",
    version,
    about = "Unified cross-platform operations CLI for FiberOps"
)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Commands,
}

#[derive(Debug, Subcommand, PartialEq, Eq)]
pub enum Commands {
    /// Start FiberOps Docker stack and local or containerized Ollama AI runtime
    Up(UpArgs),
    /// Run PostgreSQL + MinIO backup with optional FOPSENC1 encryption and retention pruning
    Backup(BackupArgs),
    /// Rebuild Next.js/Rust core and sync .next assets into the fiberops-web container
    SyncWeb(SyncWebArgs),
    /// Inspect environment secrets, Docker containers, Ollama, backup storage, and @repo/rust-core
    Doctor,
}

#[derive(Debug, Args, PartialEq, Eq, Clone)]
pub struct UpArgs {
    /// Run Ollama inside Docker using the linux-docker-ai compose profile
    #[arg(long)]
    pub with_docker_ollama: bool,

    /// Keep host awake while streaming compose logs in the foreground
    #[arg(long)]
    pub keep_awake: bool,
}

#[derive(Debug, Args, PartialEq, Eq, Clone)]
pub struct BackupArgs {
    /// Encrypt backup archives using FOPSENC1 (gzip + AES-256-GCM)
    #[arg(long)]
    pub encrypt: bool,

    /// Retention period in days for backup artifacts and logs (minimum 1)
    #[arg(long, default_value_t = DEFAULT_RETENTION_DAYS, value_parser = clap::value_parser!(u64).range(1..))]
    pub retention_days: u64,
}

#[derive(Debug, Args, PartialEq, Eq, Clone)]
pub struct SyncWebArgs {
    /// Force Next.js standalone build output on Windows (NEXT_FORCE_STANDALONE=true)
    #[arg(long)]
    pub standalone: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_up_defaults_and_flags() {
        let cli = Cli::try_parse_from(["fiberops-ops", "up"]).unwrap();
        assert_eq!(
            cli.command,
            Commands::Up(UpArgs {
                with_docker_ollama: false,
                keep_awake: false,
            })
        );

        let cli = Cli::try_parse_from([
            "fiberops-ops",
            "up",
            "--with-docker-ollama",
            "--keep-awake",
        ])
        .unwrap();
        assert_eq!(
            cli.command,
            Commands::Up(UpArgs {
                with_docker_ollama: true,
                keep_awake: true,
            })
        );
    }

    #[test]
    fn parses_backup_defaults_and_flags() {
        let cli = Cli::try_parse_from(["fiberops-ops", "backup"]).unwrap();
        assert_eq!(
            cli.command,
            Commands::Backup(BackupArgs {
                encrypt: false,
                retention_days: 30,
            })
        );

        let cli = Cli::try_parse_from([
            "fiberops-ops",
            "backup",
            "--encrypt",
            "--retention-days",
            "7",
        ])
        .unwrap();
        assert_eq!(
            cli.command,
            Commands::Backup(BackupArgs {
                encrypt: true,
                retention_days: 7,
            })
        );
    }

    #[test]
    fn parses_sync_web_and_doctor() {
        let sync_default = Cli::try_parse_from(["fiberops-ops", "sync-web"]).unwrap();
        assert_eq!(
            sync_default.command,
            Commands::SyncWeb(SyncWebArgs { standalone: false })
        );

        let sync_standalone =
            Cli::try_parse_from(["fiberops-ops", "sync-web", "--standalone"]).unwrap();
        assert_eq!(
            sync_standalone.command,
            Commands::SyncWeb(SyncWebArgs { standalone: true })
        );

        let doc = Cli::try_parse_from(["fiberops-ops", "doctor"]).unwrap();
        assert_eq!(doc.command, Commands::Doctor);
    }

    #[test]
    fn rejects_unknown_subcommand_and_flags() {
        assert!(Cli::try_parse_from(["fiberops-ops", "unknown"]).is_err());
        assert!(Cli::try_parse_from(["fiberops-ops", "backup", "--bogus"]).is_err());
    }

    #[test]
    fn rejects_zero_retention_days_and_accepts_one() {
        let err = Cli::try_parse_from(["fiberops-ops", "backup", "--retention-days", "0"])
            .unwrap_err();
        assert_eq!(err.kind(), clap::error::ErrorKind::ValueValidation);

        let valid = Cli::try_parse_from(["fiberops-ops", "backup", "--retention-days", "1"])
            .unwrap();
        assert_eq!(
            valid.command,
            Commands::Backup(BackupArgs {
                encrypt: false,
                retention_days: 1,
            })
        );
    }
}
