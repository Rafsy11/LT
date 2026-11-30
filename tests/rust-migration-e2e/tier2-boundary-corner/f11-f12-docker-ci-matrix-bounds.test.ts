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

describe('Tier 2 — F11 & F12: Multi-Arch Docker & Cross-Platform CI Matrix Bounds', () => {
  const repoRoot = resolveRepoRoot();
  const dockerfilePath = path.join(repoRoot, 'apps', 'web', 'Dockerfile');
  const dockerignorePath = path.join(repoRoot, '.dockerignore');
  const composePath = path.join(repoRoot, 'docker', 'docker-compose.yml');
  const workflowPath = path.join(repoRoot, '.github', 'workflows', 'rust-cross-platform.yml');

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  // ── F11: Multi-Arch Docker Boundaries ───────────────────────────────────────

  it('F11-B1: apps/web/Dockerfile pins Bookworm base images (zero :latest/alpine) and drops to non-root USER nextjs', () => {
    const df = fs.readFileSync(dockerfilePath, 'utf8');
    const fromLines = df.match(/^FROM\s+[^\r\n]+/gim) ?? [];
    assert.ok(fromLines.length >= 2, 'Multi-stage Dockerfile must declare >= 2 FROM stages');
    for (const line of fromLines) {
      assert.equal(/:latest\b/i.test(line), false, `Pinned tag required (found :latest): ${line}`);
    }

    assert.match(df, /rust:1-slim-bookworm/);
    assert.match(df, /node:22-bookworm-slim/);
    assert.equal(/\balpine\b|\bapk\s+add\b/i.test(df), false, 'Alpine instructions must be removed');
    assert.match(df, /NODE_ENV=production/);
    assert.match(df, /1001/);
    assert.match(df, /USER\s+nextjs/);
  });

  it('F11-B2: apps/web/Dockerfile builds @repo/rust-core and @repo/database, copies standalone assets, and uses Bookworm-compatible HEALTHCHECK', () => {
    const df = fs.readFileSync(dockerfilePath, 'utf8');
    assert.match(df, /rust-core|napi|cargo/i);
    assert.match(df, /db:generate|prisma\s+generate/i);
    assert.match(df, /\.next\/standalone/);
    assert.match(df, /\.next\/static/);
    assert.match(df, /EXPOSE\s+3000/);
    assert.match(df, /CMD\s+\["node",\s*"server\.js"\]/);
    assert.match(df, /HEALTHCHECK[\s\S]*\/api\/v1\/health/);

    const healthBlock = df.match(/HEALTHCHECK[^\r\n]*(?:\r?\n\s+[^\r\n]*)*/)?.[0] ?? '';
    if (/\bwget\b/.test(healthBlock)) {
      assert.match(
        df,
        /apt-get\s+install[^\r\n]*\bwget\b/,
        'wget in Bookworm HEALTHCHECK requires explicit apt-get install wget',
      );
    }
  });

  it('F11-B3: .dockerignore excludes Rust target/, secrets, dependencies, and backup artifacts while preserving !.env.example', () => {
    const di = fs.readFileSync(dockerignorePath, 'utf8');
    for (const pattern of [
      /^target\/?$/m,
      /^node_modules$/m,
      /^\.next$/m,
      /^\.env$/m,
      /^\.env\.\*$/m,
      /^!\.env\.example$/m,
      /^backups\/?$/m,
    ]) {
      assert.match(di, pattern, `.dockerignore missing required entry matching ${pattern}`);
    }
  });

  it('F11-B4: docker/docker-compose.yml preserves AUTH-12 container hardening, no :latest/root, and required secret guards', () => {
    const compose = fs.readFileSync(composePath, 'utf8');
    assert.equal(/:latest\b/i.test(compose), false, 'docker-compose.yml must not use :latest image tags');
    assert.equal(/\buser:\s*["']?root\b/i.test(compose), false, 'docker-compose.yml must not run as root');

    const noNewPrivCount = (compose.match(/no-new-privileges:true/g) ?? []).length;
    assert.ok(noNewPrivCount >= 6, `Expected >= 6 no-new-privileges:true entries, got ${noNewPrivCount}`);

    const capDropCount = (compose.match(/cap_drop:\s*\r?\n\s*-\s*ALL/g) ?? []).length;
    assert.ok(capDropCount >= 4, `Expected >= 4 cap_drop: [ALL] entries, got ${capDropCount}`);

    for (const requiredSecret of [
      'POSTGRES_PASSWORD',
      'REDIS_PASSWORD',
      'MINIO_ACCESS_KEY',
      'MINIO_SECRET_KEY',
      'JWT_SECRET',
      'HMAC_ACTION_SECRET',
      'TELEGRAM_WEBHOOK_SECRET',
    ]) {
      assert.match(
        compose,
        new RegExp(`\\$\\{${requiredSecret}:\\?`),
        `docker-compose.yml must preserve fail-fast guard for ${requiredSecret}`,
      );
    }
  });

  it('F11-B5: docker/docker-compose.yml nextjs-web uses Bookworm-compatible healthcheck and passes BACKUP_ENCRYPTION_KEY env passthrough', () => {
    const compose = fs.readFileSync(composePath, 'utf8');
    const startIdx = compose.search(/^  nextjs-web:\r?$/m);
    assert.ok(startIdx >= 0, 'nextjs-web service section must exist in docker-compose.yml');
    const afterStart = compose.slice(startIdx);
    const nextServiceMatch = afterStart.slice(1).match(/\r?\n  [a-z0-9_-]+:\r?\n/);
    const nextjsSection =
      nextServiceMatch && nextServiceMatch.index !== undefined
        ? afterStart.slice(0, nextServiceMatch.index + 1)
        : afterStart;

    assert.match(nextjsSection, /\/api\/v1\/health/);
    assert.equal(
      /\bwget\b/.test(nextjsSection),
      false,
      'nextjs-web healthcheck must not rely on Alpine wget in node:22-bookworm-slim',
    );
    assert.match(
      nextjsSection,
      /BACKUP_ENCRYPTION_KEY\s*[:=]\s*\$\{BACKUP_ENCRYPTION_KEY(?::[-?][^}]*)?\}/,
      'nextjs-web must pass BACKUP_ENCRYPTION_KEY via env expansion without hardcoding',
    );
  });

  // ── F12: Cross-Platform CI Matrix Boundaries ────────────────────────────────

  it('F12-B1: .github/workflows/rust-cross-platform.yml exists with valid triggers, checkout, and zero hardcoded secrets', () => {
    assert.ok(fs.existsSync(workflowPath), `Missing CI workflow: ${workflowPath}`);
    const yml = fs.readFileSync(workflowPath, 'utf8');
    assert.match(yml, /^on:/m);
    assert.match(yml, /\b(push|pull_request|workflow_dispatch)\b/);
    assert.match(yml, /actions\/checkout@/);
    assert.doesNotMatch(yml, /(?:sk-|ghp_|AKIA)[A-Za-z0-9]{12,}/);
  });

  it('F12-B2: CI matrix enforces strategy/matrix OS-target invariants, matches @repo/rust-core napi.targets, and rejects unsupported targets', () => {
    assert.ok(fs.existsSync(workflowPath), `Missing CI workflow: ${workflowPath}`);
    const yml = fs.readFileSync(workflowPath, 'utf8');

    const rustCorePkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'packages', 'rust-core', 'package.json'), 'utf8'),
    ) as { napi?: { targets?: string[] } };
    const napiTargets = rustCorePkg.napi?.targets ?? [];
    const requiredCoreTargets = [
      'x86_64-pc-windows-msvc',
      'aarch64-apple-darwin',
      'x86_64-apple-darwin',
      'x86_64-unknown-linux-gnu',
      'aarch64-unknown-linux-gnu',
    ];
    for (const target of requiredCoreTargets) {
      assert.ok(
        napiTargets.includes(target),
        `packages/rust-core/package.json napi.targets missing ${target}`,
      );
      assert.ok(yml.includes(target), `CI matrix must cover napi target ${target}`);
    }

    assert.doesNotMatch(
      yml,
      /\b(?:i686|armv7|musl|android|freebsd)\b/i,
      'CI matrix must not include unsupported 32-bit, musl, android, or freebsd targets',
    );
    assert.match(yml, /strategy:\s*[\r\n]+[\s\S]*matrix:/, 'CI workflow must define strategy.matrix');

    const hasFailFastFalse = /fail-fast:\s*false/i.test(yml);
    const hasOsTargetPairing =
      /windows-/i.test(yml) &&
      /x86_64-pc-windows-msvc/.test(yml) &&
      /macos-/i.test(yml) &&
      /aarch64-apple-darwin/.test(yml) &&
      /x86_64-apple-darwin/.test(yml) &&
      /ubuntu-/i.test(yml) &&
      /x86_64-unknown-linux-gnu/.test(yml) &&
      /aarch64-unknown-linux-gnu/.test(yml);
    assert.ok(
      hasFailFastFalse || hasOsTargetPairing,
      'CI matrix must set fail-fast: false or explicitly pair windows/macos/ubuntu runners with their target triples',
    );
  });

  it('F12-B3: CI workflow configures Rust toolchain targets and runs cargo test --workspace', () => {
    assert.ok(fs.existsSync(workflowPath), `Missing CI workflow: ${workflowPath}`);
    const yml = fs.readFileSync(workflowPath, 'utf8');
    assert.match(yml, /rust-toolchain|rustup/i);
    assert.match(yml, /cargo test --workspace/);
  });

  it('F12-B4: CI workflow sets up Node 22 + pnpm, installs frozen lockfile, and builds @repo/rust-core target .node artifacts', () => {
    assert.ok(fs.existsSync(workflowPath), `Missing CI workflow: ${workflowPath}`);
    const yml = fs.readFileSync(workflowPath, 'utf8');
    assert.match(yml, /setup-node/);
    assert.match(yml, /pnpm/);
    assert.match(yml, /frozen-lockfile/);
    assert.match(
      yml,
      /@repo\/rust-core|packages\/rust-core|napi\s+build|pnpm\s+(?:run\s+)?rust:build/,
    );
    assert.match(yml, /\.node/);
    assert.match(
      yml,
      /(?:napi\s+build[^\r\n]*(?:--target|--platform)|@repo\/rust-core\s+(?:run\s+)?build|pnpm\s+(?:run\s+)?rust:build)/,
      'CI workflow must build @repo/rust-core via napi build --target/--platform, @repo/rust-core build, or pnpm rust:build',
    );
  });

  it('F12-B5: CI workflow builds fiberops-ops release binary and uploads both .node and fiberops-ops artifacts', () => {
    assert.ok(fs.existsSync(workflowPath), `Missing CI workflow: ${workflowPath}`);
    const yml = fs.readFileSync(workflowPath, 'utf8');
    assert.match(yml, /rust-ops|fiberops-ops/);
    assert.match(yml, /cargo\s+build\b[^\r\n]*--release/);
    assert.match(yml, /actions\/upload-artifact@/);
    assert.match(yml, /\.node/);
    assert.match(yml, /fiberops-ops/);
  });
});
