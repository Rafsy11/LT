import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  resolveRepoRoot,
  restoreTestEnv,
  type RustCoreBindings,
  webRequire,
} from '../helpers/rust-e2e-harness';

interface RustCorePackageJson {
  name?: string;
  main?: string;
  types?: string;
  napi?: {
    binaryName?: string;
    targets?: string[];
  };
  scripts?: Record<string, string>;
}

describe('Tier 1 — F3: @repo/rust-core Crate & N-API Cross-Platform Packaging', () => {
  const repoRoot = resolveRepoRoot();
  const rustCoreDir = path.join(repoRoot, 'packages', 'rust-core');

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F3-01: packages/rust-core/package.json declares @repo/rust-core and all 6 N-API targets', () => {
    const pkgPath = path.join(rustCoreDir, 'package.json');
    assert.ok(fs.existsSync(pkgPath), 'packages/rust-core/package.json must exist');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as RustCorePackageJson;
    assert.equal(pkg.name, '@repo/rust-core');
    assert.equal(pkg.main, './index.js');
    assert.equal(pkg.types, './index.d.ts');
    assert.equal(pkg.napi?.binaryName, 'rust-core');

    const targets = new Set(pkg.napi?.targets ?? []);
    const expectedTargets = [
      'x86_64-pc-windows-msvc',
      'aarch64-pc-windows-msvc',
      'aarch64-apple-darwin',
      'x86_64-apple-darwin',
      'x86_64-unknown-linux-gnu',
      'aarch64-unknown-linux-gnu',
    ];
    for (const target of expectedTargets) {
      assert.ok(targets.has(target), `Missing N-API target triple: ${target}`);
    }
  });

  it('F3-02: packages/rust-core/Cargo.toml uses 100% pure-Rust dependencies without C/C++ sys crates', () => {
    const cargoPath = path.join(rustCoreDir, 'Cargo.toml');
    assert.ok(fs.existsSync(cargoPath), 'packages/rust-core/Cargo.toml must exist');
    const toml = fs.readFileSync(cargoPath, 'utf8');

    assert.match(toml, /crate-type\s*=\s*\["cdylib",\s*"rlib"\]/);
    for (const crateName of [
      'napi',
      'napi-derive',
      'flate2',
      'calamine',
      'rust_xlsxwriter',
      'imagesize',
      'aho-corasick',
      'bcrypt',
      'aes-gcm',
      'hkdf',
      'sha2',
    ]) {
      assert.ok(toml.includes(crateName), `Cargo.toml must depend on pure-Rust crate ${crateName}`);
    }
    assert.match(toml, /flate2\s*=.*rust_backend/);

    for (const forbidden of ['openssl-sys', 'libz-sys', 'ring', 'sqlite3-sys']) {
      assert.ok(
        !toml.includes(forbidden),
        `Cargo.toml must not depend on C/system crate ${forbidden}`,
      );
    }
  });

  it('F3-03: build.rs and index.d.ts declare napi-build setup and all Phase 1 public APIs', () => {
    const buildRsPath = path.join(rustCoreDir, 'build.rs');
    const dtsPath = path.join(rustCoreDir, 'index.d.ts');
    assert.ok(fs.existsSync(buildRsPath), 'packages/rust-core/build.rs must exist');
    assert.ok(fs.existsSync(dtsPath), 'packages/rust-core/index.d.ts must exist');

    const buildRs = fs.readFileSync(buildRsPath, 'utf8');
    assert.match(buildRs, /napi_build::setup\(\)/);

    const dts = fs.readFileSync(dtsPath, 'utf8');
    const requiredSymbols = [
      'isNativeBindingAvailable',
      'getNativeBindingStatus',
      'validateXlsxZipBuffer',
      'parseDatekXlsx',
      'parseDatekCsv',
      'sanitizeExportFilenameSegment',
      'generateOverviewWorkbook',
      'generateOdpInspectionWorkbook',
      'calculateHaversineDistance',
      'hasCommaDecimal',
      'parseCoordinatePair',
      'buildPalembangTopology',
      'detectImageFromMagicBytes',
      'extractImageDimensions',
      'validateImageBuffer',
      'bcryptHash',
      'bcryptVerify',
      'encryptBackupFopsenc1',
      'decryptBackupFopsenc1',
    ];
    for (const sym of requiredSymbols) {
      assert.ok(dts.includes(sym), `index.d.ts must declare ${sym}`);
    }
  });

  it('F3-04: packages/rust-core has zero legacy .eslintrc* files (DEP-04 ESLint v9 compliance)', () => {
    const entries = fs.readdirSync(rustCoreDir);
    const eslintFiles = entries.filter((name) => name.startsWith('.eslintrc'));
    assert.deepEqual(
      eslintFiles,
      [],
      `Legacy .eslintrc* files are forbidden in packages/*: ${eslintFiles.join(', ')}`,
    );
  });

  it('F3-05: JS loader exposes safe binding status inspection without crashing at import time', () => {
    const indexJsPath = path.join(rustCoreDir, 'index.js');
    assert.ok(fs.existsSync(indexJsPath), 'packages/rust-core/index.js must exist');
    const mod = webRequire(indexJsPath) as Partial<RustCoreBindings>;
    assert.equal(typeof mod.isNativeBindingAvailable, 'function');
    assert.equal(typeof mod.getNativeBindingStatus, 'function');

    const status = mod.getNativeBindingStatus!();
    assert.equal(typeof status.available, 'boolean');
    assert.equal(status.platform, process.platform);
    assert.equal(status.arch, process.arch);
    if (!status.available) {
      assert.ok(
        typeof status.reason === 'string' && status.reason.includes('pnpm --filter @repo/rust-core build'),
        'Missing native binary status must provide actionable build instructions',
      );
    }
  });

  it('F3-06: native .node addon loads via requireRustCore() and exports callable bindings', () => {
    const rustCore = requireRustCore();
    assert.equal(rustCore.isNativeBindingAvailable(), true);
    const status = rustCore.getNativeBindingStatus();
    assert.equal(status.available, true);
    assert.equal(status.reason, null);
    assert.equal(typeof rustCore.calculateHaversineDistance, 'function');
    assert.equal(typeof rustCore.validateImageBuffer, 'function');
    assert.equal(typeof rustCore.bcryptHash, 'function');
    assert.equal(typeof rustCore.encryptBackupFopsenc1, 'function');
  });
});
