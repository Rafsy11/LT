'use strict';

const path = require('node:path');
const fs = require('node:fs');

const MISSING_BINARY_MESSAGE =
  'Native @repo/rust-core binary not found. Run: pnpm --filter @repo/rust-core build';

let cachedBinding = null;
let loadAttempted = false;
let loadFailureReason = null;

function resolvePlatformNodeFilename() {
  const { platform, arch } = process;
  if (platform === 'win32') {
    if (arch === 'x64') return 'rust-core.win32-x64-msvc.node';
    if (arch === 'arm64') return 'rust-core.win32-arm64-msvc.node';
  } else if (platform === 'darwin') {
    if (arch === 'arm64') return 'rust-core.darwin-arm64.node';
    if (arch === 'x64') return 'rust-core.darwin-x64.node';
  } else if (platform === 'linux') {
    if (arch === 'x64') return 'rust-core.linux-x64-gnu.node';
    if (arch === 'arm64') return 'rust-core.linux-arm64-gnu.node';
  }
  return null;
}

function tryLoadNativeBinding() {
  if (loadAttempted) return cachedBinding;
  loadAttempted = true;

  const bindingJsPath = path.join(__dirname, 'binding.js');
  if (fs.existsSync(bindingJsPath)) {
    try {
      const mod = require('./binding.js');
      if (mod && typeof mod === 'object') {
        cachedBinding = mod;
        loadFailureReason = null;
        return cachedBinding;
      }
    } catch {
      // Fall through to direct .node platform fallback
    }
  }

  const nodeFilename = resolvePlatformNodeFilename();
  if (nodeFilename) {
    const nodePath = path.join(__dirname, nodeFilename);
    if (fs.existsSync(nodePath)) {
      try {
        const mod = require(nodePath);
        if (mod && typeof mod === 'object') {
          cachedBinding = mod;
          loadFailureReason = null;
          return cachedBinding;
        }
      } catch {
        // Fall through to missing binary error
      }
    }
  }

  loadFailureReason = MISSING_BINARY_MESSAGE;
  cachedBinding = null;
  return null;
}

function requireBinding() {
  const binding = tryLoadNativeBinding();
  if (!binding) {
    throw new Error(MISSING_BINARY_MESSAGE);
  }
  return binding;
}

function rehydrateNapiError(err) {
  if (err && typeof err.message === 'string') {
    const markerIdx = err.message.indexOf('NAPI_HTTP|');
    if (markerIdx !== -1) {
      const payload = err.message.slice(markerIdx);
      const parts = payload.split('|');
      if (parts.length >= 4) {
        const statusCode = Number(parts[1]);
        const code = String(parts[2] || 'INTERNAL_ERROR').trim();
        const message = parts
          .slice(3)
          .join('|')
          .replace(/[\r\n]+/g, ' ')
          .trim();
        return Object.assign(new Error(message), {
          statusCode: Number.isFinite(statusCode) ? statusCode : 500,
          code,
        });
      }
    }
    const cleanMsg = err.message.replace(/[\r\n]+/g, ' ').trim();
    if (cleanMsg !== err.message) {
      return Object.assign(new Error(cleanMsg), {
        statusCode: typeof err.statusCode === 'number' ? err.statusCode : undefined,
        code: typeof err.code === 'string' ? err.code : undefined,
      });
    }
  }
  return err;
}

function wrapSync(fnName) {
  return function wrappedSync() {
    const binding = requireBinding();
    try {
      return binding[fnName].apply(null, arguments);
    } catch (err) {
      throw rehydrateNapiError(err);
    }
  };
}

function wrapAsync(fnName) {
  return async function wrappedAsync() {
    const binding = requireBinding();
    try {
      return await binding[fnName].apply(null, arguments);
    } catch (err) {
      throw rehydrateNapiError(err);
    }
  };
}

function isNativeBindingAvailable() {
  return tryLoadNativeBinding() !== null;
}

function getNativeBindingStatus() {
  const available = isNativeBindingAvailable();
  return {
    available,
    platform: process.platform,
    arch: process.arch,
    reason: available ? null : loadFailureReason || MISSING_BINARY_MESSAGE,
  };
}

function sanitizeInputDatekRow(row) {
  if (!row || typeof row !== 'object') return row;
  return {
    rowNumber: row.rowNumber ?? undefined,
    sia: row.sia,
    customerName: row.customerName,
    rawCustomerCoord: row.rawCustomerCoord ?? undefined,
    customerLat: row.customerLat ?? undefined,
    customerLng: row.customerLng ?? undefined,
    odpName: row.odpName ?? undefined,
    rawOdpCoord: row.rawOdpCoord ?? undefined,
    odpLat: row.odpLat ?? undefined,
    odpLng: row.odpLng ?? undefined,
    port: row.port ?? undefined,
    gponNode: row.gponNode,
    ontSn: row.ontSn ?? undefined,
    oltSlot: row.oltSlot ?? undefined,
    redaman: row.redaman ?? undefined,
    catatan: row.catatan ?? undefined,
  };
}

function normalizeOutputDatekRow(row) {
  return {
    rowNumber: row.rowNumber ?? undefined,
    sia: row.sia,
    customerName: row.customerName,
    rawCustomerCoord: row.rawCustomerCoord ?? null,
    customerLat: row.customerLat ?? null,
    customerLng: row.customerLng ?? null,
    odpName: row.odpName ?? null,
    rawOdpCoord: row.rawOdpCoord ?? null,
    odpLat: row.odpLat ?? null,
    odpLng: row.odpLng ?? null,
    port: row.port ?? null,
    gponNode: row.gponNode,
    ontSn: row.ontSn ?? null,
    oltSlot: row.oltSlot ?? null,
    redaman: row.redaman ?? null,
    catatan: row.catatan ?? null,
  };
}

function normalizeOutputTopology(topo) {
  return {
    clusters: topo.clusters,
    splitters: topo.splitters.map((s) => ({
      splitterCode: s.splitterCode,
      clusterCode: s.clusterCode,
      name: s.name ?? null,
      notes: s.notes ?? null,
      lat: s.lat,
      lng: s.lng,
      maxPorts: s.maxPorts,
      isActive: s.isActive,
      coordKey: s.coordKey,
    })),
    customers: topo.customers.map((c) => ({
      siaNumber: c.siaNumber,
      fullName: c.fullName,
      address: c.address,
      lat: c.lat ?? null,
      lng: c.lng ?? null,
      clusterCode: c.clusterCode,
      splitterCode: c.splitterCode ?? null,
      portNumber: c.portNumber ?? null,
      currentAttenuation: c.currentAttenuation ?? null,
      status: c.status,
      gponNode: c.gponNode ?? null,
      oltSlot: c.oltSlot ?? null,
      ontSn: c.ontSn ?? null,
      notes: c.notes ?? null,
    })),
    summary: topo.summary,
    anomalies: topo.anomalies,
  };
}

function sanitizeKeyMaterial(km) {
  if (!km || typeof km !== 'object') return {};
  return {
    explicitKey: km.explicitKey ?? undefined,
    hmacSecret: km.hmacSecret ?? undefined,
  };
}

const rawParseDatekXlsx = wrapAsync('parseDatekXlsx');
const rawParseDatekCsv = wrapAsync('parseDatekCsv');
const rawBuildPalembangTopology = wrapSync('buildPalembangTopology');
const rawEncryptBackupFopsenc1 = wrapAsync('encryptBackupFopsenc1');
const rawDecryptBackupFopsenc1 = wrapAsync('decryptBackupFopsenc1');

module.exports = {
  isNativeBindingAvailable,
  getNativeBindingStatus,
  validateXlsxZipBuffer: wrapSync('validateXlsxZipBuffer'),
  parseDatekXlsx: async (buf) => (await rawParseDatekXlsx(buf)).map(normalizeOutputDatekRow),
  parseDatekCsv: async (buf) => (await rawParseDatekCsv(buf)).map(normalizeOutputDatekRow),
  sanitizeExportFilenameSegment: wrapSync('sanitizeExportFilenameSegment'),
  generateOverviewWorkbook: wrapAsync('generateOverviewWorkbook'),
  generateOdpInspectionWorkbook: wrapAsync('generateOdpInspectionWorkbook'),
  calculateHaversineDistance: wrapSync('calculateHaversineDistance'),
  hasCommaDecimal: wrapSync('hasCommaDecimal'),
  parseCoordinatePair: wrapSync('parseCoordinatePair'),
  buildPalembangTopology: (rows) =>
    normalizeOutputTopology(
      rawBuildPalembangTopology(Array.isArray(rows) ? rows.map(sanitizeInputDatekRow) : rows),
    ),
  detectImageFromMagicBytes: wrapSync('detectImageFromMagicBytes'),
  extractImageDimensions: wrapSync('extractImageDimensions'),
  validateImageBuffer: wrapSync('validateImageBuffer'),
  bcryptHash: wrapAsync('bcryptHash'),
  bcryptVerify: wrapAsync('bcryptVerify'),
  encryptBackupFopsenc1: (plaintext, keyMaterial) =>
    rawEncryptBackupFopsenc1(plaintext, sanitizeKeyMaterial(keyMaterial)),
  decryptBackupFopsenc1: (encrypted, keyMaterial) =>
    rawDecryptBackupFopsenc1(encrypted, sanitizeKeyMaterial(keyMaterial)),
};
