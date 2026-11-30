import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildValidJpegBuffer,
  buildValidPngBuffer,
  buildValidWebpBuffer,
} from '../helpers/fixture-builders';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  restoreTestEnv,
} from '../helpers/rust-e2e-harness';

interface TaggedError {
  statusCode?: number;
  code?: string;
  message: string;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function buildPolyglotCustomJpeg(payload: string, offsetPaddingBytes = 0): Buffer {
  const valid = buildValidJpegBuffer(320, 240);
  const payloadBytes = Buffer.from(payload, 'latin1');
  if (offsetPaddingBytes === 0) {
    const comLen = payloadBytes.length + 2;
    const com = Buffer.alloc(2 + comLen);
    com[0] = 0xff;
    com[1] = 0xfe;
    com.writeUInt16BE(comLen, 2);
    payloadBytes.copy(com, 4);
    return Buffer.concat([valid.subarray(0, 2), com, valid.subarray(2)]);
  }
  const padSize = Math.max(0, offsetPaddingBytes - valid.length);
  return Buffer.concat([valid, Buffer.alloc(padSize, 0x20), payloadBytes]);
}

function assertImageError(
  fn: () => unknown,
  expectedStatus: number,
  expectedCode: string,
  messageRegex?: RegExp,
): void {
  assert.throws(fn, (err: unknown) => {
    const tagged = err as TaggedError;
    assert.equal(tagged.statusCode, expectedStatus);
    assert.equal(tagged.code, expectedCode);
    if (messageRegex) {
      assert.match(tagged.message, messageRegex);
    }
    return true;
  });
}

describe('Tier 2 — F7: Image Media Guard Boundary & Polyglot Cases', () => {
  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F7-B1: rejects 0-byte buffers and declaredSize <= 0 or NaN with 400 VALIDATION_ERROR', () => {
    const rustCore = requireRustCore();
    const validPng = buildValidPngBuffer(100, 100);

    assertImageError(
      () => rustCore.validateImageBuffer(Buffer.alloc(0), 'image/jpeg'),
      400,
      'VALIDATION_ERROR',
      /kosong/i,
    );
    assertImageError(
      () => rustCore.validateImageBuffer(validPng, 'image/png', 0),
      400,
      'VALIDATION_ERROR',
      /kosong/i,
    );
    assertImageError(
      () => rustCore.validateImageBuffer(validPng, 'image/png', -1),
      400,
      'VALIDATION_ERROR',
      /kosong/i,
    );
    assertImageError(
      () => rustCore.validateImageBuffer(validPng, 'image/png', Number.NaN),
      400,
      'VALIDATION_ERROR',
      /kosong/i,
    );
  });

  it('F7-B2: enforces exact 5 MB boundary (5,242,880 passes vs 5,242,881, 4_294_967_296, Infinity -> 413)', () => {
    const rustCore = requireRustCore();
    const basePng = buildValidPngBuffer(64, 64);

    const exact5Mb = Buffer.concat([
      basePng,
      Buffer.alloc(MAX_IMAGE_BYTES - basePng.length, 0x00),
    ]);
    assert.equal(exact5Mb.length, MAX_IMAGE_BYTES);
    const ok = rustCore.validateImageBuffer(exact5Mb, 'image/png', MAX_IMAGE_BYTES);
    assert.equal(ok.mimeType, 'image/png');

    const over5Mb = Buffer.concat([exact5Mb, Buffer.from([0x00])]);
    assertImageError(
      () => rustCore.validateImageBuffer(over5Mb, 'image/png'),
      413,
      'PAYLOAD_TOO_LARGE',
      /5 MB/,
    );
    assertImageError(
      () => rustCore.validateImageBuffer(basePng, 'image/png', MAX_IMAGE_BYTES + 1),
      413,
      'PAYLOAD_TOO_LARGE',
      /5 MB/,
    );
    // Guard against 32-bit unsigned truncation wraparound (4 GiB)
    assertImageError(
      () => rustCore.validateImageBuffer(basePng, 'image/png', 4_294_967_296),
      413,
      'PAYLOAD_TOO_LARGE',
      /5 MB/,
    );
    assertImageError(
      () => rustCore.validateImageBuffer(basePng, 'image/png', Number.POSITIVE_INFINITY),
      413,
      'PAYLOAD_TOO_LARGE',
      /5 MB/,
    );
  });

  it('F7-B3: enforces 8192px edge and 25MP total-pixel bounds (8192x1 & 5000x5000 pass vs 8193x1, 1x8193, 5001x5000, 0x100)', () => {
    const rustCore = requireRustCore();

    assert.equal(
      rustCore.validateImageBuffer(buildValidPngBuffer(8192, 1), 'image/png').width,
      8192,
    );
    assert.equal(
      rustCore.validateImageBuffer(buildValidPngBuffer(5000, 5000), 'image/png').height,
      5000,
    );

    for (const [w, h] of [
      [8193, 1],
      [1, 8193],
      [5001, 5000],
      [0, 100],
    ]) {
      assertImageError(
        () => rustCore.validateImageBuffer(buildValidPngBuffer(w!, h!), 'image/png'),
        413,
        'PAYLOAD_TOO_LARGE',
        /8192/,
      );
    }
  });

  it('F7-B4: rejects SVG/HTML/PE spoofs, cross-format MIME mismatches, and unsupported MIME declarations with 415', () => {
    const rustCore = requireRustCore();

    for (const spoof of [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>'),
      Buffer.from('<!DOCTYPE html><html><body>hi</body></html>'),
      Buffer.from('MZ\x90\x00\x03\x00\x00\x00PE_HEADER'),
    ]) {
      assertImageError(
        () => rustCore.validateImageBuffer(spoof, 'image/jpeg'),
        415,
        'UNSUPPORTED_MEDIA_TYPE',
      );
    }

    assertImageError(
      () => rustCore.validateImageBuffer(buildValidJpegBuffer(100, 100), 'image/png'),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      /tidak sesuai/i,
    );
    assertImageError(
      () => rustCore.validateImageBuffer(buildValidWebpBuffer(100, 100), 'image/jpeg'),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      /tidak sesuai/i,
    );

    for (const unsupportedMime of ['image/gif', 'image/svg+xml', '']) {
      assertImageError(
        () => rustCore.validateImageBuffer(buildValidPngBuffer(100, 100), unsupportedMime),
        415,
        'UNSUPPORTED_MEDIA_TYPE',
      );
    }
  });

  it('F7-B5: detects polyglot script/markup payloads inside 64KB window while allowing benign tokens and payloads >= 65536 bytes', () => {
    const rustCore = requireRustCore();

    for (const malicious of [
      '<?php system($_GET["c"]); ?>',
      'javascript :alert(1)',
      '<  svg onload=alert(1)>',
      '<!DOCTYPE  html><body/>',
      '<iframe src="https://evil.test">',
    ]) {
      assertImageError(
        () => rustCore.validateImageBuffer(buildPolyglotCustomJpeg(malicious), 'image/jpeg'),
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        /skrip|markup|berbahaya/i,
      );
    }

    // Benign lookalike words inside first 64KB must pass
    const benign = buildPolyglotCustomJpeg('This <scripture> note says javascript is cool');
    assert.equal(rustCore.validateImageBuffer(benign, 'image/jpeg').mimeType, 'image/jpeg');

    // Payload starting at byte offset 65536 is outside the 64KB polyglot scan window
    const afterWindow = buildPolyglotCustomJpeg('<script>alert(1)</script>', 65_536);
    assert.equal(rustCore.validateImageBuffer(afterWindow, 'image/jpeg').mimeType, 'image/jpeg');
  });
});
