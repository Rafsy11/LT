import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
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
  restoreTestEnv,
} from '../helpers/rust-e2e-harness';

interface TaggedError {
  statusCode?: number;
  code?: string;
  message?: string;
}

describe('Tier 1 — F7: Rust Image Media Guard', () => {
  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F7-01: validates JPEG magic bytes, normalizes image/jpg to image/jpeg, and extracts dimensions', () => {
    const rustCore = requireRustCore();
    const jpegBuf = buildValidJpegBuffer(1280, 720);

    const detected = rustCore.detectImageFromMagicBytes(jpegBuf);
    assert.deepEqual(detected, { mimeType: 'image/jpeg', ext: 'jpg' });

    const validated = rustCore.validateImageBuffer(jpegBuf, 'image/jpg', jpegBuf.length);
    assert.equal(validated.mimeType, 'image/jpeg');
    assert.equal(validated.ext, 'jpg');
    assert.equal(validated.width, 1280);
    assert.equal(validated.height, 720);
  });

  it('F7-02: validates PNG (IHDR) and WebP (VP8X) buffers with exact dimensions', () => {
    const rustCore = requireRustCore();

    const pngBuf = buildValidPngBuffer(800, 600);
    const pngRes = rustCore.validateImageBuffer(pngBuf, 'image/png', pngBuf.length);
    assert.equal(pngRes.mimeType, 'image/png');
    assert.equal(pngRes.ext, 'png');
    assert.equal(pngRes.width, 800);
    assert.equal(pngRes.height, 600);

    const webpBuf = buildValidWebpBuffer(1024, 768);
    const webpRes = rustCore.validateImageBuffer(webpBuf, 'image/webp', webpBuf.length);
    assert.equal(webpRes.mimeType, 'image/webp');
    assert.equal(webpRes.ext, 'webp');
    assert.equal(webpRes.width, 1024);
    assert.equal(webpRes.height, 768);
  });

  it('F7-03: rejects polyglot JPEG payload (<script>/<?php in first 64KB) with 415 UNSUPPORTED_MEDIA_TYPE', () => {
    const rustCore = requireRustCore();
    const polyglotBuf = buildPolyglotJpegBuffer('<script>alert("xss")</script>');

    assert.throws(
      () => rustCore.validateImageBuffer(polyglotBuf, 'image/jpeg', polyglotBuf.length),
      (err: unknown) => {
        const tagged = err as TaggedError;
        assert.equal(tagged.statusCode, 415);
        assert.equal(tagged.code, 'UNSUPPORTED_MEDIA_TYPE');
        assert.match(tagged.message ?? '', /skrip|markup|berbahaya/i);
        return true;
      },
    );
  });

  it('F7-04: rejects PNG dimension bomb (>8192px / >25MP) with 413 PAYLOAD_TOO_LARGE', () => {
    const rustCore = requireRustCore();
    const bombBuf = buildPngDimensionBombBuffer(9000, 9000);

    assert.throws(
      () => rustCore.validateImageBuffer(bombBuf, 'image/png', bombBuf.length),
      (err: unknown) => {
        const tagged = err as TaggedError;
        assert.equal(tagged.statusCode, 413);
        assert.equal(tagged.code, 'PAYLOAD_TOO_LARGE');
        assert.ok(
          (tagged.message ?? '').includes('8192'),
          `Expected '8192' in dimension error message, got: ${tagged.message}`,
        );
        return true;
      },
    );
  });

  it('F7-05: rejects MIME spoofing (PNG magic bytes declared as image/jpeg) with 415 UNSUPPORTED_MEDIA_TYPE', () => {
    const rustCore = requireRustCore();
    const pngBuf = buildValidPngBuffer(400, 300);

    assert.throws(
      () => rustCore.validateImageBuffer(pngBuf, 'image/jpeg', pngBuf.length),
      (err: unknown) => {
        const tagged = err as TaggedError;
        assert.equal(tagged.statusCode, 415);
        assert.equal(tagged.code, 'UNSUPPORTED_MEDIA_TYPE');
        return true;
      },
    );
  });
});
