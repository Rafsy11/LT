import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UserSessionContext } from '@repo/shared';
import {
  bcryptHashReference,
  bcryptVerifyReference,
  buildPngDimensionBombBuffer,
  buildPolyglotJpegBuffer,
  buildValidPngBuffer,
  buildValidWebpBuffer,
  decryptFopsenc1Reference,
} from '../helpers/fixture-builders';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  resolveRepoRoot,
  restoreTestEnv,
  TEST_BACKUP_ENCRYPTION_KEY,
  TEST_HMAC_ACTION_SECRET,
  webRequire,
} from '../helpers/rust-e2e-harness';

interface TaggedError {
  statusCode?: number;
  code?: string;
  message: string;
}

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

describe('Tier 3 — Cross-Feature Security, Media Guard & Crypto Chain (F3, F7, F8, F9)', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('T3-11 (F3<->F7): N-API wrapper rehydrates statusCode, code & single-line Indonesian errors from validateImageBuffer', () => {
    const rustCore = requireRustCore();

    assert.throws(
      () => rustCore.validateImageBuffer(Buffer.alloc(0), 'image/jpeg', 0),
      (err: unknown) => {
        const e = err as TaggedError;
        assert.equal(e.statusCode, 400);
        assert.equal(e.code, 'VALIDATION_ERROR');
        assert.doesNotMatch(e.message, /\r|\n|NAPI_HTTP\|/);
        return true;
      },
    );

    assert.throws(
      () => rustCore.validateImageBuffer(buildPngDimensionBombBuffer(9000, 9000), 'image/png'),
      (err: unknown) => {
        const e = err as TaggedError;
        assert.equal(e.statusCode, 413);
        assert.equal(e.code, 'PAYLOAD_TOO_LARGE');
        assert.ok(e.message.includes('8192'));
        assert.doesNotMatch(e.message, /\r|\n|NAPI_HTTP\|/);
        return true;
      },
    );

    assert.throws(
      () => rustCore.validateImageBuffer(buildPolyglotJpegBuffer(), 'image/jpeg'),
      (err: unknown) => {
        const e = err as TaggedError;
        assert.equal(e.statusCode, 415);
        assert.equal(e.code, 'UNSUPPORTED_MEDIA_TYPE');
        assert.match(e.message, /skrip|markup|berbahaya/i);
        assert.doesNotMatch(e.message, /\r|\n|NAPI_HTTP\|/);
        return true;
      },
    );
  });

  it('T3-12 (F3<->F8): N-API error rehydration & cross-boundary parity for async bcrypt and FOPSENC1', async () => {
    const rustCore = requireRustCore();

    await assert.rejects(
      () => rustCore.bcryptHash('secret', 3),
      (err: unknown) => {
        const e = err as TaggedError;
        assert.equal(e.statusCode, 400);
        assert.equal(e.code, 'VALIDATION_ERROR');
        assert.doesNotMatch(e.message, /NAPI_HTTP\|/);
        return true;
      },
    );

    await assert.rejects(
      () =>
        rustCore.decryptBackupFopsenc1(Buffer.from('FOPSENC1-CORRUPT'), {
          explicitKey: TEST_BACKUP_ENCRYPTION_KEY,
        }),
      (err: unknown) => {
        const e = err as TaggedError;
        assert.equal(e.statusCode, 400);
        assert.equal(e.code, 'VALIDATION_ERROR');
        assert.doesNotMatch(e.message, /NAPI_HTTP\|/);
        return true;
      },
    );

    const jsHash = await bcryptHashReference('T3-Cross-Parity#1', 10);
    assert.equal(await rustCore.bcryptVerify('T3-Cross-Parity#1', jsHash), true);

    const payload = Buffer.from(JSON.stringify({ featurePair: 'F3xF8', ok: true }), 'utf8');
    const { encrypted } = await rustCore.encryptBackupFopsenc1(payload, {
      hmacSecret: TEST_HMAC_ACTION_SECRET,
    });
    const decryptedRef = decryptFopsenc1Reference(encrypted, {
      hmacSecret: TEST_HMAC_ACTION_SECRET,
    });
    assert.deepEqual(decryptedRef, payload);
  });

  it('T3-13 (F7<->F8): Technician bcrypt + mobile JWT + x-device-id gate photo upload media guard', async () => {
    const rustCore = requireRustCore();
    const password = 'FieldTech#Palembang01';
    const hash = await rustCore.bcryptHash(password, 10);
    assert.equal(await bcryptVerifyReference(password, hash), true);

    const { AuthService } = await import('@/server/services/auth.service');
    const { POST } = await import('@/app/api/v1/tech/tickets/[id]/upload/route');

    const deviceId = 'android-t3-opm-01';
    const techToken = await AuthService.generateAccessToken({
      id: '00000000-0000-4000-8000-000000000003',
      username: 'tech.andi',
      roleName: 'Vendor / Teknisi Lapangan',
      userType: 'TECHNICIAN',
      hierarchyLevel: 10,
      assignedClusters: ['PLBHRAGA01', 'PLBBSGGA01'],
      deviceId,
    });

    const routeContext = { params: Promise.resolve({ id: 'wo-2025-0842' }) };

    // 1. Missing token -> 401
    const unauthFd = new FormData();
    unauthFd.append('file', new File([new Uint8Array(buildValidWebpBuffer())], 'opm.webp', { type: 'image/webp' }));
    const unauthRes = await POST(
      makeMultipartNextRequest('http://localhost:3000/api/v1/tech/tickets/wo-2025-0842/upload', unauthFd),
      routeContext,
    );
    assert.equal(unauthRes.status, 401);

    // 2. Device mismatch -> 401
    const mismatchFd = new FormData();
    mismatchFd.append('file', new File([new Uint8Array(buildValidWebpBuffer())], 'opm.webp', { type: 'image/webp' }));
    const mismatchRes = await POST(
      makeMultipartNextRequest('http://localhost:3000/api/v1/tech/tickets/wo-2025-0842/upload', mismatchFd, {
        authorization: `Bearer ${techToken}`,
        'x-device-id': 'spoofed-device-99',
      }),
      routeContext,
    );
    assert.equal(mismatchRes.status, 401);

    // 3. Valid WebP + matching device -> 201
    const validFd = new FormData();
    validFd.append('file', new File([new Uint8Array(buildValidWebpBuffer(800, 600))], 'opm.webp', { type: 'image/webp' }));
    const okRes = await POST(
      makeMultipartNextRequest('http://localhost:3000/api/v1/tech/tickets/wo-2025-0842/upload', validFd, {
        authorization: `Bearer ${techToken}`,
        'x-device-id': deviceId,
      }),
      routeContext,
    );
    assert.equal(okRes.status, 201);
    const okBody = (await okRes.json()) as { success: boolean; data: { contentType: string; photoObjectKey: string } };
    assert.equal(okBody.success, true);
    assert.equal(okBody.data.contentType, 'image/webp');
    assert.match(okBody.data.photoObjectKey, /\.webp$/);

    // 4. Polyglot JPEG -> 415
    const polyFd = new FormData();
    polyFd.append('file', new File([new Uint8Array(buildPolyglotJpegBuffer())], 'evil.jpg', { type: 'image/jpeg' }));
    const polyRes = await POST(
      makeMultipartNextRequest('http://localhost:3000/api/v1/tech/tickets/wo-2025-0842/upload', polyFd, {
        authorization: `Bearer ${techToken}`,
        'x-device-id': deviceId,
      }),
      routeContext,
    );
    assert.equal(polyRes.status, 415);
  });

  it('T3-14 (F7<->F9): image-validation.ts wires @repo/rust-core while preserving exact { mimeType, ext } return shape', async () => {
    try {
      webRequire.resolve('@repo/rust-core');
    } catch (err) {
      assert.fail(
        `apps/web cannot resolve @repo/rust-core (M2 wiring pending): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const imageValidationPath = path.join(repoRoot, 'apps', 'web', 'src', 'server', 'lib', 'image-validation.ts');
    assert.ok(
      fs.readFileSync(imageValidationPath, 'utf8').includes('@repo/rust-core'),
      'image-validation.ts must wire @repo/rust-core (M2)',
    );

    const { validateImageUploadBuffer } = await import('@/server/lib/image-validation');
    const pngBuf = buildValidPngBuffer(640, 480);
    const pngFile = new File([new Uint8Array(pngBuf)], 'odp.png', { type: 'image/png' });
    const detected = validateImageUploadBuffer(pngFile, pngBuf);

    assert.deepEqual(Object.keys(detected).sort(), ['ext', 'mimeType']);
    assert.deepEqual(detected, { mimeType: 'image/png', ext: 'png' });

    assert.throws(
      () => {
        const bombBuf = buildPngDimensionBombBuffer(9000, 9000);
        validateImageUploadBuffer(new File([new Uint8Array(bombBuf)], 'bomb.png', { type: 'image/png' }), bombBuf);
      },
      (err: unknown) => (err as TaggedError).statusCode === 413,
    );
  });

  it('T3-15 (F8<->F9): AuthService, RoleService & SystemService wire @repo/rust-core with bcrypt and FOPSENC1 parity', async () => {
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
      ['apps', 'web', 'src', 'server', 'services', 'system.service.ts'],
    ]) {
      const filePath = path.join(repoRoot, ...rel);
      assert.ok(
        fs.readFileSync(filePath, 'utf8').includes('@repo/rust-core'),
        `${rel.join('/')} must wire @repo/rust-core (M2)`,
      );
    }

    const rustCore = requireRustCore();
    const { AuthService } = await import('@/server/services/auth.service');
    const { SystemService } = await import('@/server/services/system.service');
    const { minioManager } = await import('@/server/lib/minio');

    const webHash = await AuthService.hashPassword('SystemAdmin#2026');
    assert.equal(await rustCore.bcryptVerify('SystemAdmin#2026', webHash), true);
    const rustHash = await rustCore.bcryptHash('SystemAdmin#2026', 10);
    assert.equal(await AuthService.comparePassword('SystemAdmin#2026', rustHash), true);

    const superAdminActor: UserSessionContext = {
      userId: '00000000-0000-4000-8000-000000000001',
      username: 'superadmin',
      fullName: 'Aditya Saputra',
      role: 'Super Admin',
      userType: 'SUPER_ADMIN',
      hierarchyLevel: 100,
      assignedClusters: ['PLBHRAGA01', 'PLBBSGGA01', 'PLBKBNGR01', 'PLBTKEGR01'],
    };

    const captured: Buffer[] = [];
    const origPutBackup = minioManager.putBackupObjectBuffer.bind(minioManager);
    minioManager.putBackupObjectBuffer = async (objectKey: string, buffer: Buffer) => {
      captured.push(Buffer.from(buffer));
      return { stored: false, objectKey };
    };

    try {
      const snapshot = await SystemService.triggerBackupSnapshot(superAdminActor);
      const capturedCiphertext = captured[0];
      assert.ok(capturedCiphertext, 'SystemService must pass encrypted snapshot buffer to putBackupObjectBuffer');
      assert.equal(capturedCiphertext.subarray(0, 8).toString('ascii'), 'FOPSENC1');
      assert.equal(
        snapshot.sha256Checksum,
        crypto.createHash('sha256').update(capturedCiphertext).digest('hex'),
      );

      const decryptedByRust = await rustCore.decryptBackupFopsenc1(capturedCiphertext, {
        explicitKey: TEST_BACKUP_ENCRYPTION_KEY,
      });
      const parsed = JSON.parse(decryptedByRust.toString('utf8')) as { exportedBy?: string };
      assert.equal(parsed.exportedBy, 'superadmin');
    } finally {
      minioManager.putBackupObjectBuffer = origPutBackup;
    }
  });
});
