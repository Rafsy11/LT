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

describe('Tier 4 — Scenario 5: Multi-Arch Docker & Cross-Platform CI Release Readiness (F1, F2, F3, F11, F12)', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('S05-01: Multi-stage Bookworm Dockerfile, .dockerignore, Prisma binaryTargets, compose, and cross-platform CI matrix align', () => {
    // 1. apps/web/Dockerfile: multi-stage rust:1-slim-bookworm + node:22-bookworm-slim + standalone + non-root + Bookworm HEALTHCHECK
    const dockerfilePath = path.join(repoRoot, 'apps', 'web', 'Dockerfile');
    const dockerfile = fs.readFileSync(dockerfilePath, 'utf8');
    assert.match(dockerfile, /FROM\s+[^\n]*rust:1-slim-bookworm/i);
    assert.match(dockerfile, /FROM\s+[^\n]*node:22-bookworm-slim/i);
    assert.doesNotMatch(dockerfile, /node:22-alpine/i);
    assert.match(dockerfile, /standalone/);
    assert.match(dockerfile, /USER\s+nextjs/);
    assert.match(dockerfile, /EXPOSE\s+3000/);
    assert.match(dockerfile, /CMD\s+\["node",\s*"server\.js"\]/);
    assert.match(dockerfile, /HEALTHCHECK\b/);

    const healthBlock =
      dockerfile.match(
        /HEALTHCHECK\b[\s\S]*?\bCMD\b[\s\S]*?(?=\r?\n(?:CMD|ENTRYPOINT|USER|WORKDIR|EXPOSE|RUN|COPY|ENV|FROM)\b|$)/i,
      )?.[0] ?? '';
    assert.ok(healthBlock.includes('/api/v1/health'), 'Dockerfile HEALTHCHECK must probe /api/v1/health');
    if (!/apt-get\s+install[^\n]*\bwget\b/i.test(dockerfile)) {
      assert.doesNotMatch(
        healthBlock,
        /\bwget\b/,
        'Bookworm-slim HEALTHCHECK must not invoke missing wget without apt-get install',
      );
    }

    // 2. .dockerignore excludes target/, node_modules, .next, .env
    const dockerignore = fs.readFileSync(path.join(repoRoot, '.dockerignore'), 'utf8');
    assert.match(dockerignore, /(^|\r?\n)target\/?(\r?\n|$)/);
    assert.match(dockerignore, /(^|\r?\n)node_modules(\r?\n|$)/);
    assert.match(dockerignore, /(^|\r?\n)\.next(\r?\n|$)/);
    assert.match(dockerignore, /(^|\r?\n)\.env(\r?\n|$)/);

    // 3. Prisma binaryTargets include Bookworm OpenSSL 3.0 amd64 & arm64
    const schema = fs.readFileSync(
      path.join(repoRoot, 'packages', 'database', 'prisma', 'schema.prisma'),
      'utf8',
    );
    assert.ok(schema.includes('debian-openssl-3.0.x'), 'Prisma must target debian-openssl-3.0.x');
    assert.ok(schema.includes('linux-arm64-openssl-3.0.x'), 'Prisma must target linux-arm64-openssl-3.0.x');

    // 4. docker/docker-compose.yml passes BACKUP_ENCRYPTION_KEY and uses Bookworm-safe healthcheck
    const compose = fs.readFileSync(path.join(repoRoot, 'docker', 'docker-compose.yml'), 'utf8');
    assert.match(compose, /BACKUP_ENCRYPTION_KEY/);
    assert.match(compose, /no-new-privileges:true/);
    assert.match(compose, /- ALL/);
    const nextjsSectionMatch = compose.match(
      /^  nextjs-web:\r?\n[\s\S]*?(?=\r?\n  [a-z0-9_-]+:\r?\n|\r?\nvolumes:|(?![\s\S]))/im,
    );
    assert.ok(nextjsSectionMatch, 'nextjs-web service must exist in docker-compose.yml');
    assert.match(nextjsSectionMatch[0], /\/api\/v1\/health/);
    assert.doesNotMatch(nextjsSectionMatch[0], /test:[^\n]*\bwget\b/);

    // 5. .github/workflows/rust-cross-platform.yml aligns with @repo/rust-core targets, Cargo workspace, and fiberops-ops
    const workflowPath = path.join(repoRoot, '.github', 'workflows', 'rust-cross-platform.yml');
    assert.ok(fs.existsSync(workflowPath), 'Missing .github/workflows/rust-cross-platform.yml');
    const workflow = fs.readFileSync(workflowPath, 'utf8');
    const rustCorePkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'packages', 'rust-core', 'package.json'), 'utf8'),
    ) as { napi?: { targets?: string[] } };

    assert.match(workflow, /^on:/m);
    assert.match(workflow, /^jobs:/m);
    assert.match(workflow, /windows-latest/i);
    assert.match(workflow, /macos-/i);
    assert.match(workflow, /ubuntu-/i);
    assert.match(workflow, /cargo test --workspace/);
    assert.match(
      workflow,
      /@repo\/rust-core|packages\/rust-core|napi\s+build|pnpm\s+(?:run\s+)?rust:build/i,
    );
    assert.match(workflow, /\.node/);
    assert.match(workflow, /rust-ops|fiberops-ops/);
    assert.match(workflow, /upload-artifact/i);

    for (const target of [
      'x86_64-pc-windows-msvc',
      'aarch64-apple-darwin',
      'x86_64-apple-darwin',
      'x86_64-unknown-linux-gnu',
      'aarch64-unknown-linux-gnu',
    ]) {
      assert.ok((rustCorePkg.napi?.targets ?? []).includes(target));
      assert.ok(workflow.includes(target), `CI workflow must cover N-API target ${target}`);
    }
  });
});
