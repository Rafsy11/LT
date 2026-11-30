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
  webRequire,
  withTempDir,
} from '../helpers/rust-e2e-harness';

interface RustCorePackageJson {
  napi?: {
    targets?: string[];
  };
  scripts?: Record<string, string>;
}

const EXPECTED_SIX_TARGETS = [
  'aarch64-apple-darwin',
  'aarch64-pc-windows-msvc',
  'aarch64-unknown-linux-gnu',
  'x86_64-apple-darwin',
  'x86_64-pc-windows-msvc',
  'x86_64-unknown-linux-gnu',
];

function findEslintConfigsRecursive(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'target') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      findEslintConfigsRecursive(full, out);
    } else if (entry.name.startsWith('.eslintrc')) {
      out.push(full);
    }
  }
  return out;
}

describe('Tier 2 — F3: @repo/rust-core Packaging, Type Parity & Fallback Bounds', () => {
  const repoRoot = resolveRepoRoot();
  const rustCoreDir = path.join(repoRoot, 'packages', 'rust-core');

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F3-B1: packages/rust-core/package.json napi.targets matches the exact 6-target set without extra musl/android triples', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(rustCoreDir, 'package.json'), 'utf8'),
    ) as RustCorePackageJson;
    const actualSorted = [...(pkg.napi?.targets ?? [])].sort();
    assert.deepEqual(actualSorted, EXPECTED_SIX_TARGETS);
  });

  it('F3-B2: index.js runtime exports match index.d.ts declarations 1:1 and package tsconfig typechecks cleanly', () => {
    const mod = webRequire(path.join(rustCoreDir, 'index.js')) as Record<string, unknown>;
    const dts = fs.readFileSync(path.join(rustCoreDir, 'index.d.ts'), 'utf8');

    const exportedFunctions = Object.entries(mod)
      .filter(([, val]) => typeof val === 'function')
      .map(([name]) => name)
      .sort();

    const declaredMatches = [...dts.matchAll(/export function\s+([a-zA-Z0-9_]+)\s*\(/g)].map(
      (m) => m[1]!,
    );
    const declaredFunctions = [...new Set(declaredMatches)].sort();

    assert.equal(exportedFunctions.length, 19, 'index.js must export exactly 19 functions');
    assert.deepEqual(exportedFunctions, declaredFunctions);

    const tscBin = path.join(repoRoot, 'apps', 'web', 'node_modules', 'typescript', 'bin', 'tsc');
    const tscRes = spawnSync(
      process.execPath,
      [tscBin, '--noEmit', '-p', path.join(rustCoreDir, 'tsconfig.json')],
      { cwd: repoRoot, encoding: 'utf8', timeout: 30_000 },
    );
    assert.equal(
      tscRes.status,
      0,
      `packages/rust-core tsc --noEmit failed:\n${tscRes.stdout}\n${tscRes.stderr}`,
    );
  });

  it('F3-B3: isolated missing .node binary imports safely and throws actionable build guidance on call', async () => {
    const indexSrc = path.join(rustCoreDir, 'index.js');
    await withTempDir('rust-core-missing-bin-', (dir) => {
      const isolatedIndex = path.join(dir, 'index.js');
      fs.copyFileSync(indexSrc, isolatedIndex);

      const script = [
        'const assert = require("node:assert/strict");',
        'const mod = require("./index.js");',
        'assert.equal(mod.isNativeBindingAvailable(), false);',
        'const st = mod.getNativeBindingStatus();',
        'assert.equal(st.available, false);',
        'assert.match(String(st.reason), /pnpm --filter @repo\\/rust-core build/);',
        'assert.throws(() => mod.calculateHaversineDistance(0, 0, 0, 0), /pnpm --filter @repo\\/rust-core build/);',
      ].join('\n');

      const res = spawnSync(process.execPath, ['-e', script], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 15_000,
      });
      assert.equal(
        res.status,
        0,
        `Isolated missing-binary check failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
      );
    });
  });

  it('F3-B4: isolated corrupt .node and throwing binding.js fallback safely without crashing at import time', async () => {
    const indexSrc = path.join(rustCoreDir, 'index.js');
    const platformFilename =
      process.platform === 'win32'
        ? process.arch === 'arm64'
          ? 'rust-core.win32-arm64-msvc.node'
          : 'rust-core.win32-x64-msvc.node'
        : process.platform === 'darwin'
          ? process.arch === 'arm64'
            ? 'rust-core.darwin-arm64.node'
            : 'rust-core.darwin-x64.node'
          : process.arch === 'arm64'
            ? 'rust-core.linux-arm64-gnu.node'
            : 'rust-core.linux-x64-gnu.node';

    await withTempDir('rust-core-corrupt-bin-', (dir) => {
      fs.copyFileSync(indexSrc, path.join(dir, 'index.js'));
      fs.writeFileSync(
        path.join(dir, 'binding.js'),
        'throw new Error("Simulated corrupt native binding load");\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(dir, platformFilename),
        Buffer.from('not-a-valid-pe-elf-macho-binary'),
      );

      const script = [
        'const assert = require("node:assert/strict");',
        'const mod = require("./index.js");',
        'assert.equal(mod.isNativeBindingAvailable(), false);',
        'assert.throws(() => mod.validateXlsxZipBuffer(Buffer.alloc(0)), /pnpm --filter @repo\\/rust-core build/);',
        '(async () => {',
        '  await assert.rejects(() => mod.bcryptHash("pw", 10), /pnpm --filter @repo\\/rust-core build/);',
        '})().catch((err) => { console.error(err); process.exit(1); });',
      ].join('\n');

      const res = spawnSync(process.execPath, ['-e', script], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 15_000,
      });
      assert.equal(
        res.status,
        0,
        `Isolated corrupt-binary check failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
      );
    });
  });

  it('F3-B5: packages/rust-core Cargo.toml enforces default-features=false pure-Rust flags and zero nested .eslintrc*', () => {
    const cargoToml = fs.readFileSync(path.join(rustCoreDir, 'Cargo.toml'), 'utf8');
    for (const crateName of ['flate2', 'calamine', 'rust_xlsxwriter', 'imagesize']) {
      assert.match(
        cargoToml,
        new RegExp(`${crateName}\\s*=\\s*\\{[^}]*default-features\\s*=\\s*false`),
        `${crateName} must disable default-features to keep pure-Rust minimal build`,
      );
    }
    for (const forbidden of ['openssl-sys', 'libvips', 'cmake', 'pkg-config', 'libz-sys', 'ring', 'sqlite3-sys']) {
      assert.equal(cargoToml.includes(forbidden), false, `Forbidden C crate ${forbidden} found`);
    }

    const nestedEslint = findEslintConfigsRecursive(rustCoreDir);
    assert.deepEqual(nestedEslint, [], `Unexpected .eslintrc* files: ${nestedEslint.join(', ')}`);

    const pkg = JSON.parse(
      fs.readFileSync(path.join(rustCoreDir, 'package.json'), 'utf8'),
    ) as RustCorePackageJson;
    assert.doesNotMatch(String(pkg.scripts?.lint ?? ''), /eslint/i);
  });
});
