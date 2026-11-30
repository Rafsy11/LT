import {
  detectImageFromMagicBytes as rustDetectImageFromMagicBytes,
  extractImageDimensions as rustExtractImageDimensions,
  validateImageBuffer as rustValidateImageBuffer,
} from '@repo/rust-core';

export const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION_PX = 8192;
export const MAX_IMAGE_TOTAL_PIXELS = 25_000_000;

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

export type DetectedImageFormat = {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  ext: 'jpg' | 'png' | 'webp';
};

export function detectImageFromMagicBytes(buf: Buffer): DetectedImageFormat | null {
  const detected = rustDetectImageFromMagicBytes(buf);
  if (!detected) return null;
  return {
    mimeType: detected.mimeType as DetectedImageFormat['mimeType'],
    ext: detected.ext as DetectedImageFormat['ext'],
  };
}

export function extractImageDimensions(
  buf: Buffer,
  mimeType: DetectedImageFormat['mimeType'],
): { width: number; height: number } | null {
  return rustExtractImageDimensions(buf, mimeType);
}

export function validateImageUploadBuffer(file: File, buffer: Buffer): DetectedImageFormat {
  const declaredSize = typeof file.size === 'number' ? file.size : null;
  const validated = rustValidateImageBuffer(buffer, file.type || '', declaredSize);
  return {
    mimeType: validated.mimeType as DetectedImageFormat['mimeType'],
    ext: validated.ext as DetectedImageFormat['ext'],
  };
}
