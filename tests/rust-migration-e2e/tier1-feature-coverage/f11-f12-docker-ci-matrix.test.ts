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

describe('Tier 1 — F11 & F12: Multi-Arch Docker Build & Cross-Platform CI Matrix', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  // ── F11: Multi-Arch Docker Build ────────────────────────────────────────────

  it('F11-01: apps/web/Dockerfile uses rust:1-slim-bookworm builder and node:22-bookworm-slim glibc runtime', () => {
    const dockerfilePath = path.join(repoRoot, 'apps', 'web', 'Dockerfile');
    const content = fs.readFileSync(dockerfilePath, 'utf8');
    assert.match(content, /FROM\s+[^\n]*rust:1-slim-bookworm/i);
    assert.match(content, /FROM\s+[^\n]*node:22-bookworm-slim/i);
    assert.doesNotMatch(content, /node:22-alpine/i);
  });

  it('F11-02: apps/web/Dockerfile builds standalone Next.js output, runs as non-root nextjs, and exposes 3000', () => {
    const dockerfilePath = path.join(repoRoot, 'apps', 'web', 'Dockerfile');
    const content = fs.readFileSync(dockerfilePath, 'utf8');
    assert.match(content, /standalone/);
    assert.match(content, /USER\s+nextjs/);
    assert.match(content, /EXPOSE\s+3000/);
    assert.match(content, /CMD\s+\["node",\s*"server\.js"\]/);
  });

  it('F11-03: apps/web/Dockerfile defines a Bookworm-compatible HEALTHCHECK', () => {
    const dockerfilePath = path.join(repoRoot, 'apps', 'web', 'Dockerfile');
    const content = fs.readFileSync(dockerfilePath, 'utf8');
    assert.match(content, /HEALTHCHECK\b/);
    const healthBlock =
      content.match(
        /HEALTHCHECK\b[\s\S]*?\bCMD\b[\s\S]*?(?=\r?\n(?:CMD|ENTRYPOINT|USER|WORKDIR|EXPOSE|RUN|COPY|ENV|FROM)\b|$)/i,
      )?.[0] ?? '';
    assert.ok(healthBlock.includes('/api/v1/health'), 'HEALTHCHECK must probe /api/v1/health');
    const installsWget = /apt-get\s+install[^\n]*\bwget\b/i.test(content);
    if (!installsWget) {
      assert.doesNotMatch(
        healthBlock,
        /\bwget\b/,
        'Bookworm-slim lacks wget by default; HEALTHCHECK should use node fetch/http or install wget',
      );
    }
  });

  it('F11-04: .dockerignore excludes Rust target/ alongside node_modules, .next, and .env', () => {
    const dockerignorePath = path.join(repoRoot, '.dockerignore');
    assert.ok(fs.existsSync(dockerignorePath), '.dockerignore must exist');
    const content = fs.readFileSync(dockerignorePath, 'utf8');
    assert.match(content, /(^|\r?\n)target\/?(\r?\n|$)/);
    assert.match(content, /(^|\r?\n)node_modules(\r?\n|$)/);
    assert.match(content, /(^|\r?\n)\.next(\r?\n|$)/);
    assert.match(content, /(^|\r?\n)\.env(\r?\n|$)/);
  });

  it('F11-05: docker/docker-compose.yml uses Bookworm-compatible healthcheck, passes BACKUP_ENCRYPTION_KEY, and keeps AUTH-12 hardening', () => {
    const composePath = path.join(repoRoot, 'docker', 'docker-compose.yml');
    const content = fs.readFileSync(composePath, 'utf8');
    assert.match(content, /BACKUP_ENCRYPTION_KEY/);
    assert.match(content, /no-new-privileges:true/);
    assert.match(content, /cap_drop:/);
    assert.match(content, /- ALL/);

    const nextjsSectionMatch = content.match(
      /^  nextjs-web:\r?\n[\s\S]*?(?=\r?\n  [a-z0-9_-]+:\r?\n|\r?\nvolumes:|(?![\s\S]))/im,
    );
    assert.ok(nextjsSectionMatch, 'nextjs-web service section must exist in docker-compose.yml');
    const nextjsSection = nextjsSectionMatch[0];
    assert.match(nextjsSection, /\/api\/v1\/health/);
    assert.doesNotMatch(
      nextjsSection,
      /test:[^\n]*\bwget\b/,
      'nextjs-web healthcheck in docker-compose.yml must not rely on Alpine wget under bookworm-slim',
    );
  });

  // ── F12: Cross-Platform CI Matrix ───────────────────────────────────────────

  it('F12-01: .github/workflows/rust-cross-platform.yml exists with valid workflow triggers and jobs', () => {
    const workflowPath = path.join(repoRoot, '.github', 'workflows', 'rust-cross-platform.yml');
    assert.ok(
      fs.existsSync(workflowPath),
      'Missing .github/workflows/rust-cross-platform.yml',
    );
    const content = fs.readFileSync(workflowPath, 'utf8');
    assert.match(content, /^on:/m);
    assert.match(content, /^jobs:/m);
  });

  it('F12-02: CI matrix covers Windows, macOS (ARM64/x64), and Linux (x64/arm64) runners/targets', () => {
    const workflowPath = path.join(repoRoot, '.github', 'workflows', 'rust-cross-platform.yml');
    assert.ok(fs.existsSync(workflowPath), 'Missing .github/workflows/rust-cross-platform.yml');
    const content = fs.readFileSync(workflowPath, 'utf8');

    assert.match(content, /windows-latest/i);
    assert.match(content, /macos-/i);
    assert.match(content, /ubuntu-/i);
    for (const target of [
      'x86_64-pc-windows-msvc',
      'aarch64-apple-darwin',
      'x86_64-apple-darwin',
      'x86_64-unknown-linux-gnu',
      'aarch64-unknown-linux-gnu',
    ]) {
      assert.ok(content.includes(target), `Workflow must reference target ${target}`);
    }
  });

  it('F12-03: CI workflow executes cargo test --workspace', () => {
    const workflowPath = path.join(repoRoot, '.github', 'workflows', 'rust-cross-platform.yml');
    assert.ok(fs.existsSync(workflowPath), 'Missing .github/workflows/rust-cross-platform.yml');
    const content = fs.readFileSync(workflowPath, 'utf8');
    assert.match(content, /cargo test --workspace/);
  });

  it('F12-04: CI workflow builds @repo/rust-core native .node N-API artifacts', () => {
    const workflowPath = path.join(repoRoot, '.github', 'workflows', 'rust-cross-platform.yml');
    assert.ok(fs.existsSync(workflowPath), 'Missing .github/workflows/rust-cross-platform.yml');
    const content = fs.readFileSync(workflowPath, 'utf8');
    assert.match(
      content,
      /@repo\/rust-core|packages\/rust-core|napi\s+build|pnpm\s+(?:run\s+)?rust:build/i,
    );
    assert.match(content, /\.node/);
  });

  it('F12-05: CI workflow builds fiberops-ops release binary and uploads artifacts', () => {
    const workflowPath = path.join(repoRoot, '.github', 'workflows', 'rust-cross-platform.yml');
    assert.ok(fs.existsSync(workflowPath), 'Missing .github/workflows/rust-cross-platform.yml');
    const content = fs.readFileSync(workflowPath, 'utf8');
    assert.match(content, /rust-ops|fiberops-ops/);
    assert.match(content, /upload-artifact/i);
  });
});
