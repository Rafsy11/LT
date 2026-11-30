import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  bcryptVerifyReference,
  buildPngDimensionBombBuffer,
  buildPolyglotJpegBuffer,
  buildValidJpegBuffer,
  buildValidPngBuffer,
  buildValidWebpBuffer,
} from '../helpers/fixture-builders';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  resolveRepoRoot,
  restoreTestEnv,
  webRequire,
} from '../helpers/rust-e2e-harness';

function makeMultipartNextRequest<T>(
  url: string,
  formData: FormData,
  headers: Record<string, string> = {},
): T {
  const nextServer = webRequire('next/server') as {
    NextRequest: new (
      input: string | URL,
      requestInit?: { method?: string; headers?: Record<string, string>; body?: FormData },
    ) => T;
  };
  return new nextServer.NextRequest(url, {
    method: 'POST',
    headers,
    body: formData,
  });
}

describe('Tier 4 — Scenario 2: Technician & Admin Auth Parity + Media Upload Guard', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('S02-01: $2b$10$ bcrypt parity -> JWT session issuance -> tech upload (201/413/415/401/403) -> admin photo RBAC/polyglot guard', async () => {
    // 1. M2 wiring gate
    try {
      webRequire.resolve('@repo/rust-core');
    } catch (err) {
      assert.fail(
        `apps/web cannot resolve @repo/rust-core (M2 wiring pending): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    for (const rel of [
      ['apps', 'web', 'src', 'server', 'services', 'auth.service.ts'],
      ['apps', 'web', 'src', 'server', 'services', 'role.service.ts'],
      ['apps', 'web', 'src', 'server', 'lib', 'image-validation.ts'],
    ]) {
      const filePath = path.join(repoRoot, ...rel);
      assert.ok(
        fs.readFileSync(filePath, 'utf8').includes('@repo/rust-core'),
        `${rel.join('/')} must wire @repo/rust-core (M2)`,
      );
    }

    const rustCore = requireRustCore();
    const { AuthService } = await import('@/server/services/auth.service');
    const { POST: techUploadPost } = await import('@/app/api/v1/tech/tickets/[id]/upload/route');
    const { POST: adminPhotoPost } = await import('@/app/api/v1/admin/customers/photo/route');

    // 2. Cross-verify $2b$10$ bcrypt parity across AuthService, @repo/rust-core, and bcryptjs
    const secretPass = 'TeknisiAndi#Palembang2026!';
    const webHash = await AuthService.hashPassword(secretPass);
    assert.match(webHash, /^\$2b\$10\$/);
    assert.equal(await rustCore.bcryptVerify(secretPass, webHash), true);

    const rustHash = await rustCore.bcryptHash(secretPass, 10);
    assert.match(rustHash, /^\$2b\$10\$/);
    assert.equal(await AuthService.comparePassword(secretPass, rustHash), true);
    assert.equal(await bcryptVerifyReference(secretPass, rustHash), true);

    // 3. Mint mobile technician and admin JWTs
    const deviceId = 'android-opm-01';
    const techToken = await AuthService.generateAccessToken({
      id: '00000000-0000-4000-8000-000000000003',
      username: 'tech.andi',
      roleName: 'Vendor / Teknisi Lapangan',
      userType: 'TECHNICIAN',
      hierarchyLevel: 10,
      assignedClusters: ['PLBHRAGA01', 'PLBBSGGA01'],
      deviceId,
    });
    const nocAdminToken = await AuthService.generateAccessToken({
      id: '00000000-0000-4000-8000-000000000002',
      username: 'admin.noc',
      roleName: 'Admin Operasional / NOC',
      userType: 'ADMIN',
      hierarchyLevel: 50,
      assignedClusters: ['PLBHRAGA01', 'PLBBSGGA01', 'PLBKBNGR01', 'PLBTKEGR01'],
      deviceId: 'web-browser',
    });
    const superAdminToken = await AuthService.generateAccessToken({
      id: '00000000-0000-4000-8000-000000000001',
      username: 'superadmin',
      roleName: 'Super Admin',
      userType: 'SUPER_ADMIN',
      hierarchyLevel: 100,
      assignedClusters: ['PLBHRAGA01', 'PLBBSGGA01', 'PLBKBNGR01', 'PLBTKEGR01'],
      deviceId: 'web-browser',
    });

    const routeCtx = { params: Promise.resolve({ id: 'wo-2025-0842' }) };

    // 4. Valid JPEG, PNG, and WebP accepted (201)
    const validCases: Array<{
      buf: Buffer;
      filename: string;
      mime: string;
      expectedMime: string;
    }> = [
      { buf: buildValidJpegBuffer(1280, 720), filename: 'opm.jpg', mime: 'image/jpeg', expectedMime: 'image/jpeg' },
      { buf: buildValidPngBuffer(800, 600), filename: 'opm.png', mime: 'image/png', expectedMime: 'image/png' },
      { buf: buildValidWebpBuffer(1024, 768), filename: 'opm.webp', mime: 'image/webp', expectedMime: 'image/webp' },
    ];

    for (const tc of validCases) {
      const fd = new FormData();
      fd.append('file', new File([new Uint8Array(tc.buf)], tc.filename, { type: tc.mime }));
      const res = await techUploadPost(
        makeMultipartNextRequest('http://localhost:3000/api/v1/tech/tickets/wo-2025-0842/upload', fd, {
          authorization: `Bearer ${techToken}`,
          'x-device-id': deviceId,
        }),
        routeCtx,
      );
      assert.equal(res.status, 201, `Expected 201 for valid ${tc.filename}`);
      const body = (await res.json()) as {
        success: boolean;
        data: { photoObjectKey: string; contentType: string };
      };
      assert.equal(body.success, true);
      assert.equal(body.data.contentType, tc.expectedMime);
      assert.match(body.data.photoObjectKey, /^opm-proofs\//);
    }

    // 5. Polyglot JPEG -> 415 UNSUPPORTED_MEDIA_TYPE
    const polyFd = new FormData();
    polyFd.append(
      'file',
      new File([new Uint8Array(buildPolyglotJpegBuffer('<script>alert(1)</script>'))], 'poly.jpg', {
        type: 'image/jpeg',
      }),
    );
    const polyRes = await techUploadPost(
      makeMultipartNextRequest('http://localhost:3000/api/v1/tech/tickets/wo-2025-0842/upload', polyFd, {
        authorization: `Bearer ${techToken}`,
        'x-device-id': deviceId,
      }),
      routeCtx,
    );
    assert.equal(polyRes.status, 415);
    const polyJson = (await polyRes.json()) as { error: { code: string } };
    assert.equal(polyJson.error.code, 'UNSUPPORTED_MEDIA_TYPE');

    // 6. PNG dimension bomb -> 413 PAYLOAD_TOO_LARGE
    const bombFd = new FormData();
    bombFd.append(
      'file',
      new File([new Uint8Array(buildPngDimensionBombBuffer(9000, 9000))], 'bomb.png', {
        type: 'image/png',
      }),
    );
    const bombRes = await techUploadPost(
      makeMultipartNextRequest('http://localhost:3000/api/v1/tech/tickets/wo-2025-0842/upload', bombFd, {
        authorization: `Bearer ${techToken}`,
        'x-device-id': deviceId,
      }),
      routeCtx,
    );
    assert.equal(bombRes.status, 413);
    const bombJson = (await bombRes.json()) as { error: { code: string } };
    assert.equal(bombJson.error.code, 'PAYLOAD_TOO_LARGE');

    // 7. MIME spoof (PNG bytes declared as image/jpeg) -> 415 UNSUPPORTED_MEDIA_TYPE
    const spoofFd = new FormData();
    spoofFd.append(
      'file',
      new File([new Uint8Array(buildValidPngBuffer(640, 480))], 'spoof.jpg', { type: 'image/jpeg' }),
    );
    const spoofRes = await techUploadPost(
      makeMultipartNextRequest('http://localhost:3000/api/v1/tech/tickets/wo-2025-0842/upload', spoofFd, {
        authorization: `Bearer ${techToken}`,
        'x-device-id': deviceId,
      }),
      routeCtx,
    );
    assert.equal(spoofRes.status, 415);

    // 8. Admin JWT rejected on /tech upload (403) + mismatched x-device-id rejected (401)
    const adminTechFd = new FormData();
    adminTechFd.append(
      'file',
      new File([new Uint8Array(buildValidJpegBuffer())], 'admin.jpg', { type: 'image/jpeg' }),
    );
    const adminOnTechRes = await techUploadPost(
      makeMultipartNextRequest('http://localhost:3000/api/v1/tech/tickets/wo-2025-0842/upload', adminTechFd, {
        authorization: `Bearer ${superAdminToken}`,
      }),
      routeCtx,
    );
    assert.equal(adminOnTechRes.status, 403);

    const badDevFd = new FormData();
    badDevFd.append(
      'file',
      new File([new Uint8Array(buildValidJpegBuffer())], 'dev.jpg', { type: 'image/jpeg' }),
    );
    const badDevRes = await techUploadPost(
      makeMultipartNextRequest('http://localhost:3000/api/v1/tech/tickets/wo-2025-0842/upload', badDevFd, {
        authorization: `Bearer ${techToken}`,
        'x-device-id': 'wrong-device-id',
      }),
      routeCtx,
    );
    assert.equal(badDevRes.status, 401);

    // 9. Admin customers/photo route: non-SUPER_ADMIN -> 403; SUPER_ADMIN + polyglot -> 415 (before Prisma)
    const nocFd = new FormData();
    nocFd.append('siaNumber', 'SIA-PLB-000101');
    nocFd.append('file', new File([new Uint8Array(buildValidJpegBuffer())], 'cust.jpg', { type: 'image/jpeg' }));
    const nocRes = await adminPhotoPost(
      makeMultipartNextRequest('http://localhost:3000/api/v1/admin/customers/photo', nocFd, {
        authorization: `Bearer ${nocAdminToken}`,
      }),
    );
    assert.equal(nocRes.status, 403);

    const superPolyFd = new FormData();
    superPolyFd.append('siaNumber', 'SIA-PLB-000101');
    superPolyFd.append(
      'file',
      new File([new Uint8Array(buildPolyglotJpegBuffer('<svg onload=alert(1)>'))], 'cust.jpg', {
        type: 'image/jpeg',
      }),
    );
    const superPolyRes = await adminPhotoPost(
      makeMultipartNextRequest('http://localhost:3000/api/v1/admin/customers/photo', superPolyFd, {
        authorization: `Bearer ${superAdminToken}`,
      }),
    );
    assert.equal(superPolyRes.status, 415);
  });
});
