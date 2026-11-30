import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  resolveRepoRoot,
  restoreTestEnv,
} from '../helpers/rust-e2e-harness';

interface RootPackageJson {
  scripts?: Record<string, string>;
  packageManager?: string;
}

interface TurboJson {
  tasks?: {
    build?: {
      outputs?: string[];
    };
  };
}

describe('Tier 1 — F1 & F2: Root Cargo Workspace, Turborepo & pnpm Monorepo Integration', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  // ── F1: Root Cargo Workspace ────────────────────────────────────────────────

  it('F1-01: root Cargo.toml defines workspace resolver 2 with packages/rust-core and apps/rust-ops', () => {
    const cargoTomlPath = path.join(repoRoot, 'Cargo.toml');
    assert.ok(fs.existsSync(cargoTomlPath), 'Root Cargo.toml must exist');
    const content = fs.readFileSync(cargoTomlPath, 'utf8');
    assert.match(content, /\[workspace\]/);
    assert.match(content, /resolver\s*=\s*"2"/);
    assert.match(content, /"packages\/rust-core"/);
    assert.match(content, /"apps\/rust-ops"/);
  });

  it('F1-02: root Cargo.toml configures optimized release profile (lto, codegen-units=1, strip, opt-level=3)', () => {
    const cargoTomlPath = path.join(repoRoot, 'Cargo.toml');
    assert.ok(fs.existsSync(cargoTomlPath), 'Root Cargo.toml must exist');
    const content = fs.readFileSync(cargoTomlPath, 'utf8');
    assert.match(content, /\[profile\.release\]/);
    assert.match(content, /lto\s*=\s*"(thin|fat|true)"/);
    assert.match(content, /codegen-units\s*=\s*1/);
    assert.match(content, /strip\s*=\s*(true|"symbols")/);
    assert.match(content, /opt-level\s*=\s*3/);
  });

  it('F1-03: root Cargo.lock exists and records workspace crates rust-core and rust-ops', () => {
    const cargoLockPath = path.join(repoRoot, 'Cargo.lock');
    assert.ok(fs.existsSync(cargoLockPath), 'Root Cargo.lock must exist');
    const content = fs.readFileSync(cargoLockPath, 'utf8');
    assert.match(content, /name\s*=\s*"rust-core"/);
    assert.match(content, /name\s*=\s*"rust-ops"/);
  });

  it('F1-04: apps/rust-ops/Cargo.toml exists and declares fiberops-ops binary target', () => {
    const opsCargoPath = path.join(repoRoot, 'apps', 'rust-ops', 'Cargo.toml');
    assert.ok(fs.existsSync(opsCargoPath), 'apps/rust-ops/Cargo.toml must exist');
    const content = fs.readFileSync(opsCargoPath, 'utf8');
    assert.match(content, /name\s*=\s*"rust-ops"/);
    assert.match(content, /name\s*=\s*"fiberops-ops"/);
  });

  it('F1-05: cargo metadata resolves both workspace members without errors', () => {
    const res = spawnSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(
      res.status,
      0,
      `cargo metadata failed (exit=${res.status}): ${res.stderr}`,
    );
    const parsed = JSON.parse(res.stdout) as {
      packages?: Array<{ name: string; manifest_path: string }>;
      workspace_members?: string[];
    };
    const pkgNames = new Set((parsed.packages ?? []).map((p) => p.name));
    assert.ok(pkgNames.has('rust-core'), 'Workspace metadata must include rust-core');
    assert.ok(pkgNames.has('rust-ops'), 'Workspace metadata must include rust-ops');
    assert.equal(parsed.workspace_members?.length, 2);
  });

  // ── F2: Turborepo & pnpm Config ────────────────────────────────────────────

  it('F2-01: turbo.json build task outputs include .next/**, dist/**, *.node, and index.d.ts', () => {
    const turboPath = path.join(repoRoot, 'turbo.json');
    assert.ok(fs.existsSync(turboPath), 'turbo.json must exist');
    const turbo = JSON.parse(fs.readFileSync(turboPath, 'utf8')) as TurboJson;
    const outputs = turbo.tasks?.build?.outputs ?? [];
    assert.ok(outputs.includes('.next/**'), 'turbo.json must keep .next/** output');
    assert.ok(outputs.includes('!.next/cache/**'), 'turbo.json must exclude .next/cache/**');
    assert.ok(outputs.includes('dist/**'), 'turbo.json must include dist/**');
    assert.ok(outputs.includes('*.node'), 'turbo.json must include *.node native addons');
    assert.ok(outputs.includes('index.d.ts'), 'turbo.json must include index.d.ts');
  });

  it('F2-02: pnpm-workspace.yaml includes apps/*, packages/*, and allowBuilds for @napi-rs/cli', () => {
    const wsPath = path.join(repoRoot, 'pnpm-workspace.yaml');
    assert.ok(fs.existsSync(wsPath), 'pnpm-workspace.yaml must exist');
    const content = fs.readFileSync(wsPath, 'utf8');
    assert.match(content, /['"]apps\/\*['"]/);
    assert.match(content, /['"]packages\/\*['"]/);
    assert.match(content, /allowBuilds:/);
    assert.match(content, /['"]@napi-rs\/cli['"]:\s*true/);
  });

  it('F2-03: pnpm-workspace.yaml preserves security overrides and minio patch', () => {
    const wsPath = path.join(repoRoot, 'pnpm-workspace.yaml');
    const content = fs.readFileSync(wsPath, 'utf8');
    assert.match(content, /overrides:/);
    assert.match(content, /undici:/);
    assert.match(content, /fast-xml-parser:/);
    assert.match(content, /patchedDependencies:/);
    assert.match(content, /minio@8\.0\.7/);
  });

  it('F2-04: root package.json exposes cross-platform ops:* and rust:* scripts', () => {
    const pkgPath = path.join(repoRoot, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as RootPackageJson;
    const scripts = pkg.scripts ?? {};
    for (const name of ['ops:up', 'ops:backup', 'ops:sync', 'ops:doctor', 'rust:build', 'rust:test']) {
      assert.ok(
        typeof scripts[name] === 'string' && scripts[name].trim().length > 0,
        `Root package.json must define script "${name}"`,
      );
    }
    assert.match(scripts['rust:build']!, /@repo\/rust-core/);
    assert.match(scripts['rust:test']!, /cargo test --workspace/);
  });

  it('F2-05: pnpm-lock.yaml registers packages/rust-core as a workspace importer', () => {
    const lockPath = path.join(repoRoot, 'pnpm-lock.yaml');
    assert.ok(fs.existsSync(lockPath), 'pnpm-lock.yaml must exist');
    const content = fs.readFileSync(lockPath, 'utf8');
    assert.match(content, /^\s{2}packages\/rust-core:/m);
  });
});
