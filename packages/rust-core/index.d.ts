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

export function isNativeBindingAvailable(): boolean;
export function getNativeBindingStatus(): NativeBindingStatus;

export function validateXlsxZipBuffer(buf: Buffer): void;
export function parseDatekXlsx(buf: Buffer): Promise<RawDatekRow[]>;
export function parseDatekCsv(buf: Buffer): Promise<RawDatekRow[]>;

export function sanitizeExportFilenameSegment(segment: string): string;
export function generateOverviewWorkbook(inputJson: string): Promise<Buffer>;
export function generateOdpInspectionWorkbook(inputJson: string): Promise<Buffer>;

export function calculateHaversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number;
export function hasCommaDecimal(raw?: string | null): boolean;
export function parseCoordinatePair(raw?: string | null): ParsedCoordinate | null;
export function buildPalembangTopology(rows: RawDatekRow[]): PalembangTopology;

export function detectImageFromMagicBytes(buf: Buffer): DetectedImageFormat | null;
export function extractImageDimensions(
  buf: Buffer,
  mimeType: DetectedImageFormat['mimeType'] | string,
): ImageDimensions | null;
export function validateImageBuffer(
  buf: Buffer,
  declaredMime: string,
  declaredSize?: number | null,
): ValidatedImageResult;

export function bcryptHash(password: string, cost?: number | null): Promise<string>;
export function bcryptVerify(password: string, hash: string): Promise<boolean>;
export function encryptBackupFopsenc1(
  plaintext: Buffer,
  keyMaterial: BackupKeyMaterial,
): Promise<EncryptedBackupResult>;
export function decryptBackupFopsenc1(
  encrypted: Buffer,
  keyMaterial: BackupKeyMaterial,
): Promise<Buffer>;
