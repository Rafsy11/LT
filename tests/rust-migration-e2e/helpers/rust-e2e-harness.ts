import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

export const TEST_JWT_SECRET = 'fiberops-rust-e2e-jwt-secret-9b4f2c8d1e7a6035428c9f1a0b3e7d52';
export const TEST_JWT_REFRESH_SECRET = 'fiberops-rust-e2e-refresh-secret-7c3e9a1f5b2d8046139e0a2c4f6b8d10';
export const TEST_HMAC_ACTION_SECRET = 'fiberops-rust-e2e-hmac-secret-4d8a2f6e0c9b13572468acef13572468';
export const TEST_BACKUP_ENCRYPTION_KEY = 'fiberops-rust-e2e-backup-key-3a7f1c9e5b2d8046139e0a2c4f6b8d10';
export const TEST_TELEGRAM_WEBHOOK_SECRET = 'fiberops-rust-e2e-tg-webhook-secret-8f1c3e5a7b9d024613579bdf';

export const OFFLINE_DATABASE_URL =
  'postgresql://offline:offline@127.0.0.1:59999/offline?schema=public';
export const OFFLINE_REDIS_URL = 'redis://127.0.0.1:59998';

const ENV_KEYS_TO_TRACK = [
  'NODE_ENV',
  'STRICT_LIVE_DATA',
  'DATABASE_URL',
  'REDIS_URL',
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
  'HMAC_ACTION_SECRET',
  'BACKUP_ENCRYPTION_KEY',
  'TELEGRAM_WEBHOOK_SECRET',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_DEFAULT_CHAT_ID',
  'MINIO_ENDPOINT',
  'MINIO_PORT',
  'MINIO_BACKUP_BUCKET',
  'ENABLE_DEMO_SIMULATION',
] as const;

let savedOriginalEnv: Record<string, string | undefined> | null = null;

export function resolveRepoRoot(): string {
  const candidates = [
    process.cwd(),
    path.resolve(process.cwd(), '..'),
    path.resolve(process.cwd(), '../..'),
    path.resolve(__dirname, '../../..'),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'apps', 'web', 'package.json'))
    ) {
      return dir;
    }
  }
  return path.resolve(process.cwd(), '../..');
}

export const webRequire: NodeRequire = createRequire(
  path.join(resolveRepoRoot(), 'apps', 'web', 'package.json'),
);

export function configureOfflineTestEnv(
  overrides: Record<string, string | undefined> = {},
): void {
  if (!savedOriginalEnv) {
    savedOriginalEnv = {};
    for (const key of ENV_KEYS_TO_TRACK) {
      savedOriginalEnv[key] = process.env[key];
    }
  }

  const defaults: Record<string, string> = {
    NODE_ENV: 'test',
    STRICT_LIVE_DATA: 'false',
    DATABASE_URL: OFFLINE_DATABASE_URL,
    REDIS_URL: OFFLINE_REDIS_URL,
    JWT_SECRET: TEST_JWT_SECRET,
    JWT_REFRESH_SECRET: TEST_JWT_REFRESH_SECRET,
    HMAC_ACTION_SECRET: TEST_HMAC_ACTION_SECRET,
    BACKUP_ENCRYPTION_KEY: TEST_BACKUP_ENCRYPTION_KEY,
    TELEGRAM_WEBHOOK_SECRET: TEST_TELEGRAM_WEBHOOK_SECRET,
    TELEGRAM_BOT_TOKEN: '000000000:AAFakeTestBotTokenForE2ESuite',
    MINIO_ENDPOINT: '127.0.0.1',
    MINIO_PORT: '59997',
  };

  for (const [k, v] of Object.entries(defaults)) {
    process.env[k] = v;
  }

  for (const [k, v] of Object.entries(overrides)) {
    if (!(k in savedOriginalEnv)) {
      savedOriginalEnv[k] = process.env[k];
    }
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }

  const g = globalThis as { prismaHealthCache?: unknown; prismaProbeInFlight?: unknown };
  g.prismaHealthCache = undefined;
  g.prismaProbeInFlight = undefined;
}

export function restoreTestEnv(): void {
  if (!savedOriginalEnv) return;
  for (const [key, val] of Object.entries(savedOriginalEnv)) {
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
  savedOriginalEnv = null;
}

export async function closeServerHandles(): Promise<void> {
  try {
    const { redisManager } = await import('@/server/lib/redis');
    await redisManager.close();
  } catch {
    // Ignore if redisManager was never initialized
  }

  try {
    const db = await import('@repo/database');
    if (typeof db.resetDatabaseHealthCache === 'function') {
      db.resetDatabaseHealthCache();
    }
    await db.prisma.$disconnect();
  } catch {
    // Ignore if prisma was never connected
  }

  const g = globalThis as {
    prismaHealthCache?: unknown;
    prismaProbeInFlight?: unknown;
  };
  g.prismaHealthCache = undefined;
  g.prismaProbeInFlight = undefined;
}

export async function withTempDir<T>(
  prefix: string,
  fn: (dir: string) => Promise<T> | T,
): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export interface NativeBindingStatus {
  available: boolean;
  platform: NodeJS.Platform;
  arch: string;
  reason: string | null;
}

export interface RawDatekRow {
  rowNumber?: number | null;
  sia: string;
  customerName: string;
  rawCustomerCoord?: string | null;
  customerLat?: number | null;
  customerLng?: number | null;
  odpName?: string | null;
  rawOdpCoord?: string | null;
  odpLat?: number | null;
  odpLng?: number | null;
  port?: number | null;
  gponNode: string;
  ontSn?: string | null;
  oltSlot?: string | null;
  redaman?: number | null;
  catatan?: string | null;
}

export interface ParsedCoordinate {
  lat: number;
  lng: number;
  isOutlier: boolean;
}

export interface PalembangClusterData {
  clusterCode: string;
  name: string;
  centerLat: number;
  centerLng: number;
  isActive: boolean;
}

export interface PalembangSplitterData {
  splitterCode: string;
  clusterCode: string;
  name: string | null;
  notes: string | null;
  lat: number;
  lng: number;
  maxPorts: number;
  isActive: boolean;
  coordKey: string;
}

export interface PalembangCustomerData {
  siaNumber: string;
  fullName: string;
  address: string;
  lat: number | null;
  lng: number | null;
  clusterCode: string;
  splitterCode: string | null;
  portNumber: number | null;
  currentAttenuation: number | null;
  status: 'ACTIVE' | 'PENDING_INSTALL';
  gponNode: string | null;
  oltSlot: string | null;
  ontSn: string | null;
  notes: string | null;
}

export interface PalembangTopologySummary {
  totalRows: number;
  uniqueSias: number;
  uniqueSplitters: number;
  clusters: number;
  rowsWithoutOdp: number;
  duplicateSiasMerged: number;
  commaCoordinatesNormalized: number;
  outliersDetected: number;
}

export interface DuplicateSiaAnomaly {
  sia: string;
  keptRow: number;
  droppedRow: number;
  reason: string;
}

export interface OutlierAnomaly {
  sia: string;
  name: string;
  lat: number;
  lng: number;
  locationNote: string;
}

export interface CoordinateFixAnomaly {
  rowNumber: number;
  field: string;
  raw: string;
  parsedLat: number;
  parsedLng: number;
}

export interface PalembangTopologyAnomalies {
  duplicateSias: DuplicateSiaAnomaly[];
  outliers: OutlierAnomaly[];
  coordinateFixes: CoordinateFixAnomaly[];
}

export interface PalembangTopology {
  clusters: PalembangClusterData[];
  splitters: PalembangSplitterData[];
  customers: PalembangCustomerData[];
  summary: PalembangTopologySummary;
  anomalies: PalembangTopologyAnomalies;
}

export interface DetectedImageFormat {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  ext: 'jpg' | 'png' | 'webp';
}

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface ValidatedImageResult extends DetectedImageFormat {
  width?: number | null;
  height?: number | null;
}

export interface BackupKeyMaterial {
  explicitKey?: string | null;
  hmacSecret?: string | null;
}

export interface EncryptedBackupResult {
  encrypted: Buffer;
  sha256Hex: string;
}

export interface RustCoreBindings {
  isNativeBindingAvailable: () => boolean;
  getNativeBindingStatus: () => NativeBindingStatus;
  validateXlsxZipBuffer: (buf: Buffer) => void;
  parseDatekXlsx: (buf: Buffer) => Promise<RawDatekRow[]>;
  parseDatekCsv: (buf: Buffer) => Promise<RawDatekRow[]>;
  sanitizeExportFilenameSegment: (segment: string) => string;
  generateOverviewWorkbook: (inputJson: string) => Promise<Buffer>;
  generateOdpInspectionWorkbook: (inputJson: string) => Promise<Buffer>;
  calculateHaversineDistance: (
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ) => number;
  hasCommaDecimal: (raw?: string | null) => boolean;
  parseCoordinatePair: (raw?: string | null) => ParsedCoordinate | null;
  buildPalembangTopology: (rows: RawDatekRow[]) => PalembangTopology;
  detectImageFromMagicBytes: (buf: Buffer) => DetectedImageFormat | null;
  extractImageDimensions: (
    buf: Buffer,
    mimeType: DetectedImageFormat['mimeType'] | string,
  ) => ImageDimensions | null;
  validateImageBuffer: (
    buf: Buffer,
    declaredMime: string,
    declaredSize?: number | null,
  ) => ValidatedImageResult;
  bcryptHash: (password: string, cost?: number | null) => Promise<string>;
  bcryptVerify: (password: string, hash: string) => Promise<boolean>;
  encryptBackupFopsenc1: (
    plaintext: Buffer,
    keyMaterial: BackupKeyMaterial,
  ) => Promise<EncryptedBackupResult>;
  decryptBackupFopsenc1: (
    encrypted: Buffer,
    keyMaterial: BackupKeyMaterial,
  ) => Promise<Buffer>;
}

function resolvePlatformNodeFilename(): string {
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
  return `rust-core.${platform}-${arch}.node`;
}

export function resolveRustCoreModulePath(): string {
  try {
    return webRequire.resolve('@repo/rust-core');
  } catch {
    const fallback = path.join(resolveRepoRoot(), 'packages', 'rust-core', 'index.js');
    if (fs.existsSync(fallback)) {
      return fallback;
    }
    assert.fail(
      'Missing @repo/rust-core package: neither webRequire.resolve("@repo/rust-core") nor packages/rust-core/index.js resolved.',
    );
  }
}

export function requireRustCore(): RustCoreBindings {
  const resolvedPath = resolveRustCoreModulePath();
  let mod: Partial<RustCoreBindings>;
  try {
    mod = webRequire(resolvedPath) as Partial<RustCoreBindings>;
  } catch (err) {
    assert.fail(
      `Failed to load @repo/rust-core from ${resolvedPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const expectedNode = path.join(
    resolveRepoRoot(),
    'packages',
    'rust-core',
    resolvePlatformNodeFilename(),
  );
  const hasNodeFile =
    fs.existsSync(expectedNode) ||
    fs.existsSync(path.join(resolveRepoRoot(), 'packages', 'rust-core', 'binding.js'));

  const available =
    typeof mod.isNativeBindingAvailable === 'function'
      ? mod.isNativeBindingAvailable()
      : hasNodeFile;

  if (!available) {
    const statusReason =
      typeof mod.getNativeBindingStatus === 'function'
        ? mod.getNativeBindingStatus().reason
        : null;
    assert.fail(
      `Native @repo/rust-core .node binary is missing or failed to load (expected ${expectedNode}). ${statusReason ?? 'Run: pnpm --filter @repo/rust-core build'}`,
    );
  }

  return mod as RustCoreBindings;
}

export function resolveFiberOpsBinary(): string {
  const repoRoot = resolveRepoRoot();
  const exeName = process.platform === 'win32' ? 'fiberops-ops.exe' : 'fiberops-ops';
  const candidates = [
    path.join(repoRoot, 'target', 'release', exeName),
    path.join(repoRoot, 'target', 'debug', exeName),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, exeName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  assert.fail(
    `Missing fiberops-ops binary: checked ${candidates.join(', ')} and PATH. Build apps/rust-ops first.`,
  );
}

export function runFiberOps(
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): { status: number | null; stdout: string; stderr: string } {
  const binary = resolveFiberOpsBinary();
  const result = spawnSync(binary, args, {
    cwd: opts.cwd ?? resolveRepoRoot(),
    env: opts.env ?? process.env,
    encoding: 'utf8',
    timeout: opts.timeoutMs ?? 15_000,
  });

  if (result.error) {
    assert.fail(`Failed to spawn fiberops-ops (${binary}): ${result.error.message}`);
  }

  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}
