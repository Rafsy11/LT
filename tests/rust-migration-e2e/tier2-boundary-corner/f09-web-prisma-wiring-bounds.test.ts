import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildOverviewExportMeta,
  buildPolyglotJpegBuffer,
  buildValidPngBuffer,
  decryptFopsenc1Reference,
  type ExcelJsModuleLike,
  type ExcelWorkbookLike,
} from '../helpers/fixture-builders';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  resolveRepoRoot,
  restoreTestEnv,
  TEST_BACKUP_ENCRYPTION_KEY,
  TEST_HMAC_ACTION_SECRET,
  webRequire,
} from '../helpers/rust-e2e-harness';

interface WebPackageJson {
  dependencies?: Record<string, string>;
}

interface TaggedError {
  statusCode?: number;
  code?: string;
  message: string;
}

describe('Tier 2 — F9: @repo/web & Prisma Rust Wiring Boundary Cases', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F9-B1: apps/web/next.config.ts preserves standalone output, serverExternalPackages (@repo/rust-core, exceljs, minio), and dangerouslyAllowSVG: false', () => {
    const nextConfigPath = path.join(repoRoot, 'apps', 'web', 'next.config.ts');
    const content = fs.readFileSync(nextConfigPath, 'utf8');

    assert.match(content, /output:\s*['"]standalone['"]/);
    assert.match(content, /dangerouslyAllowSVG:\s*false/);
    for (const pkg of ['@repo/rust-core', 'exceljs', 'minio']) {
      const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(
        content,
        new RegExp(`serverExternalPackages\\s*:\\s*\\[[^\\]]*['"]${escaped}['"]`),
        `apps/web/next.config.ts serverExternalPackages must contain ${pkg}`,
      );
    }
  });

  it('F9-B2: apps/web/package.json and schema.prisma preserve exceljs/native targets alongside @repo/rust-core and Bookworm OpenSSL 3.0 targets', () => {
    const webPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'apps', 'web', 'package.json'), 'utf8'),
    ) as WebPackageJson;
    const deps = webPkg.dependencies ?? {};
    assert.equal(deps['@repo/rust-core'], 'workspace:*');
    assert.ok(deps.exceljs, 'exceljs must remain in apps/web/package.json (DEP-02)');
    assert.equal(deps.xlsx, undefined, 'vulnerable xlsx package must remain absent');

    const schemaContent = fs.readFileSync(
      path.join(repoRoot, 'packages', 'database', 'prisma', 'schema.prisma'),
      'utf8',
    );
    const binaryTargetsMatch = schemaContent.match(/binaryTargets\s*=\s*\[([^\]]+)\]/);
    assert.ok(binaryTargetsMatch, 'schema.prisma must declare binaryTargets');
    const targetsBlock = binaryTargetsMatch[1]!;
    for (const target of [
      'native',
      'darwin-arm64',
      'debian-openssl-3.0.x',
      'linux-arm64-openssl-3.0.x',
    ]) {
      assert.ok(
        targetsBlock.includes(`"${target}"`),
        `schema.prisma binaryTargets must include "${target}"`,
      );
    }
  });

  it('F9-B3: image-validation.ts delegates to @repo/rust-core while enforcing 400 empty, 413 8193x1, and 415 polyglot error contracts', async () => {
    const imgValPath = path.join(repoRoot, 'apps', 'web', 'src', 'server', 'lib', 'image-validation.ts');
    const imgValSrc = fs.readFileSync(imgValPath, 'utf8');
    assert.ok(
      imgValSrc.includes('@repo/rust-core'),
      'apps/web/src/server/lib/image-validation.ts must wire to @repo/rust-core',
    );

    const { validateImageUploadBuffer } = await import('@/server/lib/image-validation');

    const emptyFile = new File([], 'empty.jpg', { type: 'image/jpeg' });
    assert.throws(
      () => validateImageUploadBuffer(emptyFile, Buffer.alloc(0)),
      (err: TaggedError) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );

    const bombBuf = buildValidPngBuffer(8193, 1);
    const bombFile = new File([new Uint8Array(bombBuf)], 'wide.png', { type: 'image/png' });
    assert.throws(
      () => validateImageUploadBuffer(bombFile, bombBuf),
      (err: TaggedError) =>
        err.statusCode === 413 && err.code === 'PAYLOAD_TOO_LARGE' && err.message.includes('8192'),
    );

    const polyBuf = buildPolyglotJpegBuffer('<script>alert(1)</script>');
    const polyFile = new File([new Uint8Array(polyBuf)], 'poly.jpg', { type: 'image/jpeg' });
    assert.throws(
      () => validateImageUploadBuffer(polyFile, polyBuf),
      (err: TaggedError) =>
        err.statusCode === 415 &&
        err.code === 'UNSUPPORTED_MEDIA_TYPE' &&
        /skrip|markup|berbahaya/i.test(err.message),
    );
  });

  it('F9-B4: auth.service.ts and role.service.ts wire to @repo/rust-core while preserving spyable AuthService.comparePassword and 72-byte bcrypt parity', async (t) => {
    for (const relPath of [
      path.join('apps', 'web', 'src', 'server', 'services', 'auth.service.ts'),
      path.join('apps', 'web', 'src', 'server', 'services', 'role.service.ts'),
    ]) {
      const content = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
      assert.ok(content.includes('@repo/rust-core'), `${relPath} must wire to @repo/rust-core`);
    }

    const { AuthService } = await import('@/server/services/auth.service');

    const base72 = 'B'.repeat(72);
    const hash = await AuthService.hashPassword(`${base72}X`);
    assert.match(hash, /^\$2[ab]\$10\$/);
    assert.equal(await AuthService.comparePassword(`${base72}Y`, hash), true);
    assert.equal(await AuthService.comparePassword('wrong-password', hash), false);

    // Ensure AuthService.comparePassword remains static-spyable for anti-timing dummy compare (S6-4)
    let dummyCompareInvoked = false;
    t.mock.method(AuthService, 'resolveAccountByUsername', async () => null);
    t.mock.method(AuthService, 'comparePassword', async () => {
      dummyCompareInvoked = true;
      return false;
    });

    await assert.rejects(
      () => AuthService.loginWeb('nonexistent.tier2.user', 'AnyPassword123!'),
      (err: Error & { code?: string }) => err.code === 'INVALID_CREDENTIALS',
    );
    assert.equal(
      dummyCompareInvoked,
      true,
      'AuthService.loginWeb must still invoke AuthService.comparePassword for unknown usernames',
    );
  });

  it('F9-B5: system.service.ts, report-export.service.ts, and network/import/route.ts wire to @repo/rust-core with FOPSENC1 & empty/CWE-1236 export parity', async (t) => {
    for (const relPath of [
      path.join('apps', 'web', 'src', 'server', 'services', 'system.service.ts'),
      path.join('apps', 'web', 'src', 'server', 'services', 'report-export.service.ts'),
      path.join('apps', 'web', 'src', 'app', 'api', 'v1', 'admin', 'network', 'import', 'route.ts'),
    ]) {
      const content = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
      assert.ok(content.includes('@repo/rust-core'), `${relPath} must wire to @repo/rust-core`);
    }

    const { SystemService } = await import('@/server/services/system.service');
    const { minioManager } = await import('@/server/lib/minio');
    const { ReportExportService, sanitizeExportFilenameSegment } = await import(
      '@/server/services/report-export.service'
    );

    let capturedUpload: Buffer | null = null;
    t.mock.method(
      minioManager,
      'putBackupObjectBuffer',
      async (_objectKey: string, buffer: Buffer) => {
        capturedUpload = buffer;
        return { stored: true };
      },
    );

    await SystemService.triggerBackupSnapshot({
      userId: 'super-admin-t2',
      username: 'superadmin.t2',
      fullName: 'Super Admin Tier 2',
      role: 'Super Admin',
      userType: 'SUPER_ADMIN',
      hierarchyLevel: 100,
      assignedClusters: ['PLBHRAGA01'],
      permissions: ['*'],
    });

    assert.ok(Buffer.isBuffer(capturedUpload), 'SystemService.triggerBackupSnapshot must upload a Buffer');
    const uploaded = capturedUpload as Buffer;
    assert.equal(uploaded.subarray(0, 8).toString('ascii'), 'FOPSENC1');
    assert.notDeepEqual([...uploaded.subarray(0, 2)], [0x1f, 0x8b]);
    const decrypted = decryptFopsenc1Reference(uploaded, {
      explicitKey: TEST_BACKUP_ENCRYPTION_KEY,
      hmacSecret: TEST_HMAC_ACTION_SECRET,
    });
    const parsedJson = JSON.parse(decrypted.toString('utf8')) as { exportedBy?: string };
    assert.equal(parsedJson.exportedBy, 'superadmin.t2');

    assert.equal(sanitizeExportFilenameSegment('ODP/../evil\r\n.xlsx'), 'ODP-evil-.xlsx');
    const xlsxBuf = await ReportExportService.generateOverviewWorkbook(
      [],
      buildOverviewExportMeta({ exportedBy: '=EXPORT_TRAP()' }),
    );
    const ExcelJSMod = webRequire('exceljs') as ExcelJsModuleLike;
    const wb = new ExcelJSMod.Workbook() as ExcelWorkbookLike;
    await wb.xlsx.load(xlsxBuf);
    const sheet = wb.getWorksheet('Laporan Operasional');
    assert.ok(sheet, 'Empty Overview workbook must contain Laporan Operasional worksheet');
    assert.ok(sheet.autoFilter, 'Empty Overview workbook must define row-5 autoFilter');
  });
});
