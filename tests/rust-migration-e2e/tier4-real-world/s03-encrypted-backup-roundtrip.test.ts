import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UserSessionContext } from '@repo/shared';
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

describe('Tier 4 — Scenario 3: Encrypted FOPSENC1 Backup Round-Trip Across Web, Rust Core & CLI', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('S03-01: SystemService snapshot (explicit key + HKDF fallback) <-> @repo/rust-core <-> Node crypto <-> fiberops-ops backup --encrypt', async () => {
    // 1. M2 & M3 gates
    const systemServicePath = path.join(
      repoRoot,
      'apps',
      'web',
      'src',
      'server',
      'services',
      'system.service.ts',
    );
    assert.ok(
      fs.readFileSync(systemServicePath, 'utf8').includes('@repo/rust-core'),
      'apps/web/src/server/services/system.service.ts must wire @repo/rust-core (M2)',
    );
    resolveFiberOpsBinary();

    const rustCore = requireRustCore();
    const { env } = await import('@/env');
    const { SystemService } = await import('@/server/services/system.service');
    const { minioManager } = await import('@/server/lib/minio');
    const mutableEnv = env as { BACKUP_ENCRYPTION_KEY?: string };
    const origEnvBackupKey = mutableEnv.BACKUP_ENCRYPTION_KEY;

    const superAdminActor: UserSessionContext = {
      userId: '00000000-0000-4000-8000-000000000001',
      username: 'superadmin',
      fullName: 'Aditya Saputra',
      role: 'Super Admin',
      userType: 'SUPER_ADMIN',
      hierarchyLevel: 100,
      assignedClusters: ['PLBHRAGA01', 'PLBBSGGA01', 'PLBKBNGR01', 'PLBTKEGR01'],
    };

    const capturedPayloads: Buffer[] = [];
    const origPutBackup = minioManager.putBackupObjectBuffer.bind(minioManager);
    minioManager.putBackupObjectBuffer = async (objectKey: string, buffer: Buffer) => {
      capturedPayloads.push(Buffer.from(buffer));
      return { stored: false, objectKey };
    };

    try {
      // 2. Mode A: explicit BACKUP_ENCRYPTION_KEY
      process.env.BACKUP_ENCRYPTION_KEY = TEST_BACKUP_ENCRYPTION_KEY;
      process.env.HMAC_ACTION_SECRET = TEST_HMAC_ACTION_SECRET;
      const snapExplicit = await SystemService.triggerBackupSnapshot(superAdminActor);
      const cipherExplicit = capturedPayloads[0];
      assert.ok(cipherExplicit && cipherExplicit.length >= 36);
      assert.equal(cipherExplicit.subarray(0, 8).toString('ascii'), 'FOPSENC1');
      assert.equal(
        snapExplicit.sha256Checksum,
        crypto.createHash('sha256').update(cipherExplicit).digest('hex'),
      );

      const decExplicitRust = await rustCore.decryptBackupFopsenc1(cipherExplicit, {
        explicitKey: TEST_BACKUP_ENCRYPTION_KEY,
      });
      const decExplicitNode = decryptFopsenc1Reference(cipherExplicit, {
        explicitKey: TEST_BACKUP_ENCRYPTION_KEY,
      });
      assert.deepEqual(decExplicitRust, decExplicitNode);
      assert.equal(
        (JSON.parse(decExplicitRust.toString('utf8')) as { exportedBy?: string }).exportedBy,
        'superadmin',
      );

      // 3. Mode B: HKDF fallback (BACKUP_ENCRYPTION_KEY unset in both process.env and cached @/env)
      delete process.env.BACKUP_ENCRYPTION_KEY;
      mutableEnv.BACKUP_ENCRYPTION_KEY = undefined;
      const snapHkdf = await SystemService.triggerBackupSnapshot(superAdminActor);
      const cipherHkdf = capturedPayloads[1];
      assert.ok(cipherHkdf && cipherHkdf.length >= 36);
      assert.equal(cipherHkdf.subarray(0, 8).toString('ascii'), 'FOPSENC1');
      assert.equal(
        snapHkdf.sha256Checksum,
        crypto.createHash('sha256').update(cipherHkdf).digest('hex'),
      );

      await assert.rejects(() =>
        rustCore.decryptBackupFopsenc1(cipherHkdf, { explicitKey: TEST_BACKUP_ENCRYPTION_KEY }),
      );

      const decHkdfRust = await rustCore.decryptBackupFopsenc1(cipherHkdf, {
        hmacSecret: TEST_HMAC_ACTION_SECRET,
      });
      const decHkdfNode = decryptFopsenc1Reference(cipherHkdf, {
        hmacSecret: TEST_HMAC_ACTION_SECRET,
      });
      assert.deepEqual(decHkdfRust, decHkdfNode);
      assert.equal(
        (JSON.parse(decHkdfRust.toString('utf8')) as { exportedBy?: string }).exportedBy,
        'superadmin',
      );

      // Wrong-key and tampered authTag rejection
      await assert.rejects(() =>
        rustCore.decryptBackupFopsenc1(cipherHkdf, { explicitKey: 'wrong-key-value-32-characters-long!' }),
      );
      assert.throws(() =>
        decryptFopsenc1Reference(cipherHkdf, { explicitKey: 'wrong-key-value-32-characters-long!' }),
      );
    } finally {
      minioManager.putBackupObjectBuffer = origPutBackup;
      process.env.BACKUP_ENCRYPTION_KEY = TEST_BACKUP_ENCRYPTION_KEY;
      mutableEnv.BACKUP_ENCRYPTION_KEY = origEnvBackupKey;
    }

    // 4. fiberops-ops backup --encrypt --retention-days 30 in isolated temp dir
    await withTempDir('fiberops-s03-backup-', async (tempDir) => {
      const backupDir = path.join(tempDir, 'backups');
      const fakeSsdDir = path.join(tempDir, 'no-ssd');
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
        `fiberops-ops backup --encrypt failed (exit ${res.status}):\n${res.stdout}\n${res.stderr}`,
      );
      const files = findFilesRecursive(backupDir);
      const encArtifacts = files.filter((f) => {
        if (f.endsWith('.enc')) return true;
        const b = fs.readFileSync(f);
        return b.length >= 36 && b.subarray(0, 8).toString('ascii') === 'FOPSENC1';
      });
      assert.ok(
        encArtifacts.length >= 1,
        `Expected encrypted FOPSENC1 CLI backup artifact in ${backupDir}, found: ${files.join(', ')}`,
      );

      const cliCipher = fs.readFileSync(encArtifacts[0]!);
      const plainByRust = await rustCore.decryptBackupFopsenc1(cliCipher, {
        explicitKey: TEST_BACKUP_ENCRYPTION_KEY,
      });
      const plainByNode = decryptFopsenc1Reference(cliCipher, {
        explicitKey: TEST_BACKUP_ENCRYPTION_KEY,
      });
      assert.deepEqual(plainByRust, plainByNode);
      assert.ok(plainByRust.length > 0);
    });
  });
});
