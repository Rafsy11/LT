import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  resolveFiberOpsBinary,
  restoreTestEnv,
  runFiberOps,
} from '../helpers/rust-e2e-harness';

describe('Tier 1 — F10: Unified Cross-Platform Ops CLI (fiberops-ops)', () => {
  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F10-01: fiberops-ops --help exits 0 and documents up, backup, sync-web, and doctor subcommands', () => {
    resolveFiberOpsBinary();
    const res = runFiberOps(['--help']);
    assert.equal(res.status, 0, `Expected exit 0 from --help, got ${res.status}: ${res.stderr}`);
    assert.doesNotMatch(res.stdout, /placeholder/i);
    for (const cmd of ['up', 'backup', 'sync-web', 'doctor']) {
      assert.ok(
        res.stdout.includes(cmd),
        `fiberops-ops --help output must document subcommand "${cmd}". Got:\n${res.stdout}`,
      );
    }
  });

  it('F10-02: fiberops-ops --version exits 0 and outputs semantic version metadata', () => {
    const res = runFiberOps(['--version']);
    assert.equal(res.status, 0, `Expected exit 0 from --version, got ${res.status}: ${res.stderr}`);
    assert.doesNotMatch(res.stdout, /placeholder/i);
    assert.match(res.stdout, /\d+\.\d+\.\d+/);
  });

  it('F10-03: fiberops-ops up --help documents --with-docker-ollama and keep-awake support', () => {
    const res = runFiberOps(['up', '--help']);
    assert.equal(res.status, 0, `Expected exit 0 from up --help, got ${res.status}: ${res.stderr}`);
    assert.doesNotMatch(res.stdout, /placeholder/i);
    assert.match(res.stdout, /--with-docker-ollama/);
    assert.match(res.stdout, /keep[-_ ]awake/i);
  });

  it('F10-04: fiberops-ops backup --help documents --encrypt and --retention-days flags', () => {
    const res = runFiberOps(['backup', '--help']);
    assert.equal(res.status, 0, `Expected exit 0 from backup --help, got ${res.status}: ${res.stderr}`);
    assert.doesNotMatch(res.stdout, /placeholder/i);
    assert.match(res.stdout, /--encrypt/);
    assert.match(res.stdout, /--retention-days/);
  });

  it('F10-05: fiberops-ops sync-web --help documents web build and container sync workflow', () => {
    const res = runFiberOps(['sync-web', '--help']);
    assert.equal(res.status, 0, `Expected exit 0 from sync-web --help, got ${res.status}: ${res.stderr}`);
    assert.doesNotMatch(res.stdout, /placeholder/i);
    assert.match(res.stdout, /sync-web|fiberops-web|standalone|next/i);
  });

  it('F10-06: fiberops-ops doctor runs environment diagnostics without placeholder or panic', () => {
    const res = runFiberOps(['doctor']);
    assert.equal(
      typeof res.status,
      'number',
      `Expected numeric exit status from doctor, got ${String(res.status)}`,
    );
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.doesNotMatch(combined, /placeholder/i);
    assert.doesNotMatch(combined, /panicked at/i);
    assert.match(combined, /os|platform|docker|ollama|cargo|backup/i);
  });
});
