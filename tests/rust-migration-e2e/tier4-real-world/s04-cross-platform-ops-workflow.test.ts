import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  resolveFiberOpsBinary,
  resolveRepoRoot,
  restoreTestEnv,
  runFiberOps,
  withTempDir,
} from '../helpers/rust-e2e-harness';

function createMockDockerEnv(
  tempDir: string,
  extraEnv: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
  const binDir = path.join(tempDir, 'mock-bin');
  fs.mkdirSync(binDir, { recursive: true });

  if (process.platform === 'win32') {
    const exePath = path.join(binDir, 'docker.exe');
    const cscPath = path.join(
      process.env.WINDIR ?? 'C:\\Windows',
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe',
    );
    if (fs.existsSync(cscPath)) {
      const csPath = path.join(binDir, 'mock-docker.cs');
      fs.writeFileSync(
        csPath,
        `using System;
using System.IO;
class MockDocker {
  static int Main(string[] args) {
    if (args.Length == 0) return 1;
    string cmd = args[0];
    if (cmd == "info") return 0;
    if (cmd == "ps") {
      Console.Write("fiberops-postgres\\nfiberops-minio\\n");
      return 0;
    }
    if (cmd == "exec" && Array.IndexOf(args, "pg_dump") >= 0) {
      Console.Write(
        "-- FiberOps PostgreSQL offline test dump\\n" +
        "BEGIN;\\n" +
        "CREATE TABLE IF NOT EXISTS fiberops_backup_probe (id INT PRIMARY KEY, label TEXT);\\n" +
        "INSERT INTO fiberops_backup_probe VALUES (1, 'offline-e2e-ok');\\n" +
        "COMMIT;\\n"
      );
      return 0;
    }
    if (cmd == "cp" && args.Length >= 3) {
      string dstDir = args[2];
      Directory.CreateDirectory(dstDir);
      File.WriteAllText(Path.Combine(dstDir, "proof-sample.txt"), "FiberOps offline MinIO proof fixture\\n");
      return 0;
    }
    Console.Error.WriteLine("mock docker: unsupported subcommand: " + string.Join(" ", args));
    return 1;
  }
}
`,
        'utf8',
      );
      const compile = spawnSync(cscPath, ['/nologo', `/out:${exePath}`, csPath], {
        encoding: 'utf8',
      });
      assert.equal(
        compile.status,
        0,
        `Failed to compile mock docker.exe via csc.exe: ${compile.stdout}\n${compile.stderr}`,
      );
    } else {
      const rsPath = path.join(binDir, 'mock-docker.rs');
      fs.writeFileSync(
        rsPath,
        `use std::fs;
use std::path::Path;
fn main() {
    let all_args: Vec<String> = std::env::args().collect();
    let args = if all_args.len() > 1 { &all_args[1..] } else { &[] };
    if args.is_empty() { std::process::exit(1); }
    match args[0].as_str() {
        "info" => std::process::exit(0),
        "ps" => {
            print!("fiberops-postgres\\nfiberops-minio\\n");
            std::process::exit(0);
        }
        "exec" if args.iter().any(|a| a == "pg_dump") => {
            print!("-- FiberOps PostgreSQL offline test dump\\nBEGIN;\\nCREATE TABLE IF NOT EXISTS fiberops_backup_probe (id INT PRIMARY KEY, label TEXT);\\nINSERT INTO fiberops_backup_probe VALUES (1, 'offline-e2e-ok');\\nCOMMIT;\\n");
            std::process::exit(0);
        }
        "cp" if args.len() >= 3 => {
            let dst = Path::new(&args[2]);
            let _ = fs::create_dir_all(dst);
            let _ = fs::write(dst.join("proof-sample.txt"), b"FiberOps offline MinIO proof fixture\\n");
            std::process::exit(0);
        }
        _ => {
            eprintln!("mock docker: unsupported subcommand: {}", args.join(" "));
            std::process::exit(1);
        }
    }
}
`,
        'utf8',
      );
      const compile = spawnSync('rustc', ['-O', '-o', exePath, rsPath], { encoding: 'utf8' });
      assert.equal(
        compile.status,
        0,
        `Failed to compile mock docker.exe via rustc: ${compile.stdout}\n${compile.stderr}`,
      );
    }
  } else {
    const mockScriptPath = path.join(binDir, 'mock-docker.js');
    const mockScript = `'use strict';
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const cmd = args[0];

if (cmd === 'info') {
  process.exit(0);
}

if (cmd === 'ps') {
  process.stdout.write('fiberops-postgres\\nfiberops-minio\\n');
  process.exit(0);
}

if (cmd === 'exec' && args.includes('pg_dump')) {
  process.stdout.write(
    '-- FiberOps PostgreSQL offline test dump\\n' +
    'BEGIN;\\n' +
    'CREATE TABLE IF NOT EXISTS fiberops_backup_probe (id INT PRIMARY KEY, label TEXT);\\n' +
    'INSERT INTO fiberops_backup_probe VALUES (1, \\'offline-e2e-ok\\');\\n' +
    'COMMIT;\\n',
  );
  process.exit(0);
}

if (cmd === 'cp') {
  const dstDir = args[2];
  if (!dstDir) {
    process.stderr.write('mock docker cp: missing destination path\\n');
    process.exit(1);
  }
  fs.mkdirSync(dstDir, { recursive: true });
  fs.writeFileSync(
    path.join(dstDir, 'proof-sample.txt'),
    'FiberOps offline MinIO proof fixture\\n',
    'utf8',
  );
  process.exit(0);
}

process.stderr.write('mock docker: unsupported subcommand: ' + args.join(' ') + '\\n');
process.exit(1);
`;
    fs.writeFileSync(mockScriptPath, mockScript, 'utf8');
    const shPath = path.join(binDir, 'docker');
    fs.writeFileSync(
      shPath,
      `#!/bin/sh\nexec "${process.execPath}" "${mockScriptPath}" "$@"\n`,
      'utf8',
    );
    fs.chmodSync(shPath, 0o755);
  }

  const nextEnv: Record<string, string | undefined> = {
    NODE_ENV: process.env.NODE_ENV ?? 'test',
  };
  const pathParts: string[] = [binDir];
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase() === 'PATH') {
      if (value) pathParts.push(value);
      continue;
    }
    nextEnv[key] = value;
  }
  const pathVarName = process.platform === 'win32' ? 'Path' : 'PATH';
  nextEnv[pathVarName] = pathParts.join(path.delimiter);

  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) {
      delete nextEnv[key];
    } else {
      nextEnv[key] = value;
    }
  }
  return nextEnv as NodeJS.ProcessEnv;
}

describe('Tier 4 — Scenario 4: Cross-Platform Unified Ops CLI Workflow (F1, F2, F10)', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('S04-01: Root ops:* scripts + fiberops-ops doctor/help + isolated 30-day retention backup pruning', async () => {
    // 1. Verify root package.json scripts point to apps/rust-ops/Cargo.toml
    const rootPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
    ) as { scripts?: Record<string, string> };
    const scripts = rootPkg.scripts ?? {};
    for (const key of ['ops:up', 'ops:backup', 'ops:sync', 'ops:doctor']) {
      assert.ok(
        scripts[key]?.includes('apps/rust-ops/Cargo.toml'),
        `Root script ${key} must invoke apps/rust-ops/Cargo.toml`,
      );
    }

    // 2. Locate compiled fiberops-ops binary and exercise subcommand helps & doctor
    resolveFiberOpsBinary();

    const doctorRes = runFiberOps(['doctor']);
    assert.equal(typeof doctorRes.status, 'number');
    const doctorOut = `${doctorRes.stdout}\n${doctorRes.stderr}`;
    assert.doesNotMatch(doctorOut, /placeholder/i);
    assert.doesNotMatch(doctorOut, /panicked at/i);
    assert.match(doctorOut, /os|platform|docker|ollama|cargo|backup/i);

    const upHelp = runFiberOps(['up', '--help']);
    assert.equal(upHelp.status, 0);
    assert.doesNotMatch(upHelp.stdout, /placeholder/i);
    assert.match(upHelp.stdout, /--with-docker-ollama/);
    assert.match(upHelp.stdout, /keep[-_ ]awake/i);

    const syncHelp = runFiberOps(['sync-web', '--help']);
    assert.equal(syncHelp.status, 0);
    assert.doesNotMatch(syncHelp.stdout, /placeholder/i);
    assert.match(syncHelp.stdout, /sync-web|fiberops-web|standalone|next/i);

    const backupHelp = runFiberOps(['backup', '--help']);
    assert.equal(backupHelp.status, 0);
    assert.doesNotMatch(backupHelp.stdout, /placeholder/i);
    assert.match(backupHelp.stdout, /--encrypt/);
    assert.match(backupHelp.stdout, /--retention-days/);

    // 3. Isolated retention pruning inside temp dir (never touching host ./backups or /Volumes/FiberOpsBackup)
    await withTempDir('fiberops-s04-ret-', async (tempDir) => {
      const backupDir = path.join(tempDir, 'backups');
      const fakeSsdDir = path.join(tempDir, 'no-ssd');
      const subdirs = ['postgres', 'minio', 'logs'] as const;
      for (const sub of subdirs) {
        fs.mkdirSync(path.join(backupDir, sub), { recursive: true });
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const oldTime = nowSec - 45 * 24 * 3600; // 45 days ago
      const freshTime = nowSec - 3 * 24 * 3600; // 3 days ago

      const oldFiles = [
        path.join(backupDir, 'postgres', 'fiberops_old.sql.gz'),
        path.join(backupDir, 'minio', 'proofs_old.tar.gz'),
        path.join(backupDir, 'logs', 'backup_old.log'),
      ];
      const freshFiles = [
        path.join(backupDir, 'postgres', 'fiberops_fresh.sql.gz'),
        path.join(backupDir, 'minio', 'proofs_fresh.tar.gz'),
        path.join(backupDir, 'logs', 'backup_fresh.log'),
      ];

      for (const f of oldFiles) {
        fs.writeFileSync(f, 'expired-backup-artifact', 'utf8');
        fs.utimesSync(f, oldTime, oldTime);
      }
      for (const f of freshFiles) {
        fs.writeFileSync(f, 'fresh-backup-artifact', 'utf8');
        fs.utimesSync(f, freshTime, freshTime);
      }

      const res = runFiberOps(['backup', '--retention-days', '30'], {
        cwd: repoRoot,
        env: createMockDockerEnv(tempDir, {
          BACKUP_DIR: backupDir,
          EXTERNAL_SSD_PATH: fakeSsdDir,
          DB_CONTAINER: 'fiberops-postgres',
          MINIO_CONTAINER: 'fiberops-minio',
        }),
        timeoutMs: 25_000,
      });

      assert.equal(
        res.status,
        0,
        `fiberops-ops backup --retention-days 30 failed (exit ${res.status}):\n${res.stdout}\n${res.stderr}`,
      );

      for (const oldFile of oldFiles) {
        assert.equal(
          fs.existsSync(oldFile),
          false,
          `Expired backup file (>30 days) must be pruned: ${oldFile}`,
        );
      }
      for (const freshFile of freshFiles) {
        assert.equal(
          fs.existsSync(freshFile),
          true,
          `Recent backup file (<30 days) must be preserved: ${freshFile}`,
        );
      }
    });
  });
});
