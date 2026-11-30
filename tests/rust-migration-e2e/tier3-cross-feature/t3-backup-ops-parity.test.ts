import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { decryptFopsenc1Reference } from '../helpers/fixture-builders';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  resolveFiberOpsBinary,
  resolveRepoRoot,
  restoreTestEnv,
  runFiberOps,
  TEST_BACKUP_ENCRYPTION_KEY,
  TEST_HMAC_ACTION_SECRET,
  withTempDir,
} from '../helpers/rust-e2e-harness';

function findFilesRecursive(rootDir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...findFilesRecursive(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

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

describe('Tier 3 — Cross-Feature Backup & Ops CLI Parity (F8, F9, F10)', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('T3-16 (F8<->F10): fiberops-ops backup --encrypt produces FOPSENC1 payload decryptable by both @repo/rust-core and Node crypto', async () => {
    const rustCore = requireRustCore();
    resolveFiberOpsBinary();

    await withTempDir('fiberops-t3-backup-', async (tempDir) => {
      const backupDir = path.join(tempDir, 'backups');
      const fakeSsdDir = path.join(tempDir, 'nonexistent-ssd');
      fs.mkdirSync(backupDir, { recursive: true });

      const res = runFiberOps(['backup', '--encrypt', '--retention-days', '30'], {
        cwd: repoRoot,
        env: createMockDockerEnv(tempDir, {
          BACKUP_DIR: backupDir,
          EXTERNAL_SSD_PATH: fakeSsdDir,
          BACKUP_ENCRYPTION_KEY: TEST_BACKUP_ENCRYPTION_KEY,
          HMAC_ACTION_SECRET: TEST_HMAC_ACTION_SECRET,
          DB_CONTAINER: 'fiberops-postgres',
          MINIO_CONTAINER: 'fiberops-minio',
        }),
        timeoutMs: 25_000,
      });

      assert.equal(
        res.status,
        0,
        `fiberops-ops backup --encrypt failed (exit ${res.status}):\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
      );
      assert.doesNotMatch(res.stdout, /placeholder/i);

      const generatedFiles = findFilesRecursive(backupDir);
      const encFiles = generatedFiles.filter((f) => {
        if (f.endsWith('.enc')) return true;
        const buf = fs.readFileSync(f);
        return buf.length >= 36 && buf.subarray(0, 8).toString('ascii') === 'FOPSENC1';
      });
      assert.ok(
        encFiles.length >= 1,
        `Expected at least one FOPSENC1 encrypted backup artifact in ${backupDir}, found: ${generatedFiles.join(', ')}`,
      );

      for (const encPath of encFiles) {
        const cipherBuf = fs.readFileSync(encPath);
        assert.equal(cipherBuf.subarray(0, 8).toString('ascii'), 'FOPSENC1');
        assert.ok(cipherBuf.length >= 36, 'Encrypted FOPSENC1 artifact must include header+IV+tag');

        const decryptedByRust = await rustCore.decryptBackupFopsenc1(cipherBuf, {
          explicitKey: TEST_BACKUP_ENCRYPTION_KEY,
        });
        const decryptedByNode = decryptFopsenc1Reference(cipherBuf, {
          explicitKey: TEST_BACKUP_ENCRYPTION_KEY,
        });
        assert.deepEqual(
          decryptedByRust,
          decryptedByNode,
          `Rust and Node reference decryption must match identically for ${path.basename(encPath)}`,
        );
        assert.ok(decryptedByRust.length > 0, 'Decrypted CLI backup payload must be non-empty');
      }
    });
  });

  it('T3-17 (F9<->F10): @repo/web env/SystemService key material contract aligns with fiberops-ops backup --encrypt and compose env', () => {
    resolveFiberOpsBinary();
    const helpRes = runFiberOps(['backup', '--help']);
    assert.equal(helpRes.status, 0, `fiberops-ops backup --help failed: ${helpRes.stderr}`);
    assert.doesNotMatch(helpRes.stdout, /placeholder/i);
    assert.match(helpRes.stdout, /--encrypt/);
    assert.match(helpRes.stdout, /--retention-days/);

    const envPath = path.join(repoRoot, 'apps', 'web', 'src', 'env.ts');
    const systemServicePath = path.join(repoRoot, 'apps', 'web', 'src', 'server', 'services', 'system.service.ts');
    const composePath = path.join(repoRoot, 'docker', 'docker-compose.yml');

    const envText = fs.readFileSync(envPath, 'utf8');
    const systemServiceText = fs.readFileSync(systemServicePath, 'utf8');
    const composeText = fs.readFileSync(composePath, 'utf8');

    assert.match(envText, /BACKUP_ENCRYPTION_KEY/);
    assert.match(envText, /HMAC_ACTION_SECRET/);
    assert.ok(
      systemServiceText.includes('@repo/rust-core'),
      'apps/web/src/server/services/system.service.ts must wire @repo/rust-core (M2)',
    );
    assert.match(
      composeText,
      /BACKUP_ENCRYPTION_KEY/,
      'docker/docker-compose.yml must pass BACKUP_ENCRYPTION_KEY for web/ops backup parity (M4)',
    );
  });
});
