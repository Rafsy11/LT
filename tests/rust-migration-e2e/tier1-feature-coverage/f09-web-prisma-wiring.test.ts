import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildValidJpegBuffer } from '../helpers/fixture-builders';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  resolveRepoRoot,
  restoreTestEnv,
  webRequire,
} from '../helpers/rust-e2e-harness';

interface WebPackageJson {
  dependencies?: Record<string, string>;
}

describe('Tier 1 — F9: @repo/web & Prisma Rust Wiring', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F9-01: apps/web/next.config.ts includes @repo/rust-core in serverExternalPackages and keeps dangerouslyAllowSVG false', () => {
    const nextConfigPath = path.join(repoRoot, 'apps', 'web', 'next.config.ts');
    const content = fs.readFileSync(nextConfigPath, 'utf8');
    assert.match(content, /serverExternalPackages\s*:\s*\[[^\]]*['"]@repo\/rust-core['"]/);
    assert.match(content, /dangerouslyAllowSVG\s*:\s*false/);
  });

  it('F9-02: apps/web/package.json declares @repo/rust-core workspace dependency while preserving exceljs', () => {
    const webPkgPath = path.join(repoRoot, 'apps', 'web', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(webPkgPath, 'utf8')) as WebPackageJson;
    const deps = pkg.dependencies ?? {};
    assert.equal(
      deps['@repo/rust-core'],
      'workspace:*',
      'apps/web/package.json must depend on "@repo/rust-core": "workspace:*"',
    );
    assert.ok(deps.exceljs, 'apps/web/package.json must preserve exceljs (sec-01 DEP-02)');
    assert.equal(deps.xlsx, undefined, 'Vulnerable xlsx package must remain absent');
  });

  it('F9-03: packages/database/prisma/schema.prisma includes Debian Bookworm OpenSSL 3.0 binaryTargets', () => {
    const schemaPath = path.join(repoRoot, 'packages', 'database', 'prisma', 'schema.prisma');
    const content = fs.readFileSync(schemaPath, 'utf8');
    assert.match(content, /binaryTargets\s*=/);
    assert.ok(
      content.includes('debian-openssl-3.0.x'),
      'Prisma schema must include debian-openssl-3.0.x for node:22-bookworm-slim amd64',
    );
    assert.ok(
      content.includes('linux-arm64-openssl-3.0.x'),
      'Prisma schema must include linux-arm64-openssl-3.0.x for node:22-bookworm-slim arm64',
    );
  });

  it('F9-04: @repo/web services and routes wire to @repo/rust-core while preserving public contracts', () => {
    const filesToCheck = [
      path.join(repoRoot, 'apps', 'web', 'src', 'server', 'lib', 'image-validation.ts'),
      path.join(repoRoot, 'apps', 'web', 'src', 'server', 'services', 'system.service.ts'),
      path.join(repoRoot, 'apps', 'web', 'src', 'server', 'services', 'auth.service.ts'),
      path.join(repoRoot, 'apps', 'web', 'src', 'server', 'services', 'role.service.ts'),
      path.join(repoRoot, 'apps', 'web', 'src', 'server', 'services', 'report-export.service.ts'),
      path.join(repoRoot, 'apps', 'web', 'src', 'app', 'api', 'v1', 'admin', 'network', 'import', 'route.ts'),
    ];

    for (const filePath of filesToCheck) {
      const content = fs.readFileSync(filePath, 'utf8');
      assert.ok(
        content.includes('@repo/rust-core'),
        `Expected ${path.relative(repoRoot, filePath)} to integrate @repo/rust-core`,
      );
    }

    const topologyWireFiles = [
      path.join(repoRoot, 'packages', 'database', 'src', 'importers', 'palembang-datek.ts'),
      path.join(repoRoot, 'apps', 'web', 'src', 'server', 'services', 'ticket.service.ts'),
    ];
    const hasTopologyWiring = topologyWireFiles.some(
      (filePath) =>
        fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8').includes('@repo/rust-core'),
    );
    assert.ok(
      hasTopologyWiring,
      'Expected at least one of packages/database/src/importers/palembang-datek.ts or apps/web/src/server/services/ticket.service.ts to integrate @repo/rust-core',
    );
  });

  it('F9-05: @repo/web resolves @repo/rust-core from apps/web and validateImageUploadBuffer succeeds', async () => {
    let resolved = '';
    try {
      resolved = webRequire.resolve('@repo/rust-core');
    } catch (err) {
      assert.fail(
        `apps/web cannot resolve @repo/rust-core yet (M2 wiring pending): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    assert.ok(resolved.includes('rust-core'), `Resolved path unexpected: ${resolved}`);

    const { validateImageUploadBuffer } = await import('@/server/lib/image-validation');
    const jpegBuf = buildValidJpegBuffer(640, 480);
    const fakeFile = new File([new Uint8Array(jpegBuf)], 'proof.jpg', { type: 'image/jpg' });
    const detected = validateImageUploadBuffer(fakeFile, jpegBuf);
    assert.deepEqual(detected, { mimeType: 'image/jpeg', ext: 'jpg' });
  });
});
