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

interface CargoMetadataPackage {
  name: string;
  manifest_path: string;
}

interface CargoMetadataOutput {
  packages?: CargoMetadataPackage[];
  workspace_members?: string[];
}

interface RootPackageJson {
  scripts?: Record<string, string>;
  packageManager?: string;
}

interface TurboJson {
  tasks?: {
    build?: {
      dependsOn?: string[];
      outputs?: string[];
    };
    typecheck?: {
      dependsOn?: string[];
    };
    lint?: {
      dependsOn?: string[];
    };
    dev?: {
      cache?: boolean;
      persistent?: boolean;
    };
  };
}

const FORBIDDEN_C_SYS_CRATES = [
  'openssl-sys',
  'libvips',
  'cmake',
  'pkg-config',
  'libz-sys',
  'ring',
  'sqlite3-sys',
];

function parseCargoLockPackages(lockContent: string): Array<Record<string, string | string[]>> {
  const blocks = lockContent.split(/^\[\[package\]\]\r?\n/m).slice(1);
  return blocks.map((block) => {
    const record: Record<string, string | string[]> = {};
    const lines = block.split(/\r?\n/);
    let inArrayKey: string | null = null;
    const arrayItems: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;

      if (inArrayKey) {
        if (line === ']') {
          record[inArrayKey] = [...arrayItems];
          inArrayKey = null;
          arrayItems.length = 0;
        } else {
          const itemMatch = line.match(/^"([^"]+)"/);
          if (itemMatch) arrayItems.push(itemMatch[1]!);
        }
        continue;
      }

      const kvMatch = line.match(/^([a-zA-Z0-9_-]+)\s*=\s*(.+)$/);
      if (!kvMatch) continue;
      const [, key, rawVal] = kvMatch;
      if (rawVal === '[') {
        inArrayKey = key!;
        arrayItems.length = 0;
      } else if (rawVal!.startsWith('"') && rawVal!.endsWith('"')) {
        record[key!] = rawVal!.slice(1, -1);
      } else {
        record[key!] = rawVal!;
      }
    }
    return record;
  });
}

describe('Tier 2 — F1 & F2: Root Cargo Workspace, Turborepo & pnpm Boundary Cases', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  // ── F1: Root Cargo Workspace Boundaries ─────────────────────────────────────

  it('F1-B1: Cargo.lock excludes C/C++ native toolchain crates and scopes cc strictly to iana-time-zone-haiku', () => {
    const lockPath = path.join(repoRoot, 'Cargo.lock');
    assert.ok(fs.existsSync(lockPath), 'Cargo.lock must exist');
    const packages = parseCargoLockPackages(fs.readFileSync(lockPath, 'utf8'));
    assert.ok(packages.length > 0, 'Cargo.lock must list resolved packages');

    const names = new Set(packages.map((p) => String(p.name ?? '')));
    for (const forbidden of FORBIDDEN_C_SYS_CRATES) {
      assert.equal(
        names.has(forbidden),
        false,
        `Cargo.lock must not pull C/system crate ${forbidden}`,
      );
    }

    if (names.has('cc')) {
      const ccDependents = packages.filter(
        (p) =>
          Array.isArray(p.dependencies) &&
          p.dependencies.some((dep) => dep === 'cc' || dep.startsWith('cc ')),
      );
      assert.ok(ccDependents.length > 0, 'cc entry must have an inspectable dependent');
      for (const dep of ccDependents) {
        assert.equal(
          dep.name,
          'iana-time-zone-haiku',
          `Only Haiku-specific iana-time-zone-haiku may reference cc, found ${String(dep.name)}`,
        );
      }
    }
  });

  it('F1-B2: Cargo.lock uses v4 format with valid 64-hex checksums on registry crates and no source on workspace crates', () => {
    const lockPath = path.join(repoRoot, 'Cargo.lock');
    const lockContent = fs.readFileSync(lockPath, 'utf8');
    assert.match(lockContent, /^version\s*=\s*(3|4)\r?$/m);

    const packages = parseCargoLockPackages(lockContent);
    const workspaceCrates = new Set(['rust-core', 'rust-ops']);
    for (const pkg of packages) {
      const name = String(pkg.name ?? '');
      assert.ok(name.length > 0, 'Every [[package]] must have a name');
      if (workspaceCrates.has(name)) {
        assert.equal(pkg.source, undefined, `Workspace crate ${name} must not have a registry source`);
      } else {
        assert.equal(
          typeof pkg.source,
          'string',
          `External crate ${name} must record a source`,
        );
        assert.match(
          String(pkg.checksum ?? ''),
          /^[a-f0-9]{64}$/,
          `External crate ${name} must have a valid 64-hex checksum`,
        );
      }
    }
  });

  it('F1-B3: cargo metadata filtered for Windows and Linux x64 targets excludes C-sys crates and Haiku cc', () => {
    for (const targetTriple of ['x86_64-pc-windows-msvc', 'x86_64-unknown-linux-gnu']) {
      const res = spawnSync(
        'cargo',
        ['metadata', '--format-version', '1', '--filter-platform', targetTriple],
        { cwd: repoRoot, encoding: 'utf8', timeout: 30_000 },
      );
      assert.equal(
        res.status,
        0,
        `cargo metadata --filter-platform ${targetTriple} failed: ${res.stderr}`,
      );
      const parsed = JSON.parse(res.stdout) as CargoMetadataOutput;
      const pkgNames = new Set((parsed.packages ?? []).map((p) => p.name));
      for (const forbidden of [...FORBIDDEN_C_SYS_CRATES, 'iana-time-zone-haiku', 'cc']) {
        assert.equal(
          pkgNames.has(forbidden),
          false,
          `Target ${targetTriple} graph must not include ${forbidden}`,
        );
      }
    }
  });

  it('F1-B4: workspace members exist with normalized manifest paths and default-members does not drop rust-ops', () => {
    const rootCargo = fs.readFileSync(path.join(repoRoot, 'Cargo.toml'), 'utf8');
    assert.equal(
      /default-members\s*=/.test(rootCargo),
      false,
      'Root Cargo.toml should not restrict default-members and silently skip apps/rust-ops',
    );

    const expectedManifests = [
      path.normalize(path.join(repoRoot, 'packages', 'rust-core', 'Cargo.toml')).toLowerCase(),
      path.normalize(path.join(repoRoot, 'apps', 'rust-ops', 'Cargo.toml')).toLowerCase(),
    ];
    for (const manifest of expectedManifests) {
      assert.ok(fs.existsSync(manifest), `Missing workspace manifest: ${manifest}`);
    }

    const res = spawnSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout) as CargoMetadataOutput;
    const actualManifests = (parsed.packages ?? [])
      .map((p) => path.normalize(p.manifest_path).toLowerCase())
      .sort();
    assert.deepEqual(actualManifests, [...expectedManifests].sort());
  });

  it('F1-B5: root Cargo.toml [profile.release] rejects non-optimized or unstripped boundary settings', () => {
    const cargoToml = fs.readFileSync(path.join(repoRoot, 'Cargo.toml'), 'utf8');
    const releaseSectionMatch = cargoToml.match(/\[profile\.release\]([\s\S]*?)(?:\r?\n\[|$)/);
    assert.ok(releaseSectionMatch, 'Root Cargo.toml must contain [profile.release]');
    const releaseBody = releaseSectionMatch[1]!;

    assert.doesNotMatch(releaseBody, /opt-level\s*=\s*0/);
    assert.doesNotMatch(releaseBody, /debug\s*=\s*true/);
    assert.doesNotMatch(releaseBody, /strip\s*=\s*false/);
    assert.doesNotMatch(releaseBody, /lto\s*=\s*(false|"off")/);
  });

  // ── F2: Turborepo & pnpm Config Boundaries ─────────────────────────────────

  it('F2-B1: turbo.json places !.next/cache/** after .next/** and includes binding.js, binding.d.ts, and ^build', () => {
    const turbo = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'turbo.json'), 'utf8'),
    ) as TurboJson;
    const buildTask = turbo.tasks?.build;
    assert.ok(buildTask, 'turbo.json must define tasks.build');
    assert.ok(
      (buildTask.dependsOn ?? []).includes('^build'),
      'tasks.build.dependsOn must include ^build',
    );

    const outputs = buildTask.outputs ?? [];
    const nextIdx = outputs.indexOf('.next/**');
    const cacheNegIdx = outputs.indexOf('!.next/cache/**');
    assert.ok(nextIdx >= 0 && cacheNegIdx > nextIdx, '!.next/cache/** must appear after .next/**');
    assert.ok(outputs.includes('binding.js'), 'turbo.json build outputs must include binding.js');
    assert.ok(outputs.includes('binding.d.ts'), 'turbo.json build outputs must include binding.d.ts');
  });

  it('F2-B2: pnpm-workspace.yaml preserves Prisma/esbuild allowBuilds, valid minio patch file, and security overrides', () => {
    const wsContent = fs.readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8');
    for (const pkg of ['@napi-rs/cli', '@prisma/client', '@prisma/engines', 'esbuild', 'prisma']) {
      const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(
        wsContent,
        new RegExp(`['"]?${escaped}['"]?:\\s*true`),
        `pnpm-workspace.yaml allowBuilds must keep ${pkg}: true`,
      );
    }

    const patchMatch = wsContent.match(/minio@8\.0\.7:\s*([^\r\n]+)/);
    assert.ok(patchMatch, 'pnpm-workspace.yaml must keep patchedDependencies for minio@8.0.7');
    const patchRelPath = patchMatch[1]!.trim().replace(/^['"]|['"]$/g, '');
    assert.ok(
      fs.existsSync(path.join(repoRoot, patchRelPath)),
      `Patch file referenced by pnpm-workspace.yaml must exist: ${patchRelPath}`,
    );

    for (const overridePkg of ['undici', 'fast-xml-parser', 'minimatch', 'stream-json', 'tmp']) {
      assert.ok(
        wsContent.includes(overridePkg),
        `pnpm-workspace.yaml security overrides must preserve ${overridePkg}`,
      );
    }
  });

  it('F2-B3: root package.json ops:* and rust:* scripts avoid OS-locked shell syntax and target apps/rust-ops', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
    ) as RootPackageJson;
    const scripts = pkg.scripts ?? {};
    const forbiddenShellPattern = /\b(?:bash|sh|pwsh|powershell|export)\b|\$\(|&&|;|\.\/scripts\//;

    for (const key of ['ops:up', 'ops:backup', 'ops:sync', 'ops:doctor']) {
      const cmd = scripts[key] ?? '';
      assert.ok(cmd.length > 0, `Script ${key} must be defined`);
      assert.equal(
        forbiddenShellPattern.test(cmd),
        false,
        `Script ${key} must be cross-platform without bash/PowerShell syntax: ${cmd}`,
      );
      assert.match(cmd, /--manifest-path\s+apps\/rust-ops\/Cargo\.toml/);
    }

    for (const key of ['rust:build', 'rust:test']) {
      const cmd = scripts[key] ?? '';
      assert.equal(
        forbiddenShellPattern.test(cmd),
        false,
        `Script ${key} must avoid shell-specific syntax: ${cmd}`,
      );
    }
  });

  it('F2-B4: root package.json preserves existing regression, lint, build, and Prisma scripts', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
    ) as RootPackageJson;
    const scripts = pkg.scripts ?? {};
    for (const required of [
      'build',
      'lint',
      'typecheck',
      'test:security',
      'test:e2e',
      'test:e2e:tier1',
      'db:generate',
    ]) {
      assert.ok(
        typeof scripts[required] === 'string' && scripts[required]!.trim().length > 0,
        `Existing monorepo script "${required}" must not be dropped`,
      );
    }
    assert.match(String(pkg.packageManager ?? ''), /^pnpm@12\./);
  });

  it('F2-B5: turbo.json preserves typecheck, lint, and non-cached persistent dev task DAG', () => {
    const turbo = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'turbo.json'), 'utf8'),
    ) as TurboJson;
    assert.ok(
      (turbo.tasks?.typecheck?.dependsOn ?? []).includes('^typecheck'),
      'turbo.json typecheck must depend on ^typecheck',
    );
    assert.ok(
      (turbo.tasks?.lint?.dependsOn ?? []).includes('^lint'),
      'turbo.json lint must depend on ^lint',
    );
    assert.equal(turbo.tasks?.dev?.cache, false, 'turbo.json dev task must set cache: false');
    assert.equal(turbo.tasks?.dev?.persistent, true, 'turbo.json dev task must set persistent: true');
  });
});
