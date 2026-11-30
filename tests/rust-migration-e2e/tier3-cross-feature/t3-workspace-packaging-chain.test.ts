import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  resolveRepoRoot,
  restoreTestEnv,
} from '../helpers/rust-e2e-harness';

interface RootPackageJson {
  scripts?: Record<string, string>;
}

interface TurboConfig {
  tasks?: {
    build?: {
      outputs?: string[];
    };
  };
}

interface RustCorePackageJson {
  name?: string;
  main?: string;
  types?: string;
  napi?: {
    binaryName?: string;
    targets?: string[];
  };
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface CargoMetadataPackage {
  name: string;
  manifest_path: string;
  targets: Array<{
    name: string;
    kind: string[];
  }>;
}

interface CargoMetadataOutput {
  packages: CargoMetadataPackage[];
  workspace_members: string[];
}

describe('Tier 3 — Cross-Feature Workspace & Packaging Chain (F1, F2, F3)', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('T3-01 (F1<->F2): root package.json ops:* & rust:test scripts align with Cargo workspace members', () => {
    const cargoTomlPath = path.join(repoRoot, 'Cargo.toml');
    const rootPkgPath = path.join(repoRoot, 'package.json');
    assert.ok(fs.existsSync(cargoTomlPath), 'Root Cargo.toml must exist');
    assert.ok(fs.existsSync(rootPkgPath), 'Root package.json must exist');

    const rootCargo = fs.readFileSync(cargoTomlPath, 'utf8');
    const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')) as RootPackageJson;
    const scripts = rootPkg.scripts ?? {};

    assert.ok(rootCargo.includes('packages/rust-core'), 'Cargo.toml must include packages/rust-core');
    assert.ok(rootCargo.includes('apps/rust-ops'), 'Cargo.toml must include apps/rust-ops');

    const opsScripts = ['ops:up', 'ops:backup', 'ops:sync', 'ops:doctor'] as const;
    for (const key of opsScripts) {
      const cmd = scripts[key];
      assert.ok(cmd, `Root package.json must define ${key}`);
      assert.ok(
        cmd.includes('apps/rust-ops/Cargo.toml'),
        `Script ${key} must target apps/rust-ops/Cargo.toml`,
      );
    }
    assert.equal(scripts['rust:test'], 'cargo test --workspace');
    assert.match(scripts['rust:build'] ?? '', /@repo\/rust-core/);

    const metaRes = spawnSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.equal(metaRes.status, 0, `cargo metadata failed: ${metaRes.stderr}`);
    const metadata = JSON.parse(metaRes.stdout) as CargoMetadataOutput;
    const pkgNames = new Set(metadata.packages.map((p) => p.name));
    assert.ok(pkgNames.has('rust-core'), 'Cargo workspace metadata must contain rust-core');
    assert.ok(pkgNames.has('rust-ops'), 'Cargo workspace metadata must contain rust-ops');
    assert.ok(
      metadata.workspace_members.length >= 2,
      'Cargo workspace must expose at least 2 workspace members',
    );
  });

  it('T3-02 (F1<->F3): Cargo rust-core crate, Cargo.lock, and @repo/rust-core N-API loader agree on cdylib/binaryName', () => {
    const rustCoreCargoPath = path.join(repoRoot, 'packages', 'rust-core', 'Cargo.toml');
    const rustCorePkgPath = path.join(repoRoot, 'packages', 'rust-core', 'package.json');
    const lockPath = path.join(repoRoot, 'Cargo.lock');

    const cargoText = fs.readFileSync(rustCoreCargoPath, 'utf8');
    const pkgJson = JSON.parse(fs.readFileSync(rustCorePkgPath, 'utf8')) as RustCorePackageJson;
    const lockText = fs.readFileSync(lockPath, 'utf8');

    assert.match(cargoText, /name\s*=\s*"rust-core"/);
    assert.match(cargoText, /crate-type\s*=\s*\[[^\]]*"cdylib"[^\]]*\]/);
    assert.match(lockText, /name\s*=\s*"rust-core"/);
    assert.equal(pkgJson.name, '@repo/rust-core');
    assert.equal(pkgJson.napi?.binaryName, 'rust-core');
    assert.equal(pkgJson.main, './index.js');
    assert.equal(pkgJson.types, './index.d.ts');

    const rustCore = requireRustCore();
    const status = rustCore.getNativeBindingStatus();
    assert.equal(status.available, true);
    assert.equal(status.reason, null);
    assert.equal(rustCore.isNativeBindingAvailable(), true);
  });

  it('T3-03 (F2<->F3): turbo.json build outputs and pnpm-workspace.yaml allowBuilds match @repo/rust-core artifacts', () => {
    const turboPath = path.join(repoRoot, 'turbo.json');
    const pnpmWsPath = path.join(repoRoot, 'pnpm-workspace.yaml');
    const rustCorePkgPath = path.join(repoRoot, 'packages', 'rust-core', 'package.json');

    const turbo = JSON.parse(fs.readFileSync(turboPath, 'utf8')) as TurboConfig;
    const outputs = turbo.tasks?.build?.outputs ?? [];
    const pnpmWs = fs.readFileSync(pnpmWsPath, 'utf8');
    const pkgJson = JSON.parse(fs.readFileSync(rustCorePkgPath, 'utf8')) as RustCorePackageJson;

    for (const expectedOutput of ['dist/**', '*.node', 'binding.js', 'binding.d.ts', 'index.d.ts']) {
      assert.ok(
        outputs.includes(expectedOutput),
        `turbo.json tasks.build.outputs must include "${expectedOutput}"`,
      );
    }

    const buildScript = pkgJson.scripts?.build ?? '';
    assert.ok(buildScript.includes('--js binding.js'), 'rust-core build must emit binding.js');
    assert.ok(buildScript.includes('--dts binding.d.ts'), 'rust-core build must emit binding.d.ts');
    assert.ok(
      Boolean(pkgJson.devDependencies?.['@napi-rs/cli']),
      '@repo/rust-core must declare @napi-rs/cli in devDependencies',
    );
    assert.match(
      pnpmWs,
      /['"]@napi-rs\/cli['"]\s*:\s*true/,
      'pnpm-workspace.yaml allowBuilds must permit @napi-rs/cli native builds',
    );
  });
});
