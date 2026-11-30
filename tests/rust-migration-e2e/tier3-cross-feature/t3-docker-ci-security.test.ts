import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  resolveRepoRoot,
  restoreTestEnv,
} from '../helpers/rust-e2e-harness';

interface PackageJsonDeps {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function collectEslintRcFiles(rootDir: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === 'target') {
      continue;
    }
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectEslintRcFiles(full));
    } else if (/^\.eslintrc/i.test(entry.name)) {
      found.push(full);
    }
  }
  return found;
}

describe('Tier 3 — Cross-Feature Docker, CI & Security Invariants (F2, F3, F9, F10, F11, F12)', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('T3-18 (F2<->F9): apps/web wires @repo/rust-core while preserving exceljs (DEP-02) and flat ESLint config (DEP-04)', () => {
    const webPkgPath = path.join(repoRoot, 'apps', 'web', 'package.json');
    const webPkg = JSON.parse(fs.readFileSync(webPkgPath, 'utf8')) as PackageJsonDeps;
    const deps = webPkg.dependencies ?? {};

    assert.equal(
      deps['@repo/rust-core'],
      'workspace:*',
      'apps/web/package.json must depend on "@repo/rust-core": "workspace:*"',
    );
    assert.ok(deps.exceljs, 'apps/web/package.json must preserve exceljs (sec-01 DEP-02)');
    assert.equal(deps.xlsx, undefined, 'Vulnerable xlsx package must remain absent (DEP-02)');

    const eslintConfigPath = path.join(repoRoot, 'apps', 'web', 'eslint.config.mjs');
    assert.ok(fs.existsSync(eslintConfigPath), 'apps/web/eslint.config.mjs flat config must exist');

    const appsDir = path.join(repoRoot, 'apps');
    const packagesDir = path.join(repoRoot, 'packages');
    const legacyRcFiles = [
      ...collectEslintRcFiles(appsDir),
      ...collectEslintRcFiles(packagesDir),
    ];
    assert.deepEqual(
      legacyRcFiles,
      [],
      `Zero .eslintrc* files allowed under apps/* or packages/* (DEP-04), found: ${legacyRcFiles.join(', ')}`,
    );
  });

  it('T3-19 (F3<->F11): apps/web/Dockerfile uses glibc Bookworm matching @repo/rust-core linux-gnu N-API targets', () => {
    const rustCorePkgPath = path.join(repoRoot, 'packages', 'rust-core', 'package.json');
    const rustCorePkg = JSON.parse(fs.readFileSync(rustCorePkgPath, 'utf8')) as {
      napi?: { targets?: string[] };
    };
    const targets = rustCorePkg.napi?.targets ?? [];
    assert.ok(targets.includes('x86_64-unknown-linux-gnu'));
    assert.ok(targets.includes('aarch64-unknown-linux-gnu'));

    const dockerfilePath = path.join(repoRoot, 'apps', 'web', 'Dockerfile');
    const dockerfile = fs.readFileSync(dockerfilePath, 'utf8');
    assert.match(dockerfile, /FROM\s+[^\n]*rust:1-slim-bookworm/i);
    assert.match(dockerfile, /FROM\s+[^\n]*node:22-bookworm-slim/i);
    assert.doesNotMatch(dockerfile, /node:22-alpine/i);

    const dockerignorePath = path.join(repoRoot, '.dockerignore');
    const dockerignore = fs.readFileSync(dockerignorePath, 'utf8');
    assert.match(dockerignore, /(^|\r?\n)target\/?(\r?\n|$)/);
  });

  it('T3-20 (F9<->F11): next.config.ts serverExternalPackages, Prisma binaryTargets, and compose healthcheck align on Bookworm', () => {
    const nextConfigPath = path.join(repoRoot, 'apps', 'web', 'next.config.ts');
    const nextConfigText = fs.readFileSync(nextConfigPath, 'utf8');
    assert.match(
      nextConfigText,
      /serverExternalPackages\s*:\s*\[[^\]]*['"]@repo\/rust-core['"]/,
      'apps/web/next.config.ts must list @repo/rust-core in serverExternalPackages',
    );
    assert.match(nextConfigText, /output\s*:\s*['"]standalone['"]/);

    const schemaPath = path.join(repoRoot, 'packages', 'database', 'prisma', 'schema.prisma');
    const schemaText = fs.readFileSync(schemaPath, 'utf8');
    assert.ok(
      schemaText.includes('debian-openssl-3.0.x'),
      'schema.prisma must include debian-openssl-3.0.x for Bookworm amd64',
    );
    assert.ok(
      schemaText.includes('linux-arm64-openssl-3.0.x'),
      'schema.prisma must include linux-arm64-openssl-3.0.x for Bookworm arm64',
    );

    const composePath = path.join(repoRoot, 'docker', 'docker-compose.yml');
    const composeText = fs.readFileSync(composePath, 'utf8');
    assert.match(composeText, /BACKUP_ENCRYPTION_KEY/);
    assert.match(composeText, /no-new-privileges:true/);
    assert.match(composeText, /- ALL/);

    const nextjsSectionMatch = composeText.match(
      /^  nextjs-web:\r?\n[\s\S]*?(?=\r?\n  [a-z0-9_-]+:\r?\n|\r?\nvolumes:|(?![\s\S]))/im,
    );
    assert.ok(nextjsSectionMatch, 'nextjs-web service section must exist');
    assert.match(nextjsSectionMatch[0], /\/api\/v1\/health/);
    assert.doesNotMatch(
      nextjsSectionMatch[0],
      /test:[^\n]*\bwget\b/,
      'nextjs-web compose healthcheck must not rely on Alpine wget under bookworm-slim',
    );
  });

  it('T3-21 (F10/F11<->F12): .github/workflows/rust-cross-platform.yml covers all N-API targets, fiberops-ops, and cargo test --workspace', () => {
    const workflowPath = path.join(repoRoot, '.github', 'workflows', 'rust-cross-platform.yml');
    assert.ok(
      fs.existsSync(workflowPath),
      'Missing .github/workflows/rust-cross-platform.yml (M4)',
    );

    const workflow = fs.readFileSync(workflowPath, 'utf8');
    const rustCorePkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'packages', 'rust-core', 'package.json'), 'utf8'),
    ) as { napi?: { targets?: string[] } };

    assert.match(workflow, /cargo test --workspace/);
    assert.match(workflow, /rust-ops|fiberops-ops/);
    assert.match(workflow, /\.node/);
    assert.match(workflow, /upload-artifact/i);

    for (const target of [
      'x86_64-pc-windows-msvc',
      'aarch64-apple-darwin',
      'x86_64-apple-darwin',
      'x86_64-unknown-linux-gnu',
      'aarch64-unknown-linux-gnu',
    ]) {
      assert.ok(
        (rustCorePkg.napi?.targets ?? []).includes(target),
        `@repo/rust-core package.json must declare ${target}`,
      );
      assert.ok(
        workflow.includes(target),
        `rust-cross-platform.yml must cover target ${target}`,
      );
    }
  });
});
