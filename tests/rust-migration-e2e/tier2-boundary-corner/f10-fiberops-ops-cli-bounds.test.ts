import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  restoreTestEnv,
  runFiberOps,
  withTempDir,
} from '../helpers/rust-e2e-harness';

function buildIsolatedPathEnv(
  pathDir: string,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.toUpperCase() !== 'PATH' && v !== undefined) {
      env[k] = v;
    }
  }
  env.PATH = pathDir;
  return { ...env, ...extra } as NodeJS.ProcessEnv;
}

describe('Tier 2 — F10: Unified Ops CLI (fiberops-ops) Boundary & Error Cases', () => {
  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F10-B1: unknown subcommand and unknown flag exit non-zero cleanly without panic or placeholder', () => {
    const unknownCmd = runFiberOps(['nonexistent-subcommand-xyz']);
    assert.notEqual(unknownCmd.status, 0, 'Unknown subcommand must exit non-zero');
    const cmdOut = `${unknownCmd.stdout}\n${unknownCmd.stderr}`;
    assert.equal(cmdOut.toLowerCase().includes('placeholder'), false);
    assert.equal(cmdOut.includes('panicked at'), false);
    assert.ok(cmdOut.trim().length > 0, 'Unknown subcommand must emit diagnostic output');

    const unknownFlag = runFiberOps(['backup', '--nonexistent-flag-xyz']);
    assert.notEqual(unknownFlag.status, 0, 'Unknown flag must exit non-zero');
    const flagOut = `${unknownFlag.stdout}\n${unknownFlag.stderr}`;
    assert.equal(flagOut.toLowerCase().includes('placeholder'), false);
    assert.equal(flagOut.includes('panicked at'), false);
  });

  it('F10-B2: backup rejects invalid --retention-days values (abc, -5) and handles isolated temp dir fallback without panic', async () => {
    for (const badDays of ['abc', '-5']) {
      const res = runFiberOps(['backup', '--retention-days', badDays]);
      assert.notEqual(res.status, 0, `--retention-days ${badDays} must fail validation`);
      const combined = `${res.stdout}\n${res.stderr}`;
      assert.equal(combined.toLowerCase().includes('placeholder'), false);
      assert.equal(combined.includes('panicked at'), false);
    }

    await withTempDir('fiberops-backup-bounds-', (dir) => {
      const backupDir = path.join(dir, 'backups');
      fs.mkdirSync(backupDir, { recursive: true });
      const res = runFiberOps(['backup', '--retention-days', '0'], {
        cwd: dir,
        env: {
          ...process.env,
          EXTERNAL_SSD_PATH: path.join(dir, 'nonexistent-ssd-mount'),
          BACKUP_DIR: backupDir,
        },
      });
      const combined = `${res.stdout}\n${res.stderr}`;
      assert.equal(combined.toLowerCase().includes('placeholder'), false);
      assert.equal(combined.includes('panicked at'), false);
    });
  });

  it('F10-B3: backup --encrypt without BACKUP_ENCRYPTION_KEY or HMAC_ACTION_SECRET fails cleanly without panic', async () => {
    await withTempDir('fiberops-backup-nokey-', (dir) => {
      const envCopy = { ...process.env };
      delete envCopy.BACKUP_ENCRYPTION_KEY;
      delete envCopy.HMAC_ACTION_SECRET;
      envCopy.EXTERNAL_SSD_PATH = path.join(dir, 'nonexistent-ssd');
      envCopy.BACKUP_DIR = path.join(dir, 'backups');

      const res = runFiberOps(['backup', '--encrypt'], { cwd: dir, env: envCopy });
      assert.notEqual(res.status, 0, 'backup --encrypt without key material must fail non-zero');
      const combined = `${res.stdout}\n${res.stderr}`;
      assert.equal(combined.toLowerCase().includes('placeholder'), false);
      assert.equal(combined.includes('panicked at'), false);
      assert.ok(combined.trim().length > 0);
    });
  });

  it('F10-B4: doctor handles nonexistent EXTERNAL_SSD_PATH fallback cleanly without panic or placeholder', () => {
    const res = runFiberOps(['doctor'], {
      env: {
        ...process.env,
        EXTERNAL_SSD_PATH: '/definitely/nonexistent/fiberops-external-ssd',
      },
    });
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.equal(combined.toLowerCase().includes('placeholder'), false);
    assert.equal(combined.includes('panicked at'), false);
    assert.match(combined, /backup|path|os|platform|docker|ollama/i);
  });

  it('F10-B5: sync-web and up fail cleanly when docker is missing from PATH, up rejects unknown flags, and backup separates --help from boundary/invalid --retention-days', async () => {
    await withTempDir('fiberops-empty-path-', (emptyDir) => {
      const isolatedEnv = buildIsolatedPathEnv(emptyDir, {
        EXTERNAL_SSD_PATH: path.join(emptyDir, 'nonexistent-ssd'),
        BACKUP_DIR: path.join(emptyDir, 'backups'),
      });
      fs.mkdirSync(isolatedEnv.BACKUP_DIR!, { recursive: true });

      for (const subcmdArgs of [['sync-web'], ['up'], ['up', '--unknown-flag-xyz']]) {
        const res = runFiberOps(subcmdArgs, { cwd: emptyDir, env: isolatedEnv });
        assert.notEqual(
          res.status,
          0,
          `fiberops-ops ${subcmdArgs.join(' ')} must exit non-zero without docker/valid flag`,
        );
        const combined = `${res.stdout}\n${res.stderr}`;
        assert.equal(combined.toLowerCase().includes('placeholder'), false);
        assert.equal(combined.includes('panicked at'), false);
        assert.ok(
          combined.trim().length > 0,
          `fiberops-ops ${subcmdArgs.join(' ')} must emit actionable diagnostic output`,
        );
      }

      const maxDaysRes = runFiberOps(['backup', '--retention-days', '999999'], {
        cwd: emptyDir,
        env: isolatedEnv,
      });
      const maxDaysOut = `${maxDaysRes.stdout}\n${maxDaysRes.stderr}`;
      assert.equal(maxDaysOut.toLowerCase().includes('placeholder'), false);
      assert.equal(maxDaysOut.includes('panicked at'), false);

      const badEmptyDaysRes = runFiberOps(['backup', '--retention-days', ''], {
        cwd: emptyDir,
        env: isolatedEnv,
      });
      assert.notEqual(badEmptyDaysRes.status, 0, '--retention-days "" must fail validation');
      const badEmptyOut = `${badEmptyDaysRes.stdout}\n${badEmptyDaysRes.stderr}`;
      assert.equal(badEmptyOut.toLowerCase().includes('placeholder'), false);
      assert.equal(badEmptyOut.includes('panicked at'), false);

      const backupHelp = runFiberOps(['backup', '--help'], { cwd: emptyDir, env: isolatedEnv });
      assert.equal(backupHelp.status, 0, `backup --help must exit 0: ${backupHelp.stderr}`);
      assert.equal(backupHelp.stdout.toLowerCase().includes('placeholder'), false);
    });
  });
});
