mod cli;
mod commands;
mod config;
mod crypto;
mod docker;
mod http_probe;
mod platform;

use clap::Parser;
use cli::{Cli, Commands};
use std::process::ExitCode;

fn main() -> ExitCode {
    let cli = Cli::parse();

    let result = match cli.command {
        Commands::Up(args) => commands::up::run(args),
        Commands::Backup(args) => commands::backup::run(args),
        Commands::SyncWeb(args) => commands::sync_web::run(args),
        Commands::Doctor => commands::doctor::run(),
    };

    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("[ERROR] {err}");
            ExitCode::FAILURE
        }
    }
}
