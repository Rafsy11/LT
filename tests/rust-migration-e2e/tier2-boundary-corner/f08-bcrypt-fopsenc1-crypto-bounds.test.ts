import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  bcryptHashReference,
  bcryptVerifyReference,
  decryptFopsenc1Reference,
  encryptFopsenc1Reference,
} from '../helpers/fixture-builders';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  restoreTestEnv,
  TEST_BACKUP_ENCRYPTION_KEY,
  TEST_HMAC_ACTION_SECRET,
} from '../helpers/rust-e2e-harness';

interface TaggedError {
  statusCode?: number;
  code?: string;
  message: string;
}

describe('Tier 2 — F8: Bcrypt & FOPSENC1 Crypto Boundary Cases', () => {
  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F8-B1: bcrypt handles empty strings, Unicode passwords, and OpenBSD 72-byte vs 73-byte truncation parity with bcryptjs', async () => {
    const rustCore = requireRustCore();

    const emptyHash = await rustCore.bcryptHash('', 10);
    assert.match(emptyHash, /^\$2b\$10\$/);
    assert.equal(await rustCore.bcryptVerify('', emptyHash), true);
    assert.equal(await rustCore.bcryptVerify(' ', emptyHash), false);

    const unicodePw = 'P@ssw0rd-Palembang-🔐';
    const unicodeHash = await rustCore.bcryptHash(unicodePw, 10);
    assert.equal(await bcryptVerifyReference(unicodePw, unicodeHash), true);
    const jsUnicodeHash = await bcryptHashReference(unicodePw, 10);
    assert.equal(await rustCore.bcryptVerify(unicodePw, jsUnicodeHash), true);

    const base72 = 'A'.repeat(72);
    const pw73X = `${base72}X`;
    const pw73Y = `${base72}Y`;
    const hash73X = await rustCore.bcryptHash(pw73X, 10);
    assert.equal(await rustCore.bcryptVerify(base72, hash73X), true);
    assert.equal(await rustCore.bcryptVerify(pw73Y, hash73X), true);
    assert.equal(await bcryptVerifyReference(pw73Y, hash73X), true);
  });

  it('F8-B2: bcrypt rejects out-of-range costs (3, 32), supports cost 4 and default 10, and returns false on corrupt/empty hashes', async () => {
    const rustCore = requireRustCore();

    for (const invalidCost of [3, 32]) {
      await assert.rejects(
        () => rustCore.bcryptHash('FiberOps#Test', invalidCost),
        (err: TaggedError) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
      );
    }

    const cost4Hash = await rustCore.bcryptHash('FiberOps#Cost4', 4);
    assert.match(cost4Hash, /^\$2b\$04\$/);
    assert.equal(await rustCore.bcryptVerify('FiberOps#Cost4', cost4Hash), true);

    const defaultHash = await rustCore.bcryptHash('FiberOps#Default');
    assert.match(defaultHash, /^\$2b\$10\$/);

    for (const badHash of ['', 'not-a-bcrypt-hash', '$2b$10$truncated']) {
      assert.equal(await rustCore.bcryptVerify('FiberOps#Default', badHash), false);
    }
  });

  it('F8-B3: decryptBackupFopsenc1 rejects truncated buffers, wrong magic, raw gzip, flipped IV/tag/ciphertext, and wrong keys with 400', async () => {
    const rustCore = requireRustCore();
    const keyMat = { explicitKey: TEST_BACKUP_ENCRYPTION_KEY };
    const { encrypted } = await rustCore.encryptBackupFopsenc1(
      Buffer.from('{"status":"ok"}', 'utf8'),
      keyMat,
    );

    const invalidStructures = [
      Buffer.alloc(0),
      Buffer.alloc(35, 0x41),
      Buffer.concat([Buffer.from('FOPSENC2', 'ascii'), encrypted.subarray(8)]),
      Buffer.from([0x1f, 0x8b, 0x08, 0x00, ...new Array(40).fill(0)]),
    ];
    for (const bad of invalidStructures) {
      await assert.rejects(
        () => rustCore.decryptBackupFopsenc1(bad, keyMat),
        (err: TaggedError) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
      );
    }

    // Flip 1 bit in IV (offset 8), authTag (offset 20), and ciphertext (offset 36)
    for (const flipIdx of [8, 20, 36]) {
      const tampered = Buffer.from(encrypted);
      tampered[flipIdx] = tampered[flipIdx]! ^ 0xff;
      await assert.rejects(
        () => rustCore.decryptBackupFopsenc1(tampered, keyMat),
        (err: TaggedError) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
      );
    }

    await assert.rejects(
      () => rustCore.decryptBackupFopsenc1(encrypted, { explicitKey: 'completely-wrong-key-material' }),
      (err: TaggedError) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
  });

  it('F8-B4: FOPSENC1 trims explicitKey for SHA-256, falls back to HKDF on whitespace explicitKey, and returns 500 when both keys are empty', async () => {
    const rustCore = requireRustCore();
    const payload = Buffer.from('{"backup":"key-trim-test"}', 'utf8');

    const { encrypted: paddedEncrypted } = await rustCore.encryptBackupFopsenc1(payload, {
      explicitKey: `  ${TEST_BACKUP_ENCRYPTION_KEY}  `,
    });
    const decryptedTrimmed = decryptFopsenc1Reference(paddedEncrypted, {
      explicitKey: TEST_BACKUP_ENCRYPTION_KEY,
    });
    assert.deepEqual(decryptedTrimmed, payload);

    // Whitespace-only explicitKey falls back to HKDF-SHA256 using hmacSecret
    const { encrypted: hkdfEncrypted } = await rustCore.encryptBackupFopsenc1(payload, {
      explicitKey: '   ',
      hmacSecret: TEST_HMAC_ACTION_SECRET,
    });
    const decryptedHkdf = decryptFopsenc1Reference(hkdfEncrypted, {
      hmacSecret: TEST_HMAC_ACTION_SECRET,
    });
    assert.deepEqual(decryptedHkdf, payload);

    await assert.rejects(
      () => rustCore.encryptBackupFopsenc1(payload, { explicitKey: '', hmacSecret: '' }),
      (err: TaggedError) => err.statusCode === 500 && err.code === 'INTERNAL_ERROR',
    );
    await assert.rejects(
      () => rustCore.decryptBackupFopsenc1(hkdfEncrypted, { explicitKey: '', hmacSecret: '' }),
      (err: TaggedError) => err.statusCode === 500 && err.code === 'INTERNAL_ERROR',
    );
  });

  it('F8-B5: encryptBackupFopsenc1 and Node reference round-trip ~300 KB JSON without exposing raw gzip magic', async () => {
    const rustCore = requireRustCore();
    const records = Array.from({ length: 2200 }, (_, i) => ({
      id: `cust-${i}`,
      sia: `SIA-PLB-${String(i).padStart(6, '0')}`,
      cluster: 'PLBHRAGA01',
      notes: 'Pengukuran berkala OTDR dan redaman pelanggan korporat Palembang.',
    }));
    const largeJson = Buffer.from(JSON.stringify({ records }), 'utf8');
    assert.ok(largeJson.length > 280_000, `Expected ~300KB payload, got ${largeJson.length}`);

    const keyMat = { explicitKey: TEST_BACKUP_ENCRYPTION_KEY };
    const rustResult = await rustCore.encryptBackupFopsenc1(largeJson, keyMat);
    assert.equal(rustResult.encrypted.subarray(0, 8).toString('ascii'), 'FOPSENC1');
    assert.notDeepEqual([...rustResult.encrypted.subarray(0, 2)], [0x1f, 0x8b]);
    assert.match(rustResult.sha256Hex, /^[a-f0-9]{64}$/);

    const nodeDecrypted = decryptFopsenc1Reference(rustResult.encrypted, keyMat);
    assert.deepEqual(nodeDecrypted, largeJson);

    const nodeResult = encryptFopsenc1Reference(largeJson, keyMat);
    const rustDecrypted = await rustCore.decryptBackupFopsenc1(nodeResult.encrypted, keyMat);
    assert.deepEqual(rustDecrypted, largeJson);
  });
});
